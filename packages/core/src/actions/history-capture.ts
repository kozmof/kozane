/** Opt-in capture for one owning transaction. Workspace enrollment and persistent guards are separate. */
import { sql } from "drizzle-orm";
import type { Tx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { migrations } from "../generated/migrations.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { requireCaptureTriggerPolicy } from "./trigger-policy.js";
import {
  actionWorkspaceEnrollmentInTx,
  requireActionWorkspaceCaptureAdmission,
} from "./workspace-enrollment.js";
import { normalizeSchemaSql } from "../migrations/schema-reader.js";
import {
  readActionWorkspaceMaterialization,
  workspaceCaptureAuthorityReceipt,
  appendWorkspaceMaterialization,
} from "./workspace-materialization.js";
import { array, fields, id, integer, invocation } from "./recovery-action-data.js";
import { actionBindingPath, type ActionBindingMap } from "./bindings.js";
import { configureActionConnection, verifyActionConnection } from "./connection.js";
import { requireRecoveryDestinationSchema } from "./recovery-destination.js";
import {
  recoveryEpochReceipt,
  requireRecoveryCaptureAdmission,
} from "./recovery-epoch-admission.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";
import {
  recoveryMaterializationReceipt,
  verifiedRecoveryMaterialization,
  appendRecoveryMaterialization,
} from "./recovery-materialization.js";
import { parseRecoveryExecutionSet } from "./shared-recovery-executions.js";
import { captureRowSql, decodeCapturedRow } from "./sql-codec.js";
import type { ProjectionRow } from "./projection.js";
import type { ActionExecutionRecord, ActionGroupResult } from "./execution.js";
import type { ActionHistoryCheckpointSelection } from "./action-history-checkpoint.js";
import {
  publishOriginActionHistory,
  publishLaterActionHistory,
  readActionHistoryReceipt,
  type OriginHistoryPublication,
} from "./history-writer.js";

export interface ActionHistoryCaptureOptions {
  /** Required when capturing an explicitly enrolled normal workspace. */
  readonly workspaceId?: string;
  readonly id: string;
  readonly source: "origin" | "rebase" | "authoritative";
  readonly deviceId: string;
  readonly epochId: string;
  readonly hlc: string;
  readonly schemaVersion: number;
}
/** Immutable captured inputs, actual executions and complete shared row images for a trusted host. */
export type ActionHistoryCaptureReceipt = OriginHistoryPublication;
export class ActionHistoryCaptureError extends Error {
  override readonly name = "ActionHistoryCaptureError";
}
type Entry = Omit<ActionExecutionRecord, "generated">;
const contextName = "kozane_action_capture_context";
const effectsName = "kozane_action_capture_effect";
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
function definition(type: string, name: string, table: string, statement: string) {
  return Object.freeze({
    type,
    name,
    table,
    statement,
    sql: normalizeSchemaSql(statement.replace(/^CREATE TEMP /, "CREATE ")),
  });
}
const definitions = Object.freeze([
  definition(
    "table",
    contextName,
    contextName,
    `CREATE TEMP TABLE ${quote(contextName)} (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), root_id TEXT NOT NULL,
    action_id TEXT, execution_ord INTEGER, next_ord INTEGER NOT NULL DEFAULT 0,
    next_execution_ord INTEGER NOT NULL DEFAULT 0,
    CHECK(typeof(next_ord)='integer' AND next_ord BETWEEN 0 AND 9007199254740991),
    CHECK(typeof(next_execution_ord)='integer' AND next_execution_ord BETWEEN 0 AND 9007199254740991),
    CHECK((action_id IS NULL AND execution_ord IS NULL) OR (action_id IS NOT NULL AND typeof(execution_ord)='integer' AND execution_ord>=0 AND execution_ord<next_execution_ord))
  )`,
  ),
  definition(
    "table",
    effectsName,
    effectsName,
    `CREATE TEMP TABLE ${quote(effectsName)} (
    ord INTEGER PRIMARY KEY CHECK(ord>=0), action_id TEXT NOT NULL, execution_ord INTEGER NOT NULL,
    tbl TEXT NOT NULL, op TEXT NOT NULL, row_key TEXT NOT NULL,
    before_image TEXT, after_image TEXT
  )`,
  ),
  ...sharedRecoveryPlan.loadOrder.flatMap((table) =>
    (
      [
        ["I", "INSERT"],
        ["U", "UPDATE"],
        ["D", "DELETE"],
      ] as const
    ).map(([op, event]) => {
      const name = `kozane_action_capture_${table.name}_${op}`;
      const source = op === "D" ? "OLD" : "NEW";
      const changedKey = table.primaryKey
        .map((column) => `OLD.${quote(column)} IS NOT NEW.${quote(column)}`)
        .join(" OR ");
      return definition(
        "trigger",
        name,
        table.name,
        `CREATE TEMP TRIGGER ${quote(name)} BEFORE ${event} ON main.${quote(table.name)} BEGIN
      SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM ${quote(contextName)} WHERE singleton=1 AND action_id IS NOT NULL) THEN RAISE(ABORT,'Action capture requires an active handler') END;
      ${op === "U" ? `SELECT CASE WHEN ${changedKey} THEN RAISE(ABORT,'Action capture refuses primary key changes') END;` : ""}
      INSERT INTO ${quote(effectsName)} SELECT next_ord,action_id,execution_ord,'${table.name}','${op}',${captureRowSql(table.primaryKey, source)},${op === "I" ? "NULL" : captureRowSql(table.columns, "OLD")},${op === "D" ? "NULL" : captureRowSql(table.columns, "NEW")} FROM ${quote(contextName)} WHERE singleton=1;
      UPDATE ${quote(contextName)} SET next_ord=next_ord+1 WHERE singleton=1;
    END`,
      );
    }),
  ),
  definition(
    "trigger",
    "kozane_action_capture_effect_insert",
    effectsName,
    `CREATE TEMP TRIGGER "kozane_action_capture_effect_insert" BEFORE INSERT ON ${quote(effectsName)} BEGIN
    SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM ${quote(contextName)} WHERE singleton=1 AND action_id=NEW.action_id AND execution_ord=NEW.execution_ord AND next_ord=NEW.ord) THEN RAISE(ABORT,'Captured effect attribution differs from its handler') END;
  END`,
  ),
  ...(["UPDATE", "DELETE"] as const).map((event) =>
    definition(
      "trigger",
      `kozane_action_capture_effect_${event.toLowerCase()}`,
      effectsName,
      `CREATE TEMP TRIGGER ${quote(`kozane_action_capture_effect_${event.toLowerCase()}`)} BEFORE ${event} ON ${quote(effectsName)} BEGIN SELECT RAISE(ABORT,'Captured effects are append-only'); END`,
    ),
  ),
]);
const expectedTemp = JSON.stringify(
  [...definitions]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ type, name, table, sql }) => [type, name, table, sql]),
);
async function temporarySchema(tx: Tx) {
  const rows = await tx.values(
    sql`SELECT type,name,tbl_name,sql FROM sqlite_temp_schema ORDER BY name`,
  );
  return JSON.stringify(
    rows.map((row) => [
      row[0],
      row[1],
      row[2],
      typeof row[3] === "string" ? normalizeSchemaSql(row[3]) : null,
    ]),
  );
}
async function stableReceipt(tx: Tx) {
  const schema = await tx.values(
    sql`SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY type,name`,
  );
  const history = await tx.values(
    sql`SELECT ${sql.raw(captureRowSql(["id", "hash", "created_at"]))} FROM main.__drizzle_migrations`,
  );
  return JSON.stringify({
    schema: schema.map((row) => [row[0], row[1], row[2], row[3]]),
    history: history.map((row) => row[0]).sort(),
  });
}
async function protectedReceipt(tx: Tx) {
  const sequence = await tx.values(
    sql`SELECT CAST(seq AS TEXT),typeof(seq) FROM main.sqlite_sequence WHERE name='action'`,
  );
  return JSON.stringify({
    history: await readActionHistoryReceipt(tx),
    sequence: sequence.map((row) => [row[0], row[1]]),
  });
}
async function baselineRows(tx: Tx): Promise<readonly ProjectionRow[]> {
  const rows: ProjectionRow[] = [];
  for (const table of sharedRecoveryPlan.loadOrder)
    for (const row of await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(table.columns))} FROM main.${sql.identifier(table.name)}`,
    ))
      rows.push(Object.freeze({ table: table.name, row: decodeCapturedRow(String(row[0])) }));
  return Object.freeze(rows);
}
function entryData(input: Entry): Entry {
  const value = fields(input, [
    "id",
    "kind",
    "contractVersion",
    "input",
    "parentId",
    "executionOrd",
  ]);
  return Object.freeze({
    ...invocation({
      id: value.id,
      kind: value.kind,
      contractVersion: value.contractVersion,
      input: value.input,
    }),
    parentId: value.parentId === null ? null : id(value.parentId),
    executionOrd: integer(value.executionOrd, 0),
  });
}

/** Recording fills the composition plan only after its direct children have completed. */
function finalizedCompositionEntry(
  entered: Entry,
  input: unknown,
  entries: readonly Entry[],
  generated: ActionBindingMap,
): Entry {
  if (
    entered.kind !== "system.compose" ||
    entered.contractVersion > 8 ||
    JSON.stringify(entered.input) !== '{"args":{},"body":{"children":[]}}'
  )
    return entered;
  const value = fields(input, ["args", "body"]);
  fields(value.args, []);
  const children = array(fields(value.body, ["children"]).children);
  const direct = entries.filter((entry) => entry.parentId === entered.id);
  if (children.length !== direct.length)
    throw new ActionHistoryCaptureError("Composition completion differs from its entered children");
  for (const [n, input] of children.entries()) {
    const child = fields(input, ["id", "path", "kind", "input"]),
      entry = direct[n],
      path = array(child.path);
    if (
      !path.length ||
      path.some((key) => typeof key !== "string" || !key) ||
      child.id !== entry.id ||
      child.kind !== entry.kind ||
      JSON.stringify(child.input) !== JSON.stringify(entry.input)
    )
      throw new ActionHistoryCaptureError("Composition completion differs from its entered child");
    const binding =
      generated[
        actionBindingPath(entry.kind, "root", entered.kind, "child", ...(path as string[]))
      ];
    if (binding?.type !== "child-id" || binding.value !== entry.id)
      throw new ActionHistoryCaptureError(
        "Composition completion differs from its child binding path",
      );
  }
  return Object.freeze({ ...entered, input });
}

/** Fresh hooks for one recording or replay attempt. The caller must propagate errors and own commit. */
export function createActionHistoryCaptureHooks(
  input: ActionHistoryCaptureOptions,
  publishLocal?: (tx: Tx, publication: ActionHistoryCaptureReceipt) => Promise<void>,
) {
  const value = fields(input, [
    "id",
    "source",
    "deviceId",
    "epochId",
    "hlc",
    "schemaVersion",
    ...(input && Object.hasOwn(input, "workspaceId") ? ["workspaceId"] : []),
  ]);
  const workspaceId = value.workspaceId === undefined ? undefined : id(value.workspaceId);
  if (value.source !== "origin" && value.source !== "rebase" && value.source !== "authoritative")
    throw new ActionHistoryCaptureError("Capture requires an explicit history source");
  const metadata = Object.freeze({
    id: id(value.id),
    deviceId: id(value.deviceId),
    epochId: id(value.epochId),
    hlc: id(value.hlc),
    schemaVersion: integer(value.schemaVersion, 0),
  });
  const source = value.source;
  if (metadata.schemaVersion !== migrations.at(-1)!.idx)
    throw new ActionHistoryCaptureError("Capture requires the current schema");
  if (publishLocal !== undefined && typeof publishLocal !== "function")
    throw new ActionHistoryCaptureError("Capture local publication requires a callback");
  const entries: Entry[] = [],
    byId = new Map<string, Entry>(),
    stack: string[] = [];
  const ownership: { ord: number; actionId: string | null }[] = [];
  let owner: Tx | undefined,
    used = false,
    closed = false,
    stable = "",
    protectedRows = "",
    epochReceipt = "",
    materializationReceipt = "",
    enrollmentReceipt = "",
    workspaceReceipt = "",
    activated = false,
    rootId = "";
  let baseline: readonly ProjectionRow[] = [];
  let workspaceSelection: ActionHistoryCheckpointSelection | undefined;
  const scope = async (
    tx: Tx,
    phase: "between" | "handler" | "publication",
    actionId: string | null,
  ) => {
    const rows = await tx.values(
      sql`SELECT singleton,root_id,action_id,effect_set_id,device_id,epoch_id,CAST(schema_ver AS TEXT),phase,typeof(schema_ver) FROM action_capture_scope`,
    );
    const expected = [
      1,
      rootId,
      actionId,
      metadata.id,
      metadata.deviceId,
      metadata.epochId,
      String(metadata.schemaVersion),
      phase,
      "integer",
    ];
    if (rows.length !== 1 || !expected.every((value, index) => rows[0][index] === value))
      throw new ActionHistoryCaptureError(
        "Durable capture scope differs from its owning execution",
      );
  };
  const checkOwner = (tx: Tx) => {
    if (!owner || tx !== owner || closed)
      throw new ActionHistoryCaptureError("Capture hooks are not active in this transaction");
  };
  const verifyProtected = async (tx: Tx) => {
    await verifyActionConnection((query) => tx.values(sql.raw(query)));
    if ((await stableReceipt(tx)) !== stable || (await protectedReceipt(tx)) !== protectedRows)
      throw new ActionHistoryCaptureError("Capture changed protected history or schema");
    if ((await recoveryEpochReceipt(tx)) !== epochReceipt)
      throw new ActionHistoryCaptureError("Capture changed recovery epoch authority");
    if (JSON.stringify(await actionWorkspaceEnrollmentInTx(tx)) !== enrollmentReceipt)
      throw new ActionHistoryCaptureError("Capture changed workspace enrollment authority");
    if ((await workspaceCaptureAuthorityReceipt(tx)) !== workspaceReceipt)
      throw new ActionHistoryCaptureError(
        "Capture changed workspace baseline or selection authority",
      );
    if (JSON.stringify(await recoveryMaterializationReceipt(tx)) !== materializationReceipt)
      throw new ActionHistoryCaptureError("Capture changed current materialization");
  };
  const verifyLive = async (tx: Tx) => {
    checkOwner(tx);
    await verifyProtected(tx);
    if ((await temporarySchema(tx)) !== expectedTemp)
      throw new ActionHistoryCaptureError("Capture temporary schema changed");
    const active = stack.at(-1) ?? null;
    await scope(tx, active === null ? "between" : "handler", active);
    const marker = await tx.values(
      sql`SELECT root_id,action_id,CAST(execution_ord AS TEXT),CAST(next_execution_ord AS TEXT),CAST(next_ord AS TEXT) FROM temp.${sql.identifier(contextName)} WHERE singleton=1`,
    );
    if (
      marker.length !== 1 ||
      marker[0][0] !== rootId ||
      marker[0][1] !== active ||
      marker[0][2] !== (active === null ? null : String(byId.get(active)!.executionOrd)) ||
      marker[0][3] !== String(entries.length) ||
      typeof marker[0][4] !== "string"
    )
      throw new ActionHistoryCaptureError("Capture handler marker differs from its execution");
    const count = await tx.values(
      sql`SELECT (SELECT next_ord FROM temp.${sql.identifier(contextName)} WHERE singleton=1)=count(*) AND (count(*)=0 OR (min(ord)=0 AND max(ord)=count(*)-1)) FROM temp.${sql.identifier(effectsName)}`,
    );
    if (Number(count[0]?.[0]) !== 1)
      throw new ActionHistoryCaptureError("Capture effect order has gaps");
    const nextOrd = integer(Number(marker[0][4]), 0);
    if (String(nextOrd) !== marker[0][4])
      throw new ActionHistoryCaptureError("Capture effect counter is not exact");
    return nextOrd;
  };
  return Object.freeze({
    enter: async (tx: Tx, input: Entry) => {
      const entry = entryData(input);
      if (entry.parentId === null) {
        if (used || isDatabaseHandle(tx))
          throw new ActionHistoryCaptureError(
            "Capture hooks require one owning transaction attempt",
          );
        used = true;
        owner = tx;
        rootId = entry.id;
        await configureActionConnection((query) => tx.values(sql.raw(query)));
        await requireRecoveryDestinationSchema(tx);
        requireCaptureTriggerPolicy(
          canonicalSchemaManifest,
          sharedRecoveryPlan.loadOrder.map((table) => table.name),
        );
        const enrolled = await requireActionWorkspaceCaptureAdmission(
          tx,
          { ...metadata, workspaceId },
          source,
        );
        enrollmentReceipt = JSON.stringify(enrolled);
        if (enrolled)
          workspaceSelection = await readActionWorkspaceMaterialization(tx, {
            workspaceId: enrolled.workspaceId,
            deviceId: enrolled.deviceId,
            epochId: enrolled.epochId,
          });
        workspaceReceipt = await workspaceCaptureAuthorityReceipt(tx);
        try {
          activated =
            !enrolled && (await requireRecoveryCaptureAdmission(tx, metadata, source)) === true;
        } catch (error) {
          throw new ActionHistoryCaptureError(
            error instanceof Error ? error.message : "Recovery capture admission failed",
          );
        }
        if ((await tx.values(sql`SELECT 1 FROM action_capture_scope LIMIT 1`)).length)
          throw new ActionHistoryCaptureError("Capture requires an empty durable scope");
        const clear = await tx.values(
          sql`SELECT count(*) FROM action_context WHERE singleton=1 AND root_id IS NULL AND action_id IS NULL AND effect_set_id IS NULL AND next_ord=0 AND next_execution_ord=0 AND mode='record'`,
        );
        if (Number(clear[0]?.[0]) !== 1)
          throw new ActionHistoryCaptureError("Capture requires a clear history context");
        stable = await stableReceipt(tx);
        protectedRows = await protectedReceipt(tx);
        epochReceipt = await recoveryEpochReceipt(tx);
        if (activated) workspaceSelection = await verifiedRecoveryMaterialization(tx);
        materializationReceipt = JSON.stringify(await recoveryMaterializationReceipt(tx));
        baseline = await baselineRows(tx);
        for (const item of definitions) await tx.run(sql.raw(item.statement));
        await tx.run(
          sql`INSERT INTO temp.${sql.identifier(contextName)}(singleton,root_id) VALUES(1,${entry.id})`,
        );
        await tx.run(
          sql`INSERT INTO action_capture_scope(singleton,root_id,action_id,effect_set_id,device_id,epoch_id,schema_ver,phase) VALUES(1,${rootId},NULL,${metadata.id},${metadata.deviceId},${metadata.epochId},${metadata.schemaVersion},'between')`,
        );
      }
      const nextOrd = await verifyLive(tx);
      if (
        entry.executionOrd !== entries.length ||
        entry.parentId !== (stack.at(-1) ?? null) ||
        byId.has(entry.id)
      )
        throw new ActionHistoryCaptureError(
          "Capture entry order or parent differs from its handler",
        );
      entries.push(entry);
      byId.set(entry.id, entry);
      stack.push(entry.id);
      ownership.push({ ord: nextOrd, actionId: entry.id });
      await tx.run(
        sql`UPDATE temp.${sql.identifier(contextName)} SET action_id=${entry.id},execution_ord=${entry.executionOrd},next_execution_ord=${entries.length} WHERE singleton=1`,
      );
      await tx.run(
        sql`UPDATE action_capture_scope SET action_id=${entry.id},phase='handler' WHERE singleton=1`,
      );
      if ((await verifyLive(tx)) !== nextOrd)
        throw new ActionHistoryCaptureError("Capture entry changed application rows");
    },
    leave: async (tx: Tx, actionId: string, parentId: string | null) => {
      const nextOrd = await verifyLive(tx);
      if (stack.at(-1) !== actionId || byId.get(actionId)?.parentId !== parentId)
        throw new ActionHistoryCaptureError("Capture leave differs from its handler");
      stack.pop();
      ownership.push({ ord: nextOrd, actionId: parentId });
      await tx.run(
        sql`UPDATE temp.${sql.identifier(contextName)} SET action_id=${parentId},execution_ord=${parentId === null ? null : byId.get(parentId)!.executionOrd} WHERE singleton=1`,
      );
      await tx.run(
        sql`UPDATE action_capture_scope SET action_id=${parentId},phase=${parentId === null ? "between" : "handler"} WHERE singleton=1`,
      );
      if ((await verifyLive(tx)) !== nextOrd)
        throw new ActionHistoryCaptureError("Capture leave changed application rows");
    },
    complete: async (tx: Tx, input: ActionGroupResult) => {
      await verifyLive(tx);
      if (stack.length)
        throw new ActionHistoryCaptureError("Capture completion requires closed handlers");
      const group = fields(input, ["result", "invocation", "generated", "executions"]);
      const rows = await tx.values(
        sql`SELECT CAST(ord AS TEXT),action_id,CAST(execution_ord AS TEXT),tbl,op,row_key,before_image,after_image FROM temp.${sql.identifier(effectsName)} ORDER BY ord`,
      );
      const image = (value: unknown) => {
        if (typeof value !== "string")
          throw new ActionHistoryCaptureError("Captured image requires SQL text");
        return decodeCapturedRow(value);
      };
      let boundary = 0;
      const effects = Object.freeze(
        rows.map((row, ord) => {
          while (boundary + 1 < ownership.length && ownership[boundary + 1].ord <= ord) boundary++;
          const actionId = id(row[1]),
            entry = byId.get(actionId);
          if (
            row[0] !== String(ord) ||
            !entry ||
            row[2] !== String(entry.executionOrd) ||
            ownership[boundary]?.actionId !== actionId ||
            (row[4] !== "I" && row[4] !== "U" && row[4] !== "D")
          )
            throw new ActionHistoryCaptureError("Captured effect differs from its handler");
          return Object.freeze({
            ord,
            actionId,
            executionOrd: entry.executionOrd,
            table: id(row[3]),
            op: row[4],
            key: image(row[5]),
            before: row[6] === null ? null : image(row[6]),
            after: row[7] === null ? null : image(row[7]),
          });
        }),
      );
      const set = parseRecoveryExecutionSet(
        {
          id: metadata.id,
          invocation: group.invocation,
          generated: group.generated,
          executions: group.executions,
          effects: effects.map(({ ord, actionId, executionOrd }) => ({
            ord,
            actionId,
            executionOrd,
          })),
        },
        { id: metadata.id, rootId: entries[0].id, executionCount: entries.length },
        effects.length,
      );
      for (const [n, entry] of set.executions.entries()) {
        const { generated: _, ...actual } = entry;
        const expected =
          source === "origin" && n === 0
            ? finalizedCompositionEntry(entries[n], actual.input, entries, entry.generated)
            : entries[n];
        if (JSON.stringify(actual) !== JSON.stringify(expected))
          throw new ActionHistoryCaptureError(
            "Capture execution differs from the entered invocation",
          );
      }
      const publication = Object.freeze({
        ...metadata,
        invocation: set.invocation,
        generated: set.generated,
        executions: set.executions,
        baseline,
        effects,
      });
      closed = true;
      for (const item of definitions.filter((item) => item.type === "trigger"))
        await tx.run(sql.raw(`DROP TRIGGER temp.${quote(item.name)}`));
      await tx.run(sql.raw(`DROP TABLE temp.${quote(effectsName)}`));
      await tx.run(sql.raw(`DROP TABLE temp.${quote(contextName)}`));
      await verifyProtected(tx);
      await scope(tx, "between", null);
      await tx.run(sql`UPDATE action_capture_scope SET phase='publication' WHERE singleton=1`);
      const publish = async (tx: Tx) => {
        await scope(tx, "publication", null);
        if ((await recoveryEpochReceipt(tx)) !== epochReceipt)
          throw new ActionHistoryCaptureError("Local publication changed recovery epoch authority");
        await publishLocal?.(tx, publication);
        if ((await workspaceCaptureAuthorityReceipt(tx)) !== workspaceReceipt)
          throw new ActionHistoryCaptureError("Local publication changed workspace authority");
        if (JSON.stringify(await recoveryMaterializationReceipt(tx)) !== materializationReceipt)
          throw new ActionHistoryCaptureError("Local publication changed current materialization");
        await scope(tx, "publication", null);
        if ((await stableReceipt(tx)) !== stable)
          throw new ActionHistoryCaptureError(
            "Local publication changed capture schema or migrations",
          );
      };
      if (source === "origin") await publishOriginActionHistory(tx, publication, publish);
      else await publishLaterActionHistory(tx, Object.freeze({ ...publication, source }), publish);
      await appendWorkspaceMaterialization(tx, rootId, metadata.id, workspaceSelection);
      workspaceReceipt = await workspaceCaptureAuthorityReceipt(tx);
      if (activated) {
        await appendRecoveryMaterialization(tx, rootId, metadata.id);
        materializationReceipt = JSON.stringify(await recoveryMaterializationReceipt(tx));
      }
      await scope(tx, "publication", null);
      if ((await recoveryEpochReceipt(tx)) !== epochReceipt)
        throw new ActionHistoryCaptureError("Publication changed recovery epoch authority");
      await tx.run(sql`DELETE FROM action_capture_scope WHERE singleton=1`);
      if ((await tx.values(sql`SELECT 1 FROM action_capture_scope LIMIT 1`)).length)
        throw new ActionHistoryCaptureError("Capture did not clear its durable scope");
      const enrolled = await actionWorkspaceEnrollmentInTx(tx);
      if (enrolled)
        await readActionWorkspaceMaterialization(tx, {
          workspaceId: enrolled.workspaceId,
          deviceId: enrolled.deviceId,
          epochId: enrolled.epochId,
        });
    },
  });
}
