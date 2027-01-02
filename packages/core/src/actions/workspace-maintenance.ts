/** Restartable populated enrollment and epoch maintenance over canonical production history. */
import { actionSchemaVersions } from "./schema-policy.js";
import { sql } from "drizzle-orm";
import { withReadTx, withTx, type DB, type Tx, type ReadTx } from "../database.js";
import { migrations } from "../generated/migrations.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { configureActionConnection, verifyActionConnection } from "./connection.js";
import { requireRecoveryDestinationSchema } from "./recovery-destination.js";
import { requireActionHistoryReadState } from "./history-reader.js";
import { readActionHistoryReceipt } from "./history-writer.js";
import { localTableNames, recoveryDestinationTableNames } from "./local-tables.js";
import { captureRowSql, decodeCapturedRow } from "./sql-codec.js";
import { fields, array, id } from "./recovery-action-data.js";
import { ROW_ENCODING_VERSION } from "./row-codec.js";
import {
  baselineAssetNames,
  parseAssetManifest,
  type AssetManifest,
  type ReadAsset,
} from "./asset-manifest.js";
import {
  validateSharedRecoveryProjection,
  verifySharedRecoveryProjection,
  replaceSharedRecoveryProjectionInTx,
} from "./shared-recovery.js";
import { requireCaptureTriggerPolicy } from "./trigger-policy.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";
import {
  type ActionWorkspaceIdentity,
  actionWorkspaceEnrollmentInTx,
  workspaceRecoveryArchiveReceipt,
  requireWorkspaceRecoveryArchive,
} from "./workspace-enrollment.js";
import { runRequestedRepairInTx } from "./repair.js";
import { createServiceContext } from "../services/context.js";
import { withWorkspaceMaintenance } from "./workspace-mode.js";
import { readActionWorkspaceMaterialization } from "./workspace-materialization.js";
import { resolveWorkspaceSelection } from "./workspace-selection.js";
import {
  parseActionHistoryCheckpointSelection,
  type ActionHistoryCheckpointSelection,
} from "./action-history-checkpoint.js";
import {
  ownWorkspaceIdentity,
  captureWorkspaceProjection,
  describeWorkspaceBaseline,
  parseWorkspaceBaseline,
  readWorkspaceBaseline,
  reserveWorkspaceAssets,
  verifyWorkspaceAssets,
  retainWorkspaceAssets,
  workspaceAssetReceipt,
  type ActionWorkspaceBaseline,
  workspaceDigest,
  workspaceProjectionRows,
} from "./workspace-baseline.js";

export interface ActionWorkspaceTransition {
  readonly id: string;
  readonly kind: "initialize" | "migrate" | "restore";
  readonly identity: ActionWorkspaceIdentity;
  readonly schemaId: string;
  readonly sourceEpochId: string | null;
  readonly batches: readonly string[];
  readonly selection?: ActionHistoryCheckpointSelection;
}
export interface ActionWorkspaceInitialization {
  readonly id: string;
  readonly identity: ActionWorkspaceIdentity;
  readonly repair?: "inventories";
}
const emptyAssets: AssetManifest = Object.freeze({ version: 1, entries: Object.freeze([]) });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
function own(input: unknown): ActionWorkspaceTransition {
  const value = fields(input, [
    "id",
    "kind",
    "identity",
    "schemaId",
    "sourceEpochId",
    "batches",
    ...(Object.hasOwn(input as object, "selection") ? ["selection"] : []),
  ]);
  const batches = array(value.batches).map(id);
  if (
    !["initialize", "migrate", "restore"].includes(String(value.kind)) ||
    (value.kind === "restore") !== Object.hasOwn(value, "selection") ||
    (value.kind === "restore" && batches.length !== 0) ||
    value.schemaId !== migrations.at(-1)!.id ||
    new Set(batches).size !== batches.length
  )
    throw Error("Unsupported workspace transition request");
  return Object.freeze({
    id: id(value.id),
    kind: value.kind as ActionWorkspaceTransition["kind"],
    identity: ownWorkspaceIdentity(value.identity),
    schemaId: value.schemaId as string,
    sourceEpochId: value.sourceEpochId === null ? null : id(value.sourceEpochId),
    batches: Object.freeze(batches),
    ...(value.kind === "restore"
      ? { selection: parseActionHistoryCheckpointSelection(value.selection) }
      : {}),
  });
}
async function rawRows(tx: Tx | ReadTx, table: string, where: ReturnType<typeof sql> = sql``) {
  const definition = canonicalSchemaManifest.find(
    (entry) => entry.type === "table" && entry.name === table,
  )!;
  return (
    await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(definition.columns!.map((column) => String(column[1]))))} FROM ${sql.identifier(table)} ${where}`,
    )
  )
    .map((row) => String(row[0]))
    .sort();
}
/** Opaque local comparisons preserve unsupported TEXT bytes and non-finite local observations. */
async function localReceipt(tx: Tx | ReadTx) {
  const receipt: Record<string, string[]> = {},
    bits = new DataView(new ArrayBuffer(8));
  for (const table of localTableNames) {
    const columns = canonicalSchemaManifest
      .find((entry) => entry.type === "table" && entry.name === table)!
      .columns!.map((column) => quote(String(column[1])));
    const rows = await tx.values(
      sql.raw(
        `SELECT json_array(${columns.flatMap((column) => [`typeof(${column})`, `hex(${column})`]).join(",")}),${columns.map((column) => `CASE WHEN typeof(${column})='real' THEN ${column} ELSE NULL END`).join(",")} FROM ${quote(table)}`,
      ),
    );
    receipt[table] = rows
      .map((row) =>
        JSON.stringify(
          Array.from({ length: columns.length + 1 }, (_, index) => {
            const value = row[index];
            if (index === 0 || value === null) return value;
            if (typeof value !== "number") throw Error("Unreadable local workspace observation");
            bits.setFloat64(0, value);
            return bits.getBigUint64(0).toString(16).padStart(16, "0");
          }),
        ),
      )
      .sort();
  }
  return JSON.stringify(receipt);
}
export async function workspaceLedgerReceipt(tx: Tx | ReadTx) {
  const history = await readActionHistoryReceipt(tx);
  delete history.action_context;
  const sequence = await tx.values(
    sql`SELECT name,typeof(seq),CAST(seq AS TEXT) FROM sqlite_sequence WHERE name='action' ORDER BY name`,
  );
  return JSON.stringify({ history, sequence: sequence.map((row) => [row[0], row[1], row[2]]) });
}
async function sourceReceipt(tx: Tx | ReadTx) {
  // Pending transitions must enforce the same source policy when they resume.
  const epochs = await tx.values(sql`
    SELECT descriptor,schema_ver,'enrolled' FROM action_workspace_enrollment
    UNION ALL SELECT descriptor,schema_ver,'recovered' FROM recovery_epoch_activation`);
  for (const row of epochs) {
    const value = JSON.parse(String(row[0]));
    const schemaId = row[2] === "enrolled" ? value.schemaId : value.destinationIdentity?.schemaId;
    const schema = migrations.find((migration) => migration.id === schemaId);
    if (!schema || !actionSchemaVersions.includes(schema.idx) || row[1] !== schema.idx)
      throw Error("Unsupported workspace source epoch schema");
  }
  const other: Record<string, readonly string[]> = {};
  for (const table of recoveryDestinationTableNames.filter(
    (name) => !["action_workspace_transition", "action_workspace_boundary"].includes(name),
  ))
    other[table] = await rawRows(tx, table);
  return JSON.stringify({
    ledger: await workspaceLedgerReceipt(tx),
    authority: other,
    transitionsSha256: await workspaceDigest(
      await rawRows(tx, "action_workspace_transition", sql`WHERE state='completed'`),
    ),
  });
}
async function immutableMetadataReceipt(tx: Tx | ReadTx, request: ActionWorkspaceTransition) {
  return workspaceDigest({
    transitions: await rawRows(tx, "action_workspace_transition", sql`WHERE id<>${request.id}`),
    baselines: await rawRows(
      tx,
      "action_workspace_baseline",
      sql`WHERE epoch_id<>${request.identity.epochId}`,
    ),
  });
}
async function clear(tx: Tx | ReadTx) {
  await requireActionHistoryReadState(tx);
  if (
    (
      await tx.values(
        sql`SELECT 1 FROM action_workspace_boundary UNION ALL SELECT 1 FROM action_capture_scope LIMIT 1`,
      )
    ).length
  )
    throw Error("Workspace maintenance requires clear ownership markers");
}
async function requireSource(
  tx: Tx | ReadTx,
  source: { receipt: string; provisional: ActionWorkspaceBaseline },
) {
  if ((await sourceReceipt(tx)) !== source.receipt)
    throw Error("Workspace source history or authority changed during maintenance");
  await workspaceAssetReceipt(tx, source.provisional);
}
async function transition(tx: Tx | ReadTx, request: ActionWorkspaceTransition) {
  const rows = await tx.values(
    sql`SELECT ${sql.raw(captureRowSql(["id", "request", "source", "state", "next_batch", "candidate"]))} FROM action_workspace_transition WHERE id=${request.id}`,
  );
  if (rows.length !== 1) throw Error("Workspace transition is missing");
  const row = decodeCapturedRow(String(rows[0][0]));
  if (
    row.request[0] !== "text" ||
    row.request[1] !== JSON.stringify(request) ||
    row.id[0] !== "text" ||
    row.id[1] !== request.id ||
    row.source[0] !== "text" ||
    row.state[0] !== "text" ||
    !["pending", "prepared", "completed"].includes(row.state[1]) ||
    row.next_batch[0] !== "integer"
  )
    throw Error("Workspace transition identity or storage mismatch");
  const next = Number(row.next_batch[1]);
  if (
    !Number.isSafeInteger(next) ||
    String(next) !== row.next_batch[1] ||
    next < 0 ||
    next > request.batches.length
  )
    throw Error("Workspace transition progress is invalid");
  const sourceValue = fields(JSON.parse(row.source[1]), ["receipt", "provisional", "archive"]);
  if (typeof sourceValue.receipt !== "string" || typeof sourceValue.archive !== "string")
    throw Error("Workspace transition source is invalid");
  const source = {
    receipt: sourceValue.receipt,
    provisional: await parseWorkspaceBaseline(sourceValue.provisional),
    archive: sourceValue.archive,
  };
  const candidate =
    row.candidate[0] === "null"
      ? null
      : row.candidate[0] === "text"
        ? await parseWorkspaceBaseline(JSON.parse(row.candidate[1]))
        : null;
  if (
    (row.state[1] !== "pending" && (!candidate || next !== request.batches.length)) ||
    (candidate && !same(candidate.identity, request.identity))
  )
    throw Error("Workspace transition candidate or progress mismatch");
  return { state: row.state[1], next, source, candidate };
}
async function boundary(
  tx: Tx,
  request: ActionWorkspaceTransition,
  mode: "migrate" | "prepare" | "activate",
  batch: number | null = null,
) {
  await tx.run(
    sql`INSERT INTO action_workspace_boundary(singleton,transition_id,mode,batch) VALUES(1,${request.id},${mode},${batch})`,
  );
}
async function finish(tx: Tx) {
  await tx.run(sql`DELETE FROM action_workspace_boundary`);
  await clear(tx);
  await verifyActionConnection((query) => tx.values(sql.raw(query)));
}
async function completed(
  tx: Tx | ReadTx,
  request: ActionWorkspaceTransition,
  current: Awaited<ReturnType<typeof transition>>,
) {
  const stored = await readWorkspaceBaseline(tx, request.identity.epochId);
  if (
    current.state !== "completed" ||
    !current.candidate ||
    (request.kind === "restore"
      ? !stored || !same(stored.projection, request.selection!.baseline.projection)
      : !same(stored, current.candidate))
  )
    throw Error("Workspace transition completion is inconsistent");
  return Object.freeze({
    changed: false,
    request,
    phase: "active" as const,
    baseline: current.candidate,
  });
}
async function stage(
  db: DB,
  request: ActionWorkspaceTransition,
  catalog: AssetManifest | ((tx: Tx, names: readonly string[]) => Promise<AssetManifest>),
) {
  return withTx(db, async (tx) => {
    await configureActionConnection((query) => tx.values(sql.raw(query)));
    await tx.run(sql`UPDATE local_asset_manifest SET state=state WHERE 0`);
    await clear(tx);
    if (
      (await tx.values(sql`SELECT 1 FROM action_workspace_transition WHERE id=${request.id}`))
        .length
    ) {
      const current = await transition(tx, request);
      if (current.state === "completed") return completed(tx, request, current);
      await requireSource(tx, current.source);
      return Object.freeze({
        changed: false,
        request,
        phase: current.state,
        baseline: current.candidate,
      });
    }
    if (
      (await tx.values(sql`SELECT 1 FROM action_workspace_transition WHERE state<>'completed'`))
        .length
    )
      throw Error("Another workspace transition is active");
    const archive = await workspaceRecoveryArchiveReceipt(tx);
    if (archive.present && request.kind === "initialize")
      throw Error("Workspace transition refuses recovery destination authority");
    const enrolled = await tx.values(
      sql`SELECT descriptor,typeof(schema_ver),CAST(schema_ver AS TEXT) FROM action_workspace_enrollment`,
    );
    if (enrolled.length) {
      const previous = JSON.parse(String(enrolled[0][0]));
      const schema = migrations.find((migration) => migration.id === previous.schemaId);
      if (
        enrolled.length !== 1 ||
        !schema ||
        !actionSchemaVersions.includes(schema.idx) ||
        enrolled[0][1] !== "integer" ||
        enrolled[0][2] !== String(schema.idx) ||
        previous.version !== 1 ||
        previous.rowEncodingVersion !== ROW_ENCODING_VERSION
      )
        throw Error("Unsupported workspace source enrollment schema or encoding");
      if (
        previous.workspaceId !== request.identity.workspaceId ||
        previous.deviceId !== request.identity.deviceId ||
        previous.epochId !== request.sourceEpochId ||
        (request.kind === "restore"
          ? previous.epochId !== request.identity.epochId
          : previous.epochId === request.identity.epochId)
      )
        throw Error("Workspace transition source enrollment mismatch");
      if (previous.schemaId === migrations.at(-1)!.id)
        await readActionWorkspaceMaterialization(tx, {
          workspaceId: previous.workspaceId,
          deviceId: previous.deviceId,
          epochId: previous.epochId,
        });
      if (archive.present)
        await requireWorkspaceRecoveryArchive(tx, (await actionWorkspaceEnrollmentInTx(tx))!);
    } else if (archive.present) {
      if (request.kind !== "migrate")
        throw Error("Workspace restoration requires normal epoch authority");
      const rows = await tx.values(
        sql`SELECT descriptor,typeof(schema_ver),CAST(schema_ver AS TEXT) FROM recovery_epoch_activation`,
      );
      if (rows.length !== 1 || typeof rows[0][0] !== "string")
        throw Error("Recovered epoch must be activated before adoption");
      const previous = JSON.parse(rows[0][0]),
        source = previous.destinationIdentity,
        schema = migrations.find((migration) => migration.id === source?.schemaId);
      if (
        !schema ||
        !actionSchemaVersions.includes(schema.idx) ||
        rows[0][1] !== "integer" ||
        rows[0][2] !== String(schema.idx) ||
        previous.version !== 1 ||
        previous.selection?.baseline?.projection?.rowEncodingVersion !== ROW_ENCODING_VERSION ||
        source.workspaceId !== request.identity.workspaceId ||
        source.deviceId !== request.identity.deviceId ||
        source.epochId !== request.sourceEpochId ||
        source.epochId === request.identity.epochId
      )
        throw Error("Recovered epoch source identity or schema mismatch");
      const book = await tx.values(
        sql`SELECT descriptor FROM recovery_materialization_installation UNION ALL SELECT descriptor FROM recovery_write_block`,
      );
      if (book.length !== 2 || book.some((row) => row[0] !== rows[0][0]))
        throw Error("Recovered epoch adoption requires complete activation bookkeeping");
      if (source.schemaId === migrations.at(-1)!.id)
        await readActionWorkspaceMaterialization(tx, {
          workspaceId: source.workspaceId,
          deviceId: source.deviceId,
          epochId: source.epochId,
        });
    } else if (
      request.kind !== "initialize" ||
      request.sourceEpochId !== null ||
      (await tx.values(sql`SELECT 1 FROM action LIMIT 1`)).length
    )
      throw Error("Initial baseline requires an unenrolled workspace without prior action history");
    if (
      (
        await tx.values(
          sql`SELECT 1 FROM action_workspace_baseline WHERE epoch_id=${request.identity.epochId}`,
        )
      ).length &&
      request.kind !== "restore"
    )
      throw Error("Workspace epoch identity has already been used");
    if (request.kind === "restore")
      await resolveWorkspaceSelection(tx, request.identity, request.selection);
    const receipt = await sourceReceipt(tx);
    const projection = await captureWorkspaceProjection(tx);
    const assets =
      typeof catalog === "function"
        ? parseAssetManifest(
            await catalog(tx, baselineAssetNames(workspaceProjectionRows(projection))),
          )
        : catalog;
    if (typeof catalog === "function") {
      await clear(tx);
      await verifyActionConnection((query) => tx.values(sql.raw(query)));
    }
    const provisional = await describeWorkspaceBaseline(request.identity, projection, assets);
    if (typeof catalog === "function" && !same(await captureWorkspaceProjection(tx), projection))
      throw Error("Workspace asset discovery changed shared rows");
    if ((await sourceReceipt(tx)) !== receipt)
      throw Error("Workspace asset discovery changed source authority");
    await reserveWorkspaceAssets(tx, provisional);
    if ((await sourceReceipt(tx)) !== receipt)
      throw Error("Workspace staging changed source authority");
    await tx.run(
      sql`INSERT INTO action_workspace_transition(id,request,source,state,next_batch) VALUES(${request.id},${JSON.stringify(request)},${JSON.stringify({ receipt, provisional, archive: archive.receipt })},'pending',0)`,
    );
    const current = await transition(tx, request);
    await requireSource(tx, current.source);
    return Object.freeze({ changed: true, request, phase: current.state, baseline: null });
  });
}
export function stageActionWorkspaceInitialization(
  db: DB,
  input: ActionWorkspaceInitialization,
  catalog: AssetManifest = emptyAssets,
) {
  return stage(db, initializationRequest(input), parseAssetManifest(catalog));
}

/** Trusted hosts discover required bytes under the same writer lock as baseline reservation. */
export function stageActionWorkspaceInitializationWithAssets(
  db: DB,
  input: ActionWorkspaceInitialization,
  discover: (tx: Tx, names: readonly string[]) => Promise<AssetManifest>,
) {
  if (typeof discover !== "function")
    throw Error("Workspace initialization requires asset discovery");
  return stage(db, initializationRequest(input), discover);
}

function initializationRequest(input: ActionWorkspaceInitialization) {
  const value = fields(input, [
    "id",
    "identity",
    ...(Object.hasOwn(input, "repair") ? ["repair"] : []),
  ]);
  if (value.repair !== undefined && value.repair !== "inventories")
    throw Error("Unsupported initial workspace repair");
  const request = own({
    id: value.id,
    kind: "initialize",
    identity: ownWorkspaceIdentity(value.identity),
    schemaId: migrations.at(-1)!.id,
    sourceEpochId: null,
    batches: value.repair === "inventories" ? ["initial-inventory-repair:v1"] : [],
  });
  return request;
}
export function beginActionWorkspaceEpochTransition(
  db: DB,
  input: {
    readonly id: string;
    readonly source: ActionWorkspaceIdentity;
    readonly epochId: string;
    readonly batches: readonly string[];
  },
  catalog: AssetManifest = emptyAssets,
) {
  return stage(db, epochRequest(input), parseAssetManifest(catalog));
}
export function beginActionWorkspaceEpochTransitionWithAssets(
  db: DB,
  input: Parameters<typeof beginActionWorkspaceEpochTransition>[1],
  discover: (tx: Tx, names: readonly string[]) => Promise<AssetManifest>,
) {
  if (typeof discover !== "function")
    throw Error("Workspace epoch transition requires asset discovery");
  return stage(db, epochRequest(input), discover);
}
function epochRequest(input: Parameters<typeof beginActionWorkspaceEpochTransition>[1]) {
  const value = fields(input, ["id", "source", "epochId", "batches"]),
    source = ownWorkspaceIdentity(value.source);
  const request = own({
    id: value.id,
    kind: "migrate",
    identity: { ...source, epochId: id(value.epochId) },
    schemaId: migrations.at(-1)!.id,
    sourceEpochId: source.epochId,
    batches: value.batches,
  });
  return request;
}

export function stageActionWorkspaceRestoration(
  db: DB,
  input: {
    readonly id: string;
    readonly identity: ActionWorkspaceIdentity;
    readonly selection: ActionHistoryCheckpointSelection;
  },
  catalog: AssetManifest = emptyAssets,
) {
  const value = fields(input, ["id", "identity", "selection"]),
    identity = ownWorkspaceIdentity(value.identity);
  return stage(
    db,
    own({
      id: value.id,
      kind: "restore",
      identity,
      schemaId: migrations.at(-1)!.id,
      sourceEpochId: identity.epochId,
      batches: [],
      selection: value.selection,
    }),
    parseAssetManifest(catalog),
  );
}

async function verifyPreparationSource(
  tx: Tx | ReadTx,
  request: ActionWorkspaceTransition,
  current: Awaited<ReturnType<typeof transition>>,
  candidate: ActionWorkspaceBaseline,
) {
  await verifySharedRecoveryProjection(
    tx,
    request.kind === "restore" ? current.source.provisional.projection : candidate.projection,
  );
  if (
    request.kind === "restore" &&
    !same(
      (await resolveWorkspaceSelection(tx, request.identity, request.selection)).projection,
      candidate.projection,
    )
  )
    throw Error("Workspace restoration selection changed during validation");
}
export function runActionWorkspaceMigrationBatch(
  db: DB,
  input: ActionWorkspaceTransition,
  batch: number,
  operation: (tx: Tx) => Promise<void>,
) {
  const request = own(input);
  if (request.kind !== "migrate")
    throw Error("Workspace migration callbacks require an epoch transition");
  return runWorkspaceBatch(db, request, batch, operation);
}
function runWorkspaceBatch(
  db: DB,
  input: ActionWorkspaceTransition,
  batch: number,
  operation: (tx: Tx) => Promise<void>,
) {
  const request = own(input);
  if (
    !Number.isSafeInteger(batch) ||
    batch < 0 ||
    batch >= request.batches.length ||
    typeof operation !== "function"
  )
    throw Error("Invalid workspace migration batch");
  return withTx(db, async (tx) => {
    await configureActionConnection((query) => tx.values(sql.raw(query)));
    await tx.run(sql`UPDATE local_asset_manifest SET state=state WHERE 0`);
    await clear(tx);
    const current = await transition(tx, request);
    if (current.state === "completed") {
      await completed(tx, request, current);
      return Object.freeze({ changed: false });
    }
    await requireSource(tx, current.source);
    if (batch < current.next) return Object.freeze({ changed: false });
    if (batch !== current.next || current.state !== "pending")
      throw Error("Workspace migration batches must run in order before preparation");
    const local = await localReceipt(tx);
    await boundary(tx, request, "migrate", batch);
    await tx.run(sql`UPDATE action_context SET mode='migrate' WHERE singleton=1`);
    const progress = await rawRows(tx, "action_workspace_transition", sql`WHERE id=${request.id}`);
    const owner = await rawRows(tx, "action_workspace_boundary");
    await withWorkspaceMaintenance(tx, () => operation(tx));
    if (
      !same(
        await rawRows(tx, "action_workspace_transition", sql`WHERE id=${request.id}`),
        progress,
      ) ||
      !same(await rawRows(tx, "action_workspace_boundary"), owner)
    )
      throw Error("Workspace migration callback changed its progress or ownership");
    if ((await localReceipt(tx)) !== local)
      throw Error("Workspace migration changed device-local data or image protection");
    await tx.run(sql`UPDATE action_context SET mode='record' WHERE singleton=1`);
    await requireSource(tx, current.source);
    await requireRecoveryDestinationSchema(tx);
    if ((await tx.values(sql`PRAGMA foreign_key_check`)).length)
      throw Error("Workspace migration foreign-key check failed");
    await tx.run(
      sql`UPDATE action_workspace_transition SET next_batch=${batch + 1} WHERE id=${request.id}`,
    );
    if ((await transition(tx, request)).next !== batch + 1)
      throw Error("Workspace migration progress changed during publication");
    await finish(tx);
    return Object.freeze({ changed: true });
  });
}
export function repairActionWorkspaceInitialization(db: DB, input: ActionWorkspaceTransition) {
  const request = own(input);
  if (request.kind !== "initialize" || !same(request.batches, ["initial-inventory-repair:v1"]))
    throw Error("Initial inventory repair was not requested");
  return runWorkspaceBatch(db, request, 0, async (tx) => {
    await runRequestedRepairInTx(tx, createServiceContext(), { target: "inventories" });
  });
}
export async function prepareActionWorkspaceBaseline(
  db: DB,
  input: ActionWorkspaceTransition,
  createValidationDatabase: () => Promise<DB>,
  catalog: AssetManifest = emptyAssets,
  readAsset?: ReadAsset,
) {
  const request = own(input),
    assets = parseAssetManifest(catalog);
  if (
    typeof createValidationDatabase !== "function" ||
    (readAsset !== undefined && typeof readAsset !== "function")
  )
    throw Error("Workspace preparation requires trusted validation hooks");
  const observed = await withReadTx(db, async (tx) => {
    await clear(tx);
    const current = await transition(tx, request);
    if (current.state === "completed")
      return { done: await completed(tx, request, current), candidate: current.candidate! };
    await requireSource(tx, current.source);
    if (current.next !== request.batches.length)
      throw Error("Workspace migration batches are incomplete");
    const candidate = await describeWorkspaceBaseline(
      request.identity,
      request.kind === "restore"
        ? (await resolveWorkspaceSelection(tx, request.identity, request.selection)).projection
        : await captureWorkspaceProjection(tx),
      assets,
    );
    if (current.candidate && !same(current.candidate, candidate))
      throw Error("Workspace baseline candidate changed");
    return { done: null, candidate };
  });
  if (observed.done) return observed.done;
  const candidate = observed.candidate;
  await withTx(db, async (tx) => {
    await configureActionConnection((query) => tx.values(sql.raw(query)));
    await clear(tx);
    const current = await transition(tx, request);
    await requireSource(tx, current.source);
    await verifyPreparationSource(tx, request, current, candidate);
    await reserveWorkspaceAssets(tx, candidate);
    await requireSource(tx, current.source);
  });
  await verifyWorkspaceAssetsOutside();
  async function verifyWorkspaceAssetsOutside() {
    // Protection commits before physical reads and isolated SQL validation begin.
    await withReadTx(db, (tx) => verifyWorkspaceAssets(tx, candidate, readAsset));
    await validateSharedRecoveryProjection(async () => {
      const validation = await createValidationDatabase();
      if (validation === db) throw Error("Workspace validation requires a separate database");
      return validation;
    }, candidate.projection);
  }
  return withTx(db, async (tx) => {
    await configureActionConnection((query) => tx.values(sql.raw(query)));
    await tx.run(sql`UPDATE local_asset_manifest SET state=state WHERE 0`);
    await clear(tx);
    const current = await transition(tx, request);
    if (current.state === "completed") return completed(tx, request, current);
    await requireSource(tx, current.source);
    if (
      current.next !== request.batches.length ||
      (current.candidate && !same(current.candidate, candidate))
    )
      throw Error("Workspace preparation progress changed");
    await verifyPreparationSource(tx, request, current, candidate);
    const immutableMetadata = await immutableMetadataReceipt(tx, request);
    await retainWorkspaceAssets(tx, candidate, readAsset);
    const localAfterRetention = await localReceipt(tx),
      ownerAfterRetention = (await workspaceAssetReceipt(tx, candidate)).receipt;
    await requireSource(tx, current.source);
    await verifyPreparationSource(tx, request, current, candidate);
    await boundary(tx, request, "prepare");
    await tx.run(
      sql`UPDATE action_workspace_transition SET candidate=${JSON.stringify(candidate)},state='prepared' WHERE id=${request.id}`,
    );
    const published = await transition(tx, request);
    if (published.state !== "prepared" || !same(published.candidate, candidate))
      throw Error("Workspace candidate changed during publication");
    await requireSource(tx, current.source);
    await verifyWorkspaceAssets(tx, candidate, readAsset, true);
    await verifyPreparationSource(tx, request, current, candidate);
    await finish(tx);
    const final = await transition(tx, request);
    if (
      final.state !== "prepared" ||
      !same(final.candidate, candidate) ||
      (await immutableMetadataReceipt(tx, request)) !== immutableMetadata
    )
      throw Error("Workspace candidate changed during completion");
    if (
      (await localReceipt(tx)) !== localAfterRetention ||
      (await workspaceAssetReceipt(tx, candidate)).receipt !== ownerAfterRetention
    )
      throw Error("Workspace candidate publication changed local rows or image protection");
    return Object.freeze({
      changed: current.state !== "prepared",
      request,
      phase: "prepared" as const,
      baseline: candidate,
    });
  });
}
export function activateActionWorkspaceBaseline(
  db: DB,
  input: ActionWorkspaceTransition,
  readAsset?: ReadAsset,
) {
  const request = own(input);
  if (request.kind === "restore")
    return withTx(db, (tx) => installActionWorkspaceRestorationInTx(tx, request, readAsset));
  return withTx(db, async (tx) => {
    await configureActionConnection((query) => tx.values(sql.raw(query)));
    await tx.run(sql`UPDATE local_asset_manifest SET state=state WHERE 0`);
    await clear(tx);
    const current = await transition(tx, request);
    if (current.state === "completed") return completed(tx, request, current);
    if (current.state !== "prepared" || !current.candidate)
      throw Error("Workspace baseline is not prepared");
    const candidate = current.candidate,
      local = await localReceipt(tx),
      ledger = await workspaceLedgerReceipt(tx),
      immutableMetadata = await immutableMetadataReceipt(tx, request);
    await requireSource(tx, current.source);
    await verifyWorkspaceAssets(tx, candidate, readAsset, true);
    await requireSource(tx, current.source);
    await verifySharedRecoveryProjection(tx, candidate.projection);
    requireCaptureTriggerPolicy(
      canonicalSchemaManifest,
      sharedRecoveryPlan.loadOrder.map((table) => table.name),
    );
    await boundary(tx, request, "activate");
    await tx.run(
      sql`INSERT INTO action_workspace_baseline(epoch_id,descriptor) VALUES(${request.identity.epochId},${JSON.stringify(candidate)})`,
    );
    const descriptor = {
      version: 1,
      ...request.identity,
      schemaId: request.schemaId,
      rowEncodingVersion: ROW_ENCODING_VERSION,
      baselineSha256: candidate.sha256,
    };
    if ((await tx.values(sql`SELECT 1 FROM action_workspace_enrollment`)).length)
      await tx.run(
        sql`UPDATE action_workspace_enrollment SET descriptor=${JSON.stringify(descriptor)},schema_ver=${migrations.at(-1)!.idx} WHERE singleton=1`,
      );
    else
      await tx.run(
        sql`INSERT INTO action_workspace_enrollment(singleton,descriptor,schema_ver) VALUES(1,${JSON.stringify(descriptor)},${migrations.at(-1)!.idx})`,
      );
    await tx.run(sql`DELETE FROM action_workspace_selection`);
    if (
      !same(await readWorkspaceBaseline(tx, request.identity.epochId), candidate) ||
      !same(await actionWorkspaceEnrollmentInTx(tx), descriptor) ||
      (await tx.values(sql`SELECT 1 FROM action_workspace_selection`)).length ||
      (await workspaceLedgerReceipt(tx)) !== ledger ||
      (await localReceipt(tx)) !== local
    )
      throw Error("Workspace activation changed protected rows or authority");
    await verifySharedRecoveryProjection(tx, candidate.projection);
    await verifyWorkspaceAssets(tx, candidate, readAsset, true);
    await tx.run(
      sql`UPDATE action_workspace_transition SET state='completed' WHERE id=${request.id}`,
    );
    const result = await completed(tx, request, await transition(tx, request));
    await finish(tx);
    if ((await immutableMetadataReceipt(tx, request)) !== immutableMetadata)
      throw Error("Workspace activation changed earlier baseline or transition archives");
    if (
      (await workspaceLedgerReceipt(tx)) !== ledger ||
      (await localReceipt(tx)) !== local ||
      !same(await actionWorkspaceEnrollmentInTx(tx), descriptor)
    )
      throw Error("Workspace activation changed during completion");
    await verifySharedRecoveryProjection(tx, candidate.projection);
    return Object.freeze({ ...result, changed: true });
  });
}
export function inspectActionWorkspaceTransition(db: DB, input: ActionWorkspaceTransition) {
  const request = own(input);
  return withReadTx(db, async (tx) => {
    await clear(tx);
    const current = await transition(tx, request);
    if (current.state === "completed") return completed(tx, request, current);
    await requireSource(tx, current.source);
    if (current.candidate) {
      await verifyPreparationSource(tx, request, current, current.candidate);
      await workspaceAssetReceipt(tx, current.candidate);
    }
    return Object.freeze({
      changed: false,
      request,
      phase:
        current.next < request.batches.length
          ? "repair-pending"
          : current.state === "prepared"
            ? "activation-pending"
            : "validation-pending",
      completedBatches: current.next,
      totalBatches: request.batches.length,
      baseline: current.candidate,
    });
  });
}

const installations = new WeakSet<Tx>();
/** Atomic shared replacement in a caller-owned transaction. Failures also roll back this savepoint. */
export async function installActionWorkspaceRestorationInTx(
  tx: Tx,
  input: ActionWorkspaceTransition,
  readAsset?: ReadAsset,
) {
  const request = own(input);
  if (request.kind !== "restore" || !request.selection)
    throw Error("Workspace installation requires a prepared restoration request");
  if (installations.has(tx))
    throw Error("Workspace restoration calls must be awaited sequentially");
  installations.add(tx);
  try {
    await tx.run(sql`SAVEPOINT action_workspace_restore_install`);
    try {
      const result = await install();
      await tx.run(sql`RELEASE action_workspace_restore_install`);
      return result;
    } catch (error) {
      await tx.run(sql`ROLLBACK TO action_workspace_restore_install`);
      await tx.run(sql`RELEASE action_workspace_restore_install`);
      throw error;
    }
  } finally {
    installations.delete(tx);
  }
  async function install() {
    await configureActionConnection((query) => tx.values(sql.raw(query)));
    await tx.run(sql`UPDATE local_asset_manifest SET state=state WHERE 0`);
    await clear(tx);
    const current = await transition(tx, request);
    if (current.state === "completed") return completed(tx, request, current);
    if (current.state !== "prepared" || !current.candidate)
      throw Error("Workspace restoration is not prepared");
    const candidate = current.candidate,
      local = await localReceipt(tx),
      ledger = await workspaceLedgerReceipt(tx),
      baselines = await rawRows(tx, "action_workspace_baseline"),
      enrolled = await actionWorkspaceEnrollmentInTx(tx),
      immutableMetadata = await immutableMetadataReceipt(tx, request);
    await requireSource(tx, current.source);
    await verifyWorkspaceAssets(tx, candidate, readAsset, true);
    await requireSource(tx, current.source);
    await verifyPreparationSource(tx, request, current, candidate);
    await tx.run(
      sql`INSERT INTO action_workspace_boundary(singleton,transition_id,mode,batch) VALUES(1,${request.id},'restore',NULL)`,
    );
    await tx.run(sql`UPDATE action_context SET mode='restore' WHERE singleton=1`);
    await replaceSharedRecoveryProjectionInTx(tx, candidate.projection);
    await tx.run(sql`DELETE FROM action_workspace_selection`);
    for (const [position, set] of request.selection!.effectSets.entries())
      await tx.run(
        sql`INSERT INTO action_workspace_selection(position,root_id,effect_set_id) VALUES(${position},${set.rootId},${set.id})`,
      );
    await tx.run(sql`UPDATE action_context SET mode='record' WHERE singleton=1`);
    await requireRecoveryDestinationSchema(tx);
    await verifySharedRecoveryProjection(tx, candidate.projection);
    if (
      (await localReceipt(tx)) !== local ||
      (await workspaceLedgerReceipt(tx)) !== ledger ||
      !same(await rawRows(tx, "action_workspace_baseline"), baselines) ||
      !same(await actionWorkspaceEnrollmentInTx(tx), enrolled)
    )
      throw Error(
        "Workspace restoration changed protected local rows, history or baseline authority",
      );
    await verifyWorkspaceAssets(tx, candidate, readAsset, true);
    await tx.run(
      sql`UPDATE action_workspace_transition SET state='completed' WHERE id=${request.id}`,
    );
    await finish(tx);
    if (
      !same(await readActionWorkspaceMaterialization(tx, request.identity), request.selection) ||
      (await localReceipt(tx)) !== local ||
      (await workspaceLedgerReceipt(tx)) !== ledger ||
      !same(await rawRows(tx, "action_workspace_baseline"), baselines) ||
      !same(await actionWorkspaceEnrollmentInTx(tx), enrolled)
    )
      throw Error("Workspace restoration changed during completion");
    const result = await completed(tx, request, await transition(tx, request));
    if (
      !same(result.baseline, candidate) ||
      (await immutableMetadataReceipt(tx, request)) !== immutableMetadata
    )
      throw Error("Workspace restoration changed its candidate or earlier archives");
    return Object.freeze({ ...result, changed: true });
  }
}
