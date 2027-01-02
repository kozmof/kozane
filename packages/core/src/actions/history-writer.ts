/** Internal publication of trusted capture receipts. This does not enroll or activate a workspace. */
import { sql } from "drizzle-orm";
import type { Tx, ReadTx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { migrations } from "../generated/migrations.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import type { ActionGroupResult } from "./execution.js";
import { fields, array, id, integer, invocation, json, bindings } from "./recovery-action-data.js";
import { actionInputLimits } from "./input-limits.js";
import { parseRecoveryExecutionSet } from "./shared-recovery-executions.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";
import { populatedTables } from "./table-presence.js";
import { requireRecoveryDestinationSchema } from "./recovery-destination.js";
import { verifyActionConnection } from "./connection.js";
import {
  createRowProjection,
  type ProjectionEffect,
  type ProjectionRow,
  type RowProjection,
} from "./projection.js";
import type { ProtectedAdditions } from "./verified-state.js";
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
/** Metadata identifies the retained original root, including its original device and HLC. */
export interface LaterHistoryPublication extends OriginHistoryPublication {
  readonly source: "rebase" | "authoritative";
}
export class ActionHistoryError extends Error {
  override readonly name = "ActionHistoryError";
}
type Receipt = Record<string, string[]>;
// Cache only the pure conversion of exact observed bytes, never a database read or
// admission decision. Each transaction owns a bounded cache that dies with its handle.
const encodedReceipts = new WeakMap<object, { rows: Map<string, string>; bytes: number }>();
function receiptRow(tx: Tx | ReadTx, observed: string): string {
  let cache = encodedReceipts.get(tx);
  if (!cache) {
    cache = { rows: new Map(), bytes: 0 };
    encodedReceipts.set(tx, cache);
  }
  const cached = cache.rows.get(observed);
  if (cached !== undefined) return cached;
  const encoded = taggedRowKey(decodeCapturedRow(observed));
  const bytes = 2 * (observed.length + encoded.length);
  if (cache.rows.size < 4096 && cache.bytes + bytes <= 4 * 1024 * 1024) {
    cache.rows.set(observed, encoded);
    cache.bytes += bytes;
  }
  return encoded;
}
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
function receiptObservations(tx: Tx | ReadTx) {
  return tx.values(
    sql.join(
      tables.map(
        (table) =>
          sql`SELECT ${table.name},${sql.raw(captureRowSql(table.columns!.map((column) => String(column[1]))))} FROM ${sql.identifier(table.name)}`,
      ),
      sql` UNION ALL `,
    ),
  );
}

/** State from an earlier write that replaces every read of retained history. */
export interface RetainedVerification {
  /** The shared rows before this action. */
  readonly projection: RowProjection;
  /** Refuse any change to protected state other than these additions. */
  readonly verify: (tx: Tx, added?: ProtectedAdditions) => Promise<void>;
}
export interface PublishedHistory {
  /** The shared rows after this action. */
  readonly projection: RowProjection;
  readonly added: ProtectedAdditions;
}
export type ActionHistoryReceiptObservation = Awaited<ReturnType<typeof observeReceipt>>;
/** Compare exact freshly observed bytes. The snapshot belongs only to this verifier. */
export async function observeActionHistoryReceipt(
  tx: Tx | ReadTx,
): Promise<ActionHistoryReceiptObservation> {
  return observeReceipt(tx);
}

// Publication adds known rows. Compare retained bytes directly and canonicalize only
// new rows, keeping separate multiplicities for each table and each observation.
async function observeReceipt(tx: Tx | ReadTx) {
  type Observation = { count: number; seen: number; generation?: symbol };
  const expected = new Map<string, Map<string, Observation>>();
  const initial = await receiptObservations(tx);
  const count = initial.length;
  for (const row of initial) {
    const name = String(row[0]),
      observed = String(row[1]);
    // Retain the same initial encoding validation as a canonical receipt read.
    decodeCapturedRow(observed);
    const entries = expected.get(name) ?? new Map<string, Observation>();
    const entry = entries.get(observed);
    if (entry) entry.count++;
    else entries.set(observed, { count: 1, seen: 0 });
    expected.set(name, entries);
  }
  return async (additions?: Map<string, Map<string, number>>) => {
    const observed = await receiptObservations(tx);
    let remaining = count;
    const pending = new Map<string, Map<string, number>>();
    if (additions) {
      for (const [table, rows] of additions) {
        pending.set(table, new Map(rows));
        for (const n of rows.values()) remaining += n;
      }
    }
    if (observed.length !== remaining) return false;
    // Comparisons run synchronously after their reads. Separate generations isolate
    // overlapping reads and comparisons that return early on a mismatch.
    const generation = Symbol();
    for (const row of observed) {
      const entry = expected.get(String(row[0]))?.get(String(row[1]));
      if (!entry) {
        const rows = pending.get(String(row[0]));
        if (!rows) return false;
        const key = receiptRow(tx, String(row[1]));
        const left = rows.get(key);
        if (!left) return false;
        rows.set(key, left - 1);
        continue;
      }
      if (entry.generation !== generation) {
        entry.generation = generation;
        entry.seen = 0;
      }
      if (++entry.seen > entry.count) return false;
    }
    return true;
  };
}

export async function readActionHistoryReceipt(tx: Tx | ReadTx): Promise<Receipt> {
  const result: Receipt = Object.fromEntries(tables.map(({ name }) => [name, []]));
  for (const row of await receiptObservations(tx))
    result[String(row[0])].push(receiptRow(tx, String(row[1])));
  for (const entries of Object.values(result)) entries.sort();
  return result;
}
function own(
  input: OriginHistoryPublication | LaterHistoryPublication,
  origin: boolean,
  prior?: RowProjection,
) {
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
    ...(origin ? [] : ["source"]),
  ]);
  if (!origin && value.source !== "rebase" && value.source !== "authoritative")
    throw new ActionHistoryError("Later history requires a rebase or authoritative source");
  const metadata = Object.freeze({
    id: id(value.id),
    deviceId: id(value.deviceId),
    epochId: id(value.epochId),
    hlc: id(value.hlc),
    schemaVersion: integer(value.schemaVersion, 0),
    source: origin ? "origin" : (value.source as LaterHistoryPublication["source"]),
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
  const baseline = () =>
    createRowProjection(
      sharedRecoveryPlan.loadOrder,
      array(value.baseline).map((input) => {
        const row = fields(input, ["table", "row"]);
        return Object.freeze({ table: id(row.table), row: parseTaggedRow(row.row) });
      }),
    );
  const target = (prior ?? baseline()).apply(effects);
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
  const populated = await populatedTables(tx, sharedRecoveryPlan.loadOrder);
  for (const table of sharedRecoveryPlan.loadOrder) {
    if (!populated.has(table.name)) {
      target.verifyInstalledRows(table.name, []);
      continue;
    }
    const rows = await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(table.columns))} FROM ${sql.identifier(table.name)}`,
    );
    target.verifyInstalledRows(
      table.name,
      rows.map((row) => decodeCapturedRow(String(row[0]))),
    );
  }
}
/**
 * Compare every row that an effect touched, and the size of every shared table. Each effect was
 * already applied to the remembered rows with its exact before image. An effect whose write was
 * ignored therefore differs here. Database triggers record every other change as an effect.
 */
async function verifyTouchedRows(
  tx: Tx,
  target: RowProjection,
  effects: ReturnType<typeof own>["effects"],
) {
  const sizes = (
    await tx.values(
      sql`SELECT ${sql.join(
        sharedRecoveryPlan.loadOrder.map(
          ({ name }) => sql`(SELECT count(*) FROM main.${sql.identifier(name)})`,
        ),
        sql`,`,
      )}`,
    )
  )[0];
  for (const [n, { name }] of sharedRecoveryPlan.loadOrder.entries())
    if (Number(sizes?.[n]) !== target.size(name))
      throw new ActionHistoryError(`Captured rows differ from their effects: ${name}`);
  const tables = new Map(sharedRecoveryPlan.loadOrder.map((table) => [table.name, table]));
  const seen = new Set<string>();
  for (const { table: name, key } of effects) {
    const identity = JSON.stringify([name, taggedRowKey(key)]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const table = tables.get(name)!;
    const rows = await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(table.columns))} FROM main.${sql.identifier(name)} WHERE ${sql.join(
        table.primaryKey.map((column) => {
          const value = key[column];
          if (value?.[0] !== "text") throw new ActionHistoryError("Shared keys require text");
          return sql`${sql.identifier(column)}=${value[1]}`;
        }),
        sql` AND `,
      )}`,
    );
    const expected = target.find(name, key);
    if (
      rows.length !== (expected ? 1 : 0) ||
      (expected && taggedRowKey(decodeCapturedRow(String(rows[0][0]))) !== taggedRowKey(expected))
    )
      throw new ActionHistoryError(`Captured rows differ from their effects: ${name}`);
  }
}
/** Read back exactly the rows that this origin publication added. */
async function verifyAddedRows(
  tx: Tx,
  rootId: string,
  effectSetId: string,
  additions: ReadonlyMap<string, ReadonlyMap<string, number>>,
) {
  for (const table of tables) {
    const expected = additions.get(table.name);
    if (!expected) continue;
    const owner =
      table.name === "action"
        ? sql`root_id=${rootId}`
        : table.name === "action_effect_set"
          ? sql`id=${effectSetId}`
          : sql`effect_set_id=${effectSetId}`;
    const remaining = new Map(expected);
    for (const row of await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(table.columns!.map((column) => String(column[1]))))} FROM main.${sql.identifier(table.name)} WHERE ${owner}`,
    )) {
      const key = receiptRow(tx, String(row[0]));
      const left = remaining.get(key);
      if (!left) throw new ActionHistoryError("History publication changed its receipt");
      if (left === 1) remaining.delete(key);
      else remaining.set(key, left - 1);
    }
    if (remaining.size) throw new ActionHistoryError("History publication changed its receipt");
  }
}

async function retainedOrigin(tx: Tx, publication: ReturnType<typeof own>) {
  const { metadata, set } = publication;
  const roots = await tx.values(
    sql`SELECT root_id,parent_id,kind,CAST(contract_ver AS TEXT),input,generated,hlc,device_id,epoch_id,CAST(schema_ver AS TEXT) FROM action WHERE id=${set.invocation.id}`,
  );
  const root = roots[0];
  if (
    roots.length !== 1 ||
    root[0] !== set.invocation.id ||
    root[1] !== null ||
    root[2] !== set.invocation.kind ||
    root[3] !== String(set.invocation.contractVersion) ||
    root[6] !== metadata.hlc ||
    root[7] !== metadata.deviceId ||
    root[8] !== metadata.epochId ||
    root[9] !== String(metadata.schemaVersion)
  )
    throw new ActionHistoryError("Later history differs from its original root metadata");
  if (
    JSON.stringify(json(JSON.parse(String(root[4])), actionInputLimits(set.invocation.kind))) !==
      JSON.stringify(set.invocation.input) ||
    JSON.stringify(bindings(JSON.parse(String(root[5])))) !== JSON.stringify(set.generated)
  )
    throw new ActionHistoryError("Later history changes its original root invocation or bindings");
  for (const entry of set.executions) {
    const originals = await tx.values(
      sql`SELECT a.root_id,a.kind,CAST(a.contract_ver AS TEXT),a.device_id,a.epoch_id,CAST(a.schema_ver AS TEXT) FROM action a JOIN action_execution e ON e.action_id=a.id JOIN action_effect_set s ON s.id=e.effect_set_id AND s.root_id=a.root_id AND s.source='origin' AND s.complete=1 WHERE a.id=${entry.id}`,
    );
    const original = originals[0];
    if (
      originals.length !== 1 ||
      original[0] !== set.invocation.id ||
      original[1] !== entry.kind ||
      original[2] !== String(entry.contractVersion) ||
      original[3] !== metadata.deviceId ||
      original[4] !== metadata.epochId ||
      original[5] !== String(metadata.schemaVersion)
    )
      throw new ActionHistoryError("Later execution requires an action from its completed origin");
  }
}

/** The caller owns rollback, must propagate rejection and must await the owning transaction's commit. */
export async function publishOriginActionHistory(
  tx: Tx,
  input: OriginHistoryPublication,
  publishLocal?: (tx: Tx) => Promise<void>,
  retained?: ActionHistoryReceiptObservation | RetainedVerification,
): Promise<PublishedHistory> {
  return publishActionHistory(tx, input, true, publishLocal, retained);
}

/** Publish actual later executions without changing originals or allocating first-record sequences. */
export async function publishLaterActionHistory(
  tx: Tx,
  input: LaterHistoryPublication,
  publishLocal?: (tx: Tx) => Promise<void>,
  retained?: ActionHistoryReceiptObservation,
): Promise<PublishedHistory> {
  return publishActionHistory(tx, input, false, publishLocal, retained);
}

async function publishActionHistory(
  tx: Tx,
  input: OriginHistoryPublication | LaterHistoryPublication,
  origin: boolean,
  publishLocal?: (tx: Tx) => Promise<void>,
  // Capture supplies its own earlier observation of this transaction. Comparing against it
  // also covers everything between that observation and publication. A capture that reuses
  // verified state supplies that state instead.
  retained?: ActionHistoryReceiptObservation | RetainedVerification,
): Promise<PublishedHistory> {
  if (isDatabaseHandle(tx))
    throw new ActionHistoryError("History publication requires an owning transaction");
  if (publishLocal !== undefined && typeof publishLocal !== "function")
    throw new ActionHistoryError("Local history publication requires a callback");
  // Own all data before SQL or a trusted publication callback can yield.
  const prior = typeof retained === "object" ? retained : undefined;
  const publication = own(input, origin, prior?.projection);
  const { metadata, set, effects, target } = publication;
  const connection = (query: string) => tx.values(sql.raw(query));
  await verifyActionConnection(connection);
  if (prior) await prior.verify(tx);
  else await requireRecoveryDestinationSchema(tx);
  await clear(tx);
  if (!origin) await retainedOrigin(tx, publication);
  if (prior) await verifyTouchedRows(tx, target, effects);
  else await verifyRows(tx, target);
  const additions = new Map<string, Map<string, number>>();
  const matchesReceipt =
    typeof retained === "function" ? retained : prior ? null : await observeReceipt(tx);
  const sequenceBefore = await tx.values(
    sql`SELECT CAST(seq AS TEXT),typeof(seq) FROM sqlite_sequence WHERE name='action'`,
  );
  if (
    !origin &&
    (sequenceBefore.length !== 1 ||
      typeof sequenceBefore[0][0] !== "string" ||
      sequenceBefore[0][1] !== "integer" ||
      !/^[1-9][0-9]*$/.test(sequenceBefore[0][0]) ||
      BigInt(sequenceBefore[0][0]) > 9223372036854775807n)
  )
    throw new ActionHistoryError("Later history requires an exact retained first-record sequence");
  const append = (table: string, row: StoredRow) => {
    const rows = additions.get(table) ?? new Map<string, number>();
    const key = stored(row);
    rows.set(key, (rows.get(key) ?? 0) + 1);
    additions.set(table, rows);
  };
  let lastSeq = origin ? "" : String(sequenceBefore[0]?.[0]);
  for (const entry of set.executions) {
    const generated = entry.parentId === null ? set.generated : entry.generated;
    const inputJson = JSON.stringify(entry.input),
      generatedJson = JSON.stringify(generated);
    if (origin) {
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
        throw new ActionHistoryError(
          "History publication did not retain its first-record sequence",
        );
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
    }
    if (entry.parentId === null)
      await tx.run(
        sql`INSERT INTO action_effect_set(id,root_id,source) VALUES(${metadata.id},${entry.id},${metadata.source})`,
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
    source: metadata.source,
    complete: 1,
  });
  const added: ProtectedAdditions = Object.freeze({
    rows: Object.freeze(
      Object.fromEntries(
        [...additions].map(([name, rows]) => [name, [...rows.values()].reduce((a, n) => a + n, 0)]),
      ),
    ),
    sequence: lastSeq,
  });
  const verify = async () => {
    await verifyActionConnection(connection);
    if (!matchesReceipt) {
      await prior!.verify(tx, added);
      await clear(tx);
      await verifyTouchedRows(tx, target, effects);
      await verifyAddedRows(tx, set.invocation.id, metadata.id, additions);
      return;
    }
    await requireRecoveryDestinationSchema(tx);
    await clear(tx);
    await verifyRows(tx, target);
    if (!(await matchesReceipt(additions)))
      throw new ActionHistoryError("History publication changed its receipt or retained history");
    const sequence = await tx.values(
      sql`SELECT CAST(seq AS TEXT),typeof(seq) FROM sqlite_sequence WHERE name='action'`,
    );
    if (sequence.length !== 1 || sequence[0][0] !== lastSeq || sequence[0][1] !== "integer")
      throw new ActionHistoryError("History publication changed the first-record sequence");
  };
  await verify();
  await publishLocal?.(tx);
  await verify();
  return Object.freeze({ projection: target, added });
}
