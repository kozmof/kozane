/** Persistent capture for one owning transaction. Enrollment and publication retain their own guards. */
import { sql } from "drizzle-orm";
import type { DB, Tx } from "../database.js";
import { readForWriter } from "../read-for-writer.js";
import { isDatabaseHandle } from "../database-handles.js";
import { persistentWriter } from "../persistent-writer.js";
import { migrations } from "../generated/migrations.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { requireCaptureTriggerPolicy } from "./trigger-policy.js";
import {
  actionWorkspaceEnrollmentInTx,
  requireActionWorkspaceCaptureAdmission,
  type ActionWorkspaceIdentity,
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
import { createChangeLedger } from "./change-ledger.js";
import {
  hasVerifiedState,
  matchesProtectedState,
  readProtectedState,
  rememberVerifiedState,
  takeVerifiedState,
  type ProtectedAdditions,
  type VerifiedState,
} from "./verified-state.js";
import { requireRecoveryDestinationSchema } from "./recovery-destination.js";
import {
  recoveryEpochReceipt,
  requireRecoveryCaptureAdmission,
} from "./recovery-epoch-admission.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";
import { populatedTables } from "./table-presence.js";
import {
  recoveryMaterializationReceipt,
  verifiedRecoveryMaterialization,
  appendRecoveryMaterialization,
} from "./recovery-materialization.js";
import { parseRecoveryExecutionSet } from "./shared-recovery-executions.js";
import { captureRowSql, decodeCapturedRow } from "./sql-codec.js";
import { createRowProjection, type ProjectionRow, type RowProjection } from "./projection.js";
import type { ActionExecutionRecord, ActionGroupResult } from "./execution.js";
import type { ActionHistoryCheckpointSelection } from "./action-history-checkpoint.js";
import {
  publishOriginActionHistory,
  publishLaterActionHistory,
  observeActionHistoryReceipt,
  type ActionHistoryReceiptObservation,
  type RetainedVerification,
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
async function bufferReceipt(tx: Tx) {
  const context = await tx.values(
    sql`SELECT singleton,root_id,effect_set_id,action_id,CAST(execution_ord AS TEXT),CAST(next_execution_ord AS TEXT),CAST(next_ord AS TEXT) FROM main.${sql.identifier(contextName)} ORDER BY singleton`,
  );
  const effects = await tx.values(
    sql`SELECT CAST(ord AS TEXT),action_id,CAST(execution_ord AS TEXT),tbl,op,row_key,before_image,after_image FROM main.${sql.identifier(effectsName)} ORDER BY ord`,
  );
  return JSON.stringify({
    context: context.map((row) => Array.from(row)),
    effects: effects.map((row) => Array.from(row)),
  });
}
async function stableReceipt(tx: Tx) {
  const schema = await tx.values(
    sql`SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY type,name`,
  );
  const history = await tx.values(
    sql`SELECT ${sql.raw(captureRowSql(["id", "hash", "created_at"]))} FROM main.__drizzle_migrations`,
  );
  return {
    schema: schema.map((row) => [row[0], row[1], row[2], row[3]]),
    history: history.map((row) => row[0]).sort(),
  };
}
// Compare freshly read fields directly. Serializing the entire trigger SQL at
// every handler boundary would copy hundreds of kilobytes per check.
async function observeStableReceipt(tx: Tx) {
  const expected = await stableReceipt(tx);
  return async () => {
    const { schema, history } = await stableReceipt(tx);
    return (
      schema.length === expected.schema.length &&
      history.length === expected.history.length &&
      schema.every((row, i) => row.every((field, j) => field === expected.schema[i][j])) &&
      history.every((row, i) => row === expected.history[i])
    );
  };
}
async function protectedReceipt(tx: Tx, matchesHistory: ActionHistoryReceiptObservation) {
  const sequence = await tx.values(
    sql`SELECT CAST(seq AS TEXT),typeof(seq) FROM main.sqlite_sequence WHERE name='action'`,
  );
  const expected = JSON.stringify(sequence.map((row) => [row[0], row[1]]));
  return async () => {
    const sequence = await tx.values(
      sql`SELECT CAST(seq AS TEXT),typeof(seq) FROM main.sqlite_sequence WHERE name='action'`,
    );
    return (
      (await matchesHistory()) &&
      JSON.stringify(sequence.map((row) => [row[0], row[1]])) === expected
    );
  };
}
async function baselineRows(tx: Tx): Promise<readonly ProjectionRow[]> {
  const rows: ProjectionRow[] = [];
  const populated = await populatedTables(tx, sharedRecoveryPlan.loadOrder, "main");
  for (const table of sharedRecoveryPlan.loadOrder) {
    if (!populated.has(table.name)) continue;
    for (const row of await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(table.columns))} FROM main.${sql.identifier(table.name)}`,
    ))
      rows.push(Object.freeze({ table: table.name, row: decodeCapturedRow(String(row[0])) }));
  }
  return Object.freeze(rows);
}
function projectionRows(projection: RowProjection): readonly ProjectionRow[] {
  return Object.freeze(
    sharedRecoveryPlan.loadOrder.flatMap(({ name }) =>
      projection.rows(name).map((row) => Object.freeze({ table: name, row })),
    ),
  );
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
    entered.contractVersion !== 1 ||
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

/**
 * Read and verify everything retained in an enrolled workspace once. Return undefined when the
 * workspace is not enrolled, because its recovery authority has separate checks.
 */
async function verifyRetainedState(
  tx: Tx,
  input: Omit<ActionWorkspaceIdentity, "workspaceId"> & { readonly workspaceId?: string },
): Promise<VerifiedState | undefined> {
  await requireRecoveryDestinationSchema(tx);
  requireCaptureTriggerPolicy(
    canonicalSchemaManifest,
    sharedRecoveryPlan.loadOrder.map((table) => table.name),
  );
  const enrolled = await requireActionWorkspaceCaptureAdmission(
    tx,
    { ...input, schemaVersion: migrations.at(-1)!.idx },
    "origin",
  );
  if (!enrolled) return undefined;
  const selection = await readActionWorkspaceMaterialization(tx, {
    workspaceId: enrolled.workspaceId,
    deviceId: enrolled.deviceId,
    epochId: enrolled.epochId,
  });
  // Decode every retained row. The selection does not have to cover all of them.
  await observeActionHistoryReceipt(tx);
  return {
    enrolled,
    protected: await readProtectedState(tx),
    selection,
    digest: undefined,
    projection: createRowProjection(sharedRecoveryPlan.loadOrder, await baselineRows(tx)),
  };
}

/**
 * Verify an enrolled workspace completely before its first captured write, without writing. The
 * next write on this connection can then reuse the result. Verification runs in a read
 * transaction, so other writes need not wait for it. Return whether the next write can reuse
 * verified state. It cannot when the adapter keeps no connection, the workspace is not enrolled,
 * or other writes kept changing the workspace.
 */
export async function prepareActionHistoryCapture(
  db: DB,
  input: ActionWorkspaceIdentity,
): Promise<boolean> {
  if (!isDatabaseHandle(db))
    throw new ActionHistoryCaptureError("Capture preparation requires a database handle");
  const value = fields(input, ["workspaceId", "deviceId", "epochId"]);
  const identity = Object.freeze({
    workspaceId: id(value.workspaceId),
    deviceId: id(value.deviceId),
    epochId: id(value.epochId),
  });
  let ready = false;
  await readForWriter(db, {
    needed: async (tx) => {
      ready = hasVerifiedState(tx);
      if (!ready) await verifyActionConnection((query) => tx.values(sql.raw(query)));
      return !ready;
    },
    // Verification only reads, and every reader it uses needs no more than a read transaction.
    read: (tx) => verifyRetainedState(tx as unknown as Tx, identity),
    keep: async (tx, state) => {
      if (!state || !matchesProtectedState(state.protected, await readProtectedState(tx))) return;
      await rememberVerifiedState(tx, state);
      ready = true;
    },
  });
  return ready;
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
  const ledger = createChangeLedger();
  let owner: Tx | undefined,
    used = false,
    closed = false,
    stable = async () => false,
    protectedRows = async () => false,
    epochReceipt = "",
    materializationReceipt = "",
    enrollmentReceipt = "",
    workspaceReceipt = "",
    activated = false,
    rootId = "";
  let retainedHistory: ActionHistoryReceiptObservation | undefined;
  // Set after everything retained was verified once, by an earlier write on this connection or at
  // the start of this one. Later checks then compare the protected state.
  let reused: VerifiedState | undefined;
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
  // Handler boundaries skip these reads only when SQLite's change counters account for every
  // write since the last one. Completion always reads again.
  const verifyProtected = async (tx: Tx, force = false) => {
    await verifyActionConnection((query) => tx.values(sql.raw(query)));
    await ledger.verify(
      tx,
      async () => {
        if (reused) await verifyReused(tx);
        else await readProtected(tx);
      },
      force,
    );
  };
  const verifyReused = async (tx: Tx, added?: ProtectedAdditions) => {
    const actual = await readProtectedState(tx);
    if (!matchesProtectedState(reused!.protected, actual, added))
      throw new ActionHistoryCaptureError("Capture changed protected history or schema");
    return actual;
  };
  const reusable = async (tx: Tx) => {
    if (source !== "origin") return undefined;
    const state = await takeVerifiedState(tx);
    if (
      state &&
      state.enrolled.workspaceId === workspaceId &&
      state.enrolled.deviceId === metadata.deviceId &&
      state.enrolled.epochId === metadata.epochId
    )
      return state;
    // Without a kept connection, every check in this write stays complete.
    if (!persistentWriter(tx)) return undefined;
    const { deviceId, epochId } = metadata;
    return verifyRetainedState(tx, { workspaceId, deviceId, epochId });
  };
  const readProtected = async (tx: Tx) => {
    if (!(await stable()) || !(await protectedRows()))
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
  const admit = async (tx: Tx) => {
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
  };
  const observeProtected = async (tx: Tx) => {
    stable = await observeStableReceipt(tx);
    retainedHistory = await observeActionHistoryReceipt(tx);
    protectedRows = await protectedReceipt(tx, retainedHistory);
    epochReceipt = await recoveryEpochReceipt(tx);
    if (activated) workspaceSelection = await verifiedRecoveryMaterialization(tx);
    materializationReceipt = JSON.stringify(await recoveryMaterializationReceipt(tx));
    baseline = await baselineRows(tx);
  };
  const verifyLive = async (tx: Tx) => {
    checkOwner(tx);
    await verifyProtected(tx);
    if ((await temporarySchema(tx)) !== "[]")
      throw new ActionHistoryCaptureError("Capture temporary schema changed");
    const active = stack.at(-1) ?? null;
    await scope(tx, active === null ? "between" : "handler", active);
    const marker = await tx.values(
      sql`SELECT root_id,action_id,CAST(execution_ord AS TEXT),CAST(next_execution_ord AS TEXT),CAST(next_ord AS TEXT),effect_set_id FROM main.${sql.identifier(contextName)} WHERE singleton=1`,
    );
    if (
      marker.length !== 1 ||
      marker[0][0] !== rootId ||
      marker[0][1] !== active ||
      marker[0][2] !== (active === null ? null : String(byId.get(active)!.executionOrd)) ||
      marker[0][3] !== String(entries.length) ||
      typeof marker[0][4] !== "string" ||
      marker[0][5] !== metadata.id
    )
      throw new ActionHistoryCaptureError("Capture handler marker differs from its execution");
    const count = await tx.values(
      sql`SELECT (SELECT next_ord FROM main.${sql.identifier(contextName)} WHERE singleton=1)=count(*) AND (count(*)=0 OR (min(ord)=0 AND max(ord)=count(*)-1)) FROM main.${sql.identifier(effectsName)}`,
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
        reused = await reusable(tx);
        if (reused) workspaceSelection = reused.selection;
        else await admit(tx);
        if ((await tx.values(sql`SELECT 1 FROM action_capture_scope LIMIT 1`)).length)
          throw new ActionHistoryCaptureError("Capture requires an empty durable scope");
        const clear = await tx.values(
          sql`SELECT count(*) FROM action_context WHERE singleton=1 AND root_id IS NULL AND action_id IS NULL AND effect_set_id IS NULL AND next_ord=0 AND next_execution_ord=0 AND mode='record'`,
        );
        if (Number(clear[0]?.[0]) !== 1)
          throw new ActionHistoryCaptureError("Capture requires a clear history context");
        await ledger.start(tx);
        if (reused) baseline = projectionRows(reused.projection);
        else await observeProtected(tx);
        ledger.count();
        await tx.run(
          sql`INSERT INTO action_capture_scope(singleton,root_id,action_id,effect_set_id,device_id,epoch_id,schema_ver,phase) VALUES(1,${rootId},NULL,${metadata.id},${metadata.deviceId},${metadata.epochId},${metadata.schemaVersion},'between')`,
        );
        if (
          (
            await tx.values(
              sql`SELECT 1 FROM main.${sql.identifier(contextName)} UNION ALL SELECT 1 FROM main.${sql.identifier(effectsName)} LIMIT 1`,
            )
          ).length
        )
          throw new ActionHistoryCaptureError("Capture requires empty persistent buffers");
        ledger.count();
        await tx.run(
          sql`INSERT INTO main.${sql.identifier(contextName)}(singleton,root_id,effect_set_id) VALUES(1,${entry.id},${metadata.id})`,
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
      ledger.count();
      await tx.run(
        sql`UPDATE main.${sql.identifier(contextName)} SET action_id=${entry.id},execution_ord=${entry.executionOrd},next_execution_ord=${entries.length} WHERE singleton=1`,
      );
      ledger.count();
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
      ledger.count();
      await tx.run(
        sql`UPDATE main.${sql.identifier(contextName)} SET action_id=${parentId},execution_ord=${parentId === null ? null : byId.get(parentId)!.executionOrd} WHERE singleton=1`,
      );
      ledger.count();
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
        sql`SELECT CAST(ord AS TEXT),action_id,CAST(execution_ord AS TEXT),tbl,op,row_key,before_image,after_image FROM main.${sql.identifier(effectsName)} ORDER BY ord`,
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
      const recordedBuffer = await bufferReceipt(tx);
      // Publication starts with the same read when this capture reuses verified state.
      await verifyProtected(tx, !reused);
      await scope(tx, "between", null);
      await tx.run(sql`UPDATE action_capture_scope SET phase='publication' WHERE singleton=1`);
      const publish = async (tx: Tx) => {
        await scope(tx, "publication", null);
        if (!reused && (await recoveryEpochReceipt(tx)) !== epochReceipt)
          throw new ActionHistoryCaptureError("Local publication changed recovery epoch authority");
        if ((await bufferReceipt(tx)) !== recordedBuffer)
          throw new ActionHistoryCaptureError("Publication changed persistent capture buffers");
        await publishLocal?.(tx, publication);
        if ((await bufferReceipt(tx)) !== recordedBuffer)
          throw new ActionHistoryCaptureError(
            "Local publication changed persistent capture buffers",
          );
        // Publication compares the protected state again as soon as this callback returns.
        if (reused) return scope(tx, "publication", null);
        if ((await workspaceCaptureAuthorityReceipt(tx)) !== workspaceReceipt)
          throw new ActionHistoryCaptureError("Local publication changed workspace authority");
        if (JSON.stringify(await recoveryMaterializationReceipt(tx)) !== materializationReceipt)
          throw new ActionHistoryCaptureError("Local publication changed current materialization");
        await scope(tx, "publication", null);
        if (!(await stable()))
          throw new ActionHistoryCaptureError(
            "Local publication changed capture schema or migrations",
          );
      };
      const retained: RetainedVerification | undefined = reused && {
        projection: reused.projection,
        verify: async (tx, added) => void (await verifyReused(tx, added)),
      };
      const { projection, added } =
        source === "origin"
          ? await publishOriginActionHistory(tx, publication, publish, retained ?? retainedHistory)
          : await publishLaterActionHistory(
              tx,
              Object.freeze({ ...publication, source }),
              publish,
              retainedHistory,
            );
      const digest = await appendWorkspaceMaterialization(
        tx,
        rootId,
        metadata.id,
        workspaceSelection,
        reused,
      );
      if (activated) {
        await appendRecoveryMaterialization(tx, rootId, metadata.id);
        materializationReceipt = JSON.stringify(await recoveryMaterializationReceipt(tx));
      }
      await scope(tx, "publication", null);
      if (!reused && (await recoveryEpochReceipt(tx)) !== epochReceipt)
        throw new ActionHistoryCaptureError("Publication changed recovery epoch authority");
      if ((await bufferReceipt(tx)) !== recordedBuffer)
        throw new ActionHistoryCaptureError("Publication changed persistent capture buffers");
      await tx.run(sql`DELETE FROM main.${sql.identifier(effectsName)}`);
      await tx.run(sql`DELETE FROM main.${sql.identifier(contextName)} WHERE singleton=1`);
      if (
        (
          await tx.values(
            sql`SELECT 1 FROM main.${sql.identifier(contextName)} UNION ALL SELECT 1 FROM main.${sql.identifier(effectsName)} LIMIT 1`,
          )
        ).length
      )
        throw new ActionHistoryCaptureError("Capture did not clear persistent buffers");
      await tx.run(sql`DELETE FROM action_capture_scope WHERE singleton=1`);
      if ((await tx.values(sql`SELECT 1 FROM action_capture_scope LIMIT 1`)).length)
        throw new ActionHistoryCaptureError("Capture did not clear its durable scope");
      if (reused) {
        const verified = await verifyReused(tx, {
          ...added,
          rows: { ...added.rows, action_workspace_run_context: 1, action_workspace_selection: 1 },
        });
        const { enrolled, selection } = reused;
        await rememberVerifiedState(tx, {
          enrolled,
          protected: verified,
          selection: Object.freeze({
            baseline: selection.baseline,
            effectSets: Object.freeze([
              ...selection.effectSets,
              Object.freeze({
                id: metadata.id,
                rootId,
                effectCount: effects.length,
                executionCount: set.executions.length,
              }),
            ]),
          }),
          digest,
          projection,
        });
        return;
      }
      const enrolled = await actionWorkspaceEnrollmentInTx(tx);
      if (!enrolled) return;
      const selection = await readActionWorkspaceMaterialization(tx, {
        workspaceId: enrolled.workspaceId,
        deviceId: enrolled.deviceId,
        epochId: enrolled.epochId,
      });
      await rememberVerifiedState(tx, {
        enrolled,
        protected: await readProtectedState(tx),
        selection,
        digest,
        projection,
      });
    },
  });
}
