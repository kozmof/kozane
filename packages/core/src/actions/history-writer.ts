/** Internal publication of trusted capture receipts. This does not enroll or activate a workspace. */
import { sql } from "drizzle-orm";
import type { Tx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { migrations } from "../generated/migrations.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import type { ActionGroupResult } from "./execution.js";
import { fields, array, id, integer, invocation } from "./recovery-action-data.js";
import { parseRecoveryExecutionSet } from "./shared-recovery-executions.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";
import { requireRecoveryDestinationSchema } from "./recovery-destination.js";
import { verifyActionConnection } from "./connection.js";
import { createRowProjection, type ProjectionEffect, type ProjectionRow } from "./projection.js";
import { parseTaggedRow, taggedRowKey } from "./row-codec.js";
import { captureRowSql, decodeCapturedRow } from "./sql-codec.js";
import { actionHistoryTableNames } from "./history-tables.js";

export interface OriginHistoryPublication {
  readonly id: string;
  readonly deviceId: string;
  readonly epochId: string;
  readonly hlc: string;
  readonly schemaVersion: number;
  readonly invocation: ActionGroupResult["invocation"];
  readonly generated: ActionGroupResult["generated"];
  readonly executions: ActionGroupResult["executions"];
  /** Complete shared rows immediately before this root. Supplied by a trusted capture owner. */
  readonly baseline: readonly ProjectionRow[];
  readonly effects: readonly (ProjectionEffect & {
    readonly actionId: string;
    readonly executionOrd: number;
  })[];
}
export class ActionHistoryError extends Error {
  override readonly name = "ActionHistoryError";
}
type Receipt = Record<string, string[]>;
type StoredRow = Record<string, string | number | bigint | null>;
const tables = canonicalSchemaManifest.filter(
  (entry) => entry.type === "table" && actionHistoryTableNames.includes(entry.name),
);
function stored(row: StoredRow): string {
  return taggedRowKey(
    parseTaggedRow(
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          value === null
            ? ["null"]
            : typeof value === "string"
              ? ["text", value]
              : ["integer", String(value)],
        ]),
      ),
    ),
  );
}
async function receipt(tx: Tx): Promise<Receipt> {
  const result: Receipt = {};
  for (const table of tables) {
    const rows = await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(table.columns!.map((column) => String(column[1]))))} FROM ${sql.identifier(table.name)}`,
    );
    result[table.name] = rows.map((row) => taggedRowKey(decodeCapturedRow(String(row[0])))).sort();
  }
  return result;
}
function own(input: OriginHistoryPublication) {
  const value = fields(input, [
    "id",
    "deviceId",
    "epochId",
    "hlc",
    "schemaVersion",
    "invocation",
    "generated",
    "executions",
    "baseline",
    "effects",
  ]);
  const metadata = Object.freeze({
    id: id(value.id),
    deviceId: id(value.deviceId),
    epochId: id(value.epochId),
    hlc: id(value.hlc),
    schemaVersion: integer(value.schemaVersion, 0),
  });
  if (metadata.schemaVersion !== migrations.at(-1)!.idx)
    throw new ActionHistoryError("History publication requires the current schema");
  const root = invocation(value.invocation);
  const effects = array(value.effects).map((input, ord) => {
    const effect = fields(input, [
      "ord",
      "actionId",
      "executionOrd",
      "table",
      "key",
      "op",
      "before",
      "after",
    ]);
    if (
      integer(effect.ord, 0) !== ord ||
      (effect.op !== "I" && effect.op !== "U" && effect.op !== "D")
    )
      throw new ActionHistoryError(
        "History effects require consecutive ordinals and supported operations",
      );
    return Object.freeze({
      ord,
      actionId: id(effect.actionId),
      executionOrd: integer(effect.executionOrd, 0),
      table: id(effect.table),
      op: effect.op as "I" | "U" | "D",
      key: parseTaggedRow(effect.key),
      before: effect.before === null ? null : parseTaggedRow(effect.before),
      after: effect.after === null ? null : parseTaggedRow(effect.after),
    });
  });
  const executions = array(value.executions);
  if (!executions.length)
    throw new ActionHistoryError("History publication requires its root execution");
  const set = parseRecoveryExecutionSet(
    {
      id: metadata.id,
      invocation: root,
      generated: value.generated,
      executions,
      effects: effects.map(({ ord, actionId, executionOrd }) => ({ ord, actionId, executionOrd })),
    },
    { id: metadata.id, rootId: root.id, executionCount: executions.length },
    effects.length,
  );
  const baseline = array(value.baseline).map((input) => {
    const row = fields(input, ["table", "row"]);
    return Object.freeze({ table: id(row.table), row: parseTaggedRow(row.row) });
  });
  const target = createRowProjection(sharedRecoveryPlan.loadOrder, baseline).apply(effects);
  return { metadata, set, effects, target };
}
async function clear(tx: Tx) {
  const rows = await tx.values(
    sql`SELECT count(*) FROM action_context WHERE singleton=1 AND root_id IS NULL AND action_id IS NULL AND effect_set_id IS NULL AND next_ord=0 AND next_execution_ord=0 AND mode='record'`,
  );
  if (Number(rows[0]?.[0]) !== 1)
    throw new ActionHistoryError("History publication requires a clear context");
}
async function verifyRows(tx: Tx, target: ReturnType<typeof createRowProjection>) {
  for (const table of sharedRecoveryPlan.loadOrder) {
    const rows = await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(table.columns))} FROM ${sql.identifier(table.name)}`,
    );
    target.verifyInstalledRows(
      table.name,
      rows.map((row) => decodeCapturedRow(String(row[0]))),
    );
  }
}

/** The caller owns rollback, must propagate rejection and must await the owning transaction's commit. */
export async function publishOriginActionHistory(
  tx: Tx,
  input: OriginHistoryPublication,
  publishLocal?: (tx: Tx) => Promise<void>,
): Promise<void> {
  if (isDatabaseHandle(tx))
    throw new ActionHistoryError("History publication requires an owning transaction");
  if (publishLocal !== undefined && typeof publishLocal !== "function")
    throw new ActionHistoryError("Local history publication requires a callback");
  // Own all data before SQL or a trusted publication callback can yield.
  const { metadata, set, effects, target } = own(input);
  const connection = (query: string) => tx.values(sql.raw(query));
  await verifyActionConnection(connection);
  await requireRecoveryDestinationSchema(tx);
  await clear(tx);
  await verifyRows(tx, target);
  const expected = await receipt(tx);
  const append = (table: string, row: StoredRow) => expected[table].push(stored(row));
  let lastSeq = "";
  for (const entry of set.executions) {
    const generated = entry.parentId === null ? set.generated : entry.generated;
    const inputJson = JSON.stringify(entry.input),
      generatedJson = JSON.stringify(generated);
    await tx.run(
      sql`INSERT INTO action(id,root_id,parent_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES(${entry.id},${set.invocation.id},${entry.parentId},${entry.kind},${entry.contractVersion},${inputJson},${generatedJson},${metadata.hlc},${metadata.deviceId},${metadata.epochId},${metadata.schemaVersion})`,
    );
    const sequence = (
      await tx.values(sql`SELECT CAST(seq AS TEXT) FROM action WHERE id=${entry.id}`)
    )[0]?.[0];
    if (
      typeof sequence !== "string" ||
      !/^[1-9][0-9]*$/.test(sequence) ||
      BigInt(sequence) > 9223372036854775807n ||
      (lastSeq && BigInt(sequence) <= BigInt(lastSeq))
    )
      throw new ActionHistoryError("History publication did not retain its first-record sequence");
    lastSeq = sequence;
    append("action", {
      seq: BigInt(sequence),
      id: entry.id,
      root_id: set.invocation.id,
      parent_id: entry.parentId,
      kind: entry.kind,
      contract_ver: entry.contractVersion,
      input: inputJson,
      generated: generatedJson,
      hlc: metadata.hlc,
      device_id: metadata.deviceId,
      epoch_id: metadata.epochId,
      schema_ver: metadata.schemaVersion,
    });
    if (entry.parentId === null)
      await tx.run(
        sql`INSERT INTO action_effect_set(id,root_id,source) VALUES(${metadata.id},${entry.id},'origin')`,
      );
    await tx.run(
      sql`INSERT INTO action_execution(effect_set_id,action_id,parent_id,kind,contract_ver,execution_ord,input,generated) VALUES(${metadata.id},${entry.id},${entry.parentId},${entry.kind},${entry.contractVersion},${entry.executionOrd},${inputJson},${JSON.stringify(entry.generated)})`,
    );
    append("action_execution", {
      effect_set_id: metadata.id,
      action_id: entry.id,
      parent_id: entry.parentId,
      kind: entry.kind,
      contract_ver: entry.contractVersion,
      execution_ord: entry.executionOrd,
      input: inputJson,
      generated: JSON.stringify(entry.generated),
    });
    await tx.run(
      sql`UPDATE action_context SET root_id=${set.invocation.id},action_id=${entry.id},effect_set_id=${metadata.id},next_execution_ord=${entry.executionOrd + 1}`,
    );
  }
  for (const effect of effects) {
    const key = JSON.stringify(effect.key),
      before = effect.before === null ? null : JSON.stringify(effect.before),
      after = effect.after === null ? null : JSON.stringify(effect.after);
    await tx.run(
      sql`UPDATE action_context SET action_id=${effect.actionId},next_ord=${effect.ord + 1}`,
    );
    await tx.run(
      sql`INSERT INTO action_effect(effect_set_id,root_id,action_id,ord,tbl,op,row_key,before_image,after_image) VALUES(${metadata.id},${set.invocation.id},${effect.actionId},${effect.ord},${effect.table},${effect.op},${key},${before},${after})`,
    );
    append("action_effect", {
      effect_set_id: metadata.id,
      root_id: set.invocation.id,
      action_id: effect.actionId,
      ord: effect.ord,
      tbl: effect.table,
      op: effect.op,
      row_key: key,
      before_image: before,
      after_image: after,
    });
  }
  await tx.run(
    sql`UPDATE action_context SET root_id=NULL,action_id=NULL,effect_set_id=NULL,next_ord=0,next_execution_ord=0`,
  );
  await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id=${metadata.id}`);
  append("action_effect_set", {
    id: metadata.id,
    root_id: set.invocation.id,
    source: "origin",
    complete: 1,
  });
  for (const rows of Object.values(expected)) rows.sort();
  const verify = async () => {
    await verifyActionConnection(connection);
    await requireRecoveryDestinationSchema(tx);
    await clear(tx);
    await verifyRows(tx, target);
    if (JSON.stringify(await receipt(tx)) !== JSON.stringify(expected))
      throw new ActionHistoryError("History publication changed its receipt or retained history");
    const sequence = await tx.values(
      sql`SELECT CAST(seq AS TEXT) FROM sqlite_sequence WHERE name='action'`,
    );
    if (sequence.length !== 1 || sequence[0][0] !== lastSeq)
      throw new ActionHistoryError("History publication changed the first-record sequence");
  };
  await verify();
  await publishLocal?.(tx);
  await verify();
}
