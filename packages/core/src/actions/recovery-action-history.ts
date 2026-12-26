/** Restore verified sealed ledger records into an independently staged destination. */
import { sql } from "drizzle-orm";
import {
  initializeRecoveryMaterialization,
  recoveryMaterializationReceipt,
  verifiedRecoveryMaterialization,
} from "./recovery-materialization.js";
import { withReadTx, withTx, type DB, type Tx, type ReadTx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { migrations } from "../generated/migrations.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { fields } from "./recovery-action-data.js";
import {
  parseRecoveryBundleIndex,
  parseRecoveryBundleCheckpoint,
  parseRecoveryBundleSources,
  requireRecoveryBundleCheckpoint,
  type RecoveryBundleCheckpoint,
  type RecoveryBundleSources,
} from "./recovery-bundle-index.js";
import { parseLocalRecoveryIdentity, type LocalRecoveryIdentity } from "./local-recovery.js";
import {
  readRecoveryStagingDestination,
  type RecoveryStagingDestination,
} from "./recovery-staging-destination.js";
import { validateSharedRecoveryRunArchive } from "./shared-recovery-run-archive.js";
import { configureActionConnection, verifyActionConnection } from "./connection.js";
import {
  captureRecoveryDestinationRows,
  withRecoveryInstallationScope,
} from "./recovery-destination.js";
import { workspaceDigest } from "./workspace-baseline.js";
import { readActionHistoryRootsInTx, requireActionHistoryReadState } from "./history-reader.js";
import { readActionHistoryReceipt } from "./history-writer.js";
import { hasEmptyActionHistory } from "./history-storage.js";
import { actionHistoryTableNames } from "./history-tables.js";
import { parseTaggedRow, taggedRowKey, type TaggedRow, type TaggedValue } from "./row-codec.js";
import { installationInsert, type InstallationValue } from "./sql-codec.js";
import {
  reconstructSharedRecoveryProjection,
  verifySharedRecoveryProjection,
} from "./shared-recovery.js";
import {
  parseActionHistoryCheckpointSelection,
  type ActionHistoryCheckpointSelection,
} from "./action-history-checkpoint.js";

export interface RecoveryActionHistoryOptions {
  readonly index: unknown;
  readonly checkpoint: RecoveryBundleCheckpoint;
  readonly expected: LocalRecoveryIdentity;
  readonly destinationExpected: LocalRecoveryIdentity;
  readonly mode: RecoveryStagingDestination["mode"];
  readonly contents: RecoveryBundleSources;
  /** The trusted host verifies physical artifacts under the destination writer lock. */
  readonly verify?: (tx: Tx) => Promise<void>;
}
export interface RecoveryActionHistoryInstallation extends RecoveryStagingDestination {
  readonly changed: boolean;
  readonly rootIds: readonly string[];
  readonly effectSetIds: readonly string[];
  readonly selectedEffectSetIds: readonly string[];
  readonly actionCount: number;
  readonly executionCount: number;
  readonly effectCount: number;
}
export class RecoveryActionHistoryError extends Error {
  override readonly name = "RecoveryActionHistoryError";
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const text = (value: string | null): TaggedValue => (value === null ? ["null"] : ["text", value]);
const integer = (value: string | number): TaggedValue => ["integer", String(value)];
function own(input: RecoveryActionHistoryOptions) {
  const value = fields(input, [
    "index",
    "checkpoint",
    "expected",
    "destinationExpected",
    "mode",
    "contents",
    ...(Object.hasOwn(input, "verify") ? ["verify"] : []),
  ]);
  if (value.mode !== "complete" && value.mode !== "shared-only")
    throw new RecoveryActionHistoryError("History restoration requires an explicit staging mode");
  if (value.verify !== undefined && typeof value.verify !== "function")
    throw new RecoveryActionHistoryError("History verification requires a host callback");
  return {
    index: parseRecoveryBundleIndex(value.index),
    checkpoint: parseRecoveryBundleCheckpoint(value.checkpoint),
    expected: parseLocalRecoveryIdentity(value.expected),
    destinationExpected: parseLocalRecoveryIdentity(value.destinationExpected),
    mode: value.mode as RecoveryStagingDestination["mode"],
    contents: parseRecoveryBundleSources(value.contents),
    verify: value.verify as RecoveryActionHistoryOptions["verify"],
  };
}
type Request = ReturnType<typeof own>;
function plan(request: Request) {
  const { actionArchive, runArchive } = request.contents,
    actions = actionArchive.actions,
    sets = runArchive.effectSets;
  for (const rootId of actionArchive.selection.rootIds) {
    const originals = actions.filter((action) => action.rootId === rootId),
      origins = sets.filter((set) => set.rootId === rootId && set.source === "origin");
    if (origins.length !== 1)
      throw new RecoveryActionHistoryError(
        "Canonical history restoration requires exactly one origin for every archived root",
      );
    const origin = origins[0].executions.effectSets[0];
    const root = originals.find((action) => action.id === rootId)!;
    if (originals.some((action) => action.deviceId !== root.deviceId || action.hlc !== root.hlc))
      throw new RecoveryActionHistoryError(
        "Canonical originals must retain one device and clock per root",
      );
    if (origin.executions.length !== originals.length)
      throw new RecoveryActionHistoryError("Canonical origin must execute every archived original");
    const byId = new Map(originals.map((action) => [action.id, action]));
    for (const entry of origin.executions) {
      const original = byId.get(entry.id);
      if (
        !original ||
        !same(entry.input, original.input) ||
        (entry.parentId !== null && !same(entry.generated, original.generated))
      )
        throw new RecoveryActionHistoryError(
          "Canonical origin differs from its first-recorded inputs or bindings",
        );
    }
  }
  const rows: Record<string, TaggedRow[]> = {
    action: [],
    action_effect_set: [],
    action_execution: [],
    action_effect: [],
    action_context: [
      parseTaggedRow({
        singleton: integer(1),
        root_id: text(null),
        action_id: text(null),
        effect_set_id: text(null),
        next_ord: integer(0),
        next_execution_ord: integer(0),
        mode: text("record"),
      }),
    ],
  };
  for (const action of actions)
    rows.action.push(
      parseTaggedRow({
        seq: integer(action.seq),
        id: text(action.id),
        root_id: text(action.rootId),
        parent_id: text(action.parentId),
        kind: text(action.kind),
        contract_ver: integer(action.contractVersion),
        input: text(JSON.stringify(action.input)),
        generated: text(JSON.stringify(action.generated)),
        hlc: text(action.hlc),
        device_id: text(action.deviceId),
        epoch_id: text(action.epochId),
        schema_ver: integer(migrations.at(-1)!.idx),
      }),
    );
  const groups = sets.map((set) => {
    const execution = set.executions.effectSets[0],
      row = parseTaggedRow({
        id: text(set.id),
        root_id: text(set.rootId),
        source: text(set.source),
        complete: integer(1),
      }),
      executions = execution.executions.map((entry) =>
        parseTaggedRow({
          effect_set_id: text(set.id),
          action_id: text(entry.id),
          parent_id: text(entry.parentId),
          kind: text(entry.kind),
          contract_ver: integer(entry.contractVersion),
          execution_ord: integer(entry.executionOrd),
          input: text(JSON.stringify(entry.input)),
          generated: text(JSON.stringify(entry.generated)),
        }),
      ),
      effects = set.history.history.effectSets[0].effects.map((effect, index) =>
        parseTaggedRow({
          effect_set_id: text(set.id),
          root_id: text(set.rootId),
          action_id: text(execution.effects[index].actionId),
          ord: integer(effect.ord),
          tbl: text(effect.table),
          op: text(effect.op),
          row_key: text(JSON.stringify(effect.key)),
          before_image: text(effect.before === null ? null : JSON.stringify(effect.before)),
          after_image: text(effect.after === null ? null : JSON.stringify(effect.after)),
        }),
      );
    rows.action_effect_set.push(row);
    rows.action_execution.push(...executions);
    rows.action_effect.push(...effects);
    return { id: set.id, row, executions, effects };
  });
  return {
    rows,
    groups,
    receipt: Object.fromEntries(
      canonicalSchemaManifest
        .filter((table) => table.type === "table" && rows[table.name])
        .map(({ name }) => [name, rows[name].map(taggedRowKey).sort()]),
    ),
    maxSequence: actions.at(-1)?.seq ?? null,
  };
}
type Plan = ReturnType<typeof plan>;

function materializationSelection(request: Request) {
  const shared = request.contents.sharedHistory;
  return parseActionHistoryCheckpointSelection({
    baseline: shared.history.baseline,
    effectSets: request.contents.executions.selection.effectSets.map((set, index) => ({
      ...set,
      effectCount: shared.selection.effectSets[index].effectCount,
    })),
  });
}

/** Release decoded roots between groups and observe live admission in every owning phase. */
async function verifyHistoryRoots(tx: Tx | ReadTx, rootIds: readonly string[]) {
  for (let start = 0; start < rootIds.length; start += 200)
    await readActionHistoryRootsInTx(tx, rootIds.slice(start, start + 200));
}

export type RecoveryMaterializationOptions = Omit<RecoveryActionHistoryOptions, "verify">;
export interface RecoveryMaterializationInspection extends RecoveryStagingDestination {
  readonly selection: ActionHistoryCheckpointSelection;
}

/** Inspect one SQL snapshot. This neither persists a selection nor grants activation authority. */
export async function inspectRecoveryMaterialization(
  destination: DB,
  input: RecoveryMaterializationOptions,
): Promise<RecoveryMaterializationInspection> {
  if (Object.hasOwn(input, "verify"))
    throw new RecoveryActionHistoryError(
      "Materialization inspection does not accept writer callbacks",
    );
  const request = own(input);
  await requireRecoveryBundleCheckpoint(
    request.index,
    request.checkpoint,
    request.expected,
    request.contents,
  );
  const wanted = plan(request),
    owner = await imageOwner(request),
    shared = request.contents.sharedHistory,
    projection = reconstructSharedRecoveryProjection(shared.history, shared.selection),
    selection = materializationSelection(request);
  return withReadTx(destination, async (tx) => {
    const staging = await staged(tx, request, owner);
    if (!(await state(tx, wanted)))
      throw new RecoveryActionHistoryError(
        "Materialization inspection requires restored canonical history",
      );
    await verifyHistoryRoots(tx, request.contents.actionArchive.selection.rootIds);
    await verifySharedRecoveryProjection(tx, projection);
    return Object.freeze({ ...staging, selection });
  });
}

export interface RecoveryMaterializationRecord extends RecoveryMaterializationInspection {
  readonly version: 1;
}
export interface RecoveryMaterializationInstallation extends RecoveryMaterializationRecord {
  readonly changed: boolean;
}
function materializationRecord(request: Request): RecoveryMaterializationRecord {
  return Object.freeze({
    version: 1,
    checkpoint: request.checkpoint,
    destinationIdentity: request.destinationExpected,
    mode: request.mode,
    selection: materializationSelection(request),
  });
}

export interface RecoveryActivationProgress extends RecoveryStagingDestination {
  readonly phase: "staged" | "history" | "materialization" | "blocked" | "active";
  /** The verified current selection, including later captured work when active. */
  readonly selection: ActionHistoryCheckpointSelection;
}
/** Verify durable activation progress in one read snapshot without callbacks or writes. */
export async function inspectRecoveryActivationProgress(
  destination: DB | Tx | ReadTx,
  input: RecoveryMaterializationOptions,
): Promise<RecoveryActivationProgress> {
  if (Object.hasOwn(input, "verify"))
    throw new RecoveryActionHistoryError("Activation inspection does not accept writer callbacks");
  const request = own(input);
  await requireRecoveryBundleCheckpoint(
    request.index,
    request.checkpoint,
    request.expected,
    request.contents,
  );
  const wanted = plan(request),
    owner = await imageOwner(request),
    record = materializationRecord(request);
  const read = async (tx: Tx | ReadTx): Promise<RecoveryActivationProgress> => {
    const staging = await staged(tx, request, owner),
      history = await state(tx, wanted),
      materialization = await readRecoveryMaterializationInstallation(tx),
      block = await readRecoveryWriteBlock(tx),
      active = await readRecoveryEpochActivation(tx);
    for (const observed of [materialization, block, active])
      if (observed && !same(observed, record))
        throw new RecoveryActionHistoryError("Activation progress has conflicting authority");
    if ((materialization && !history) || (block && !materialization) || (active && !block))
      throw new RecoveryActionHistoryError(
        "Activation progress has an incomplete committed prefix",
      );
    let selection = record.selection;
    if (active) {
      await verifyHistoryRoots(tx, request.contents.actionArchive.selection.rootIds);
      selection = await verifiedRecoveryMaterialization(tx, request.destinationExpected);
    } else {
      if ((await recoveryMaterializationReceipt(tx)).length)
        throw new RecoveryActionHistoryError(
          "Inactive recovery already has applied materialization",
        );
      if (history) await verifyRows(tx, wanted);
      const head = (await sequences(tx)).find((row) => row[0] === "action");
      if (wanted.maxSequence === null && head && (head[1] !== "integer" || head[2] !== "0"))
        throw new RecoveryActionHistoryError(
          "Empty recovery history has a sequence high-water mark",
        );
      const shared = request.contents.sharedHistory;
      await verifySharedRecoveryProjection(
        tx,
        reconstructSharedRecoveryProjection(shared.history, shared.selection),
      );
    }
    return Object.freeze({
      ...staging,
      phase: active
        ? "active"
        : block
          ? "blocked"
          : materialization
            ? "materialization"
            : history
              ? "history"
              : "staged",
      selection,
    });
  };
  return isDatabaseHandle(destination as DB)
    ? withReadTx(destination as DB, read)
    : read(destination as Tx | ReadTx);
}

/** Verify current activation prerequisites under a writer lock. This grants no write or epoch authority. */
export async function verifyRecoveryActivation(
  destination: DB,
  input: RecoveryActionHistoryOptions,
): Promise<RecoveryMaterializationRecord> {
  return (await verifyActivation(destination, input, false)).record;
}
export interface RecoveryWriteBlockInstallation extends RecoveryMaterializationRecord {
  readonly changed: boolean;
}
export interface RecoveryEpochActivation extends RecoveryMaterializationRecord {
  readonly changed: boolean;
}
/** Activate only canonical captured writes in a verified, durably blocked destination. */
export async function activateRecoveryEpoch(
  destination: DB,
  input: RecoveryActionHistoryOptions,
): Promise<RecoveryEpochActivation> {
  const result = await verifyActivation(destination, input, false, true);
  return Object.freeze({ ...result.record, changed: result.changed });
}
/** Block shared and canonical history writes durably after verifying the restored destination. */
export async function blockRecoveryWrites(
  destination: DB,
  input: RecoveryActionHistoryOptions,
): Promise<RecoveryWriteBlockInstallation> {
  const result = await verifyActivation(destination, input, true);
  return Object.freeze({ ...result.record, changed: result.changed });
}
async function verifyActivation(
  destination: DB,
  input: RecoveryActionHistoryOptions,
  block: boolean,
  activate = false,
) {
  const request = own(input);
  await requireRecoveryBundleCheckpoint(
    request.index,
    request.checkpoint,
    request.expected,
    request.contents,
  );
  const wanted = plan(request),
    owner = await imageOwner(request),
    record = materializationRecord(request);
  return withTx(destination, async (tx) => {
    const execute = (query: string) => tx.values(sql.raw(query));
    await configureActionConnection(execute);
    await tx.run(
      sql`UPDATE recovery_materialization_installation SET descriptor=descriptor WHERE 0`,
    );
    await staged(tx, request, owner);
    if (!same(await readRecoveryMaterializationInstallation(tx), record))
      throw new RecoveryActionHistoryError(
        "Activation verification requires matching installed materialization bookkeeping",
      );
    const active = await readRecoveryEpochActivation(tx);
    if (active && !same(active, record))
      throw new RecoveryActionHistoryError(
        "Destination has a conflicting recovery epoch activation",
      );
    if (activate && active) {
      if (!(await state(tx, wanted)))
        throw new RecoveryActionHistoryError("Activated recovery history is missing");
      await verifyHistoryRoots(tx, request.contents.actionArchive.selection.rootIds);
      await verifiedRecoveryMaterialization(tx, request.destinationExpected);
    } else await verifyRows(tx, wanted);
    const sequence = await sequences(tx),
      head = sequence.find((row) => row[0] === "action");
    if (
      (!activate || !active) &&
      wanted.maxSequence === null &&
      head &&
      (head[1] !== "integer" || head[2] !== "0")
    )
      throw new RecoveryActionHistoryError(
        "Activation verification found an unexpected action sequence high-water mark",
      );
    if (!activate || !active)
      await verifySharedRecoveryProjection(
        tx,
        reconstructSharedRecoveryProjection(
          request.contents.sharedHistory.history,
          request.contents.sharedHistory.selection,
        ),
      );
    const existing = await readRecoveryWriteBlock(tx);
    if (existing && !same(existing, record))
      throw new RecoveryActionHistoryError("Destination has a conflicting recovery write block");
    if (activate && !existing)
      throw new RecoveryActionHistoryError(
        "Recovery activation requires the matching durable write block",
      );
    const excluded = new Set([
        ...(block ? ["recovery_write_block"] : []),
        ...(activate ? ["recovery_epoch_activation"] : []),
        ...(activate && !active ? ["recovery_materialization"] : []),
      ]),
      before = await captureRecoveryDestinationRows(tx, excluded);
    if (activate && !active && (await recoveryMaterializationReceipt(tx)).length)
      throw new RecoveryActionHistoryError("Initial materialization is already populated");
    if (block && !existing)
      await tx.run(
        sql`INSERT INTO recovery_write_block(id,descriptor,blocked_at) VALUES(1,${JSON.stringify(record)},${Math.floor(Date.now() / 1000)})`,
      );
    const blockReceipt = async () =>
        (
          await tx.values(
            sql`SELECT descriptor,typeof(blocked_at),CAST(blocked_at AS TEXT),typeof(id),CAST(id AS TEXT) FROM recovery_write_block ORDER BY id`,
          )
        ).map((row) => [row[0], row[1], row[2], row[3], row[4]]),
      blocked = block ? await blockReceipt() : null;
    const activationReceipt = async () =>
        (
          await tx.values(
            sql`SELECT descriptor,typeof(schema_ver),CAST(schema_ver AS TEXT),typeof(activated_at),CAST(activated_at AS TEXT),CAST(id AS TEXT) FROM recovery_epoch_activation ORDER BY id`,
          )
        ).map((row) => [row[0], row[1], row[2], row[3], row[4], row[5]]),
      activationBefore = activate ? await activationReceipt() : null;
    await request.verify?.(tx);
    await staged(tx, request, owner);
    if (
      !same(await captureRecoveryDestinationRows(tx, excluded), before) ||
      !same(await sequences(tx), sequence) ||
      (block && !same(await blockReceipt(), blocked)) ||
      (activate && !same(await activationReceipt(), activationBefore))
    )
      throw new RecoveryActionHistoryError(
        "Activation verification changed protected rows or sequences",
      );
    if (activate && !active) {
      await tx.run(
        sql`INSERT INTO recovery_epoch_activation(id,descriptor,schema_ver,activated_at) VALUES(1,${JSON.stringify(record)},${migrations.at(-1)!.idx},${Math.floor(Date.now() / 1000)})`,
      );
      await initializeRecoveryMaterialization(tx);
    }
    await staged(tx, request, owner);
    if (
      (activate && !same(await readRecoveryEpochActivation(tx), record)) ||
      !same(await captureRecoveryDestinationRows(tx, excluded), before) ||
      !same(await sequences(tx), sequence)
    )
      throw new RecoveryActionHistoryError(
        "Recovery epoch activation changed protected rows or its receipt",
      );
    await verifyActionConnection(execute);
    return Object.freeze({ record, changed: activate ? !active : block && !existing });
  });
}
/** Metadata inspection alone never establishes current projection or activation authority. */
export async function readRecoveryMaterializationInstallation(
  db: DB | Tx | ReadTx,
): Promise<RecoveryMaterializationRecord | null> {
  return readInstallation(db, "recovery_materialization_installation", "installed_at");
}
/** Inspect immutable blocking intent. This never grants activation authority. */
export async function readRecoveryWriteBlock(
  db: DB | Tx | ReadTx,
): Promise<RecoveryMaterializationRecord | null> {
  return readInstallation(db, "recovery_write_block", "blocked_at");
}
/** Read initial activation metadata without certifying current projection or assets. */
export async function readRecoveryEpochActivation(
  db: DB | Tx | ReadTx,
): Promise<RecoveryMaterializationRecord | null> {
  const record = await readInstallation(db, "recovery_epoch_activation", "activated_at");
  if (record) {
    const rows = await db.values(
      sql`SELECT typeof(schema_ver),CAST(schema_ver AS TEXT) FROM recovery_epoch_activation WHERE id=1`,
    );
    if (rows[0]?.[0] !== "integer" || rows[0]?.[1] !== String(migrations.at(-1)!.idx))
      throw new RecoveryActionHistoryError("Unsupported recovery activation schema");
  }
  return record;
}
async function readInstallation(
  db: DB | Tx | ReadTx,
  table:
    | "recovery_materialization_installation"
    | "recovery_write_block"
    | "recovery_epoch_activation",
  time: "installed_at" | "blocked_at" | "activated_at",
): Promise<RecoveryMaterializationRecord | null> {
  const rows = await db.values(
    sql`SELECT descriptor,typeof(${sql.identifier(time)}),CAST(${sql.identifier(time)} AS TEXT) FROM ${sql.identifier(table)} WHERE id=1`,
  );
  if (!rows.length) return null;
  if (
    typeof rows[0][0] !== "string" ||
    rows[0][1] !== "integer" ||
    !/^(0|[1-9][0-9]*)$/.test(String(rows[0][2]))
  )
    throw new RecoveryActionHistoryError("Invalid materialization installation record");
  const value = fields(JSON.parse(rows[0][0]), [
    "version",
    "checkpoint",
    "destinationIdentity",
    "mode",
    "selection",
  ]);
  if (value.version !== 1 || (value.mode !== "complete" && value.mode !== "shared-only"))
    throw new RecoveryActionHistoryError("Unsupported materialization installation record");
  return Object.freeze({
    version: 1,
    checkpoint: parseRecoveryBundleCheckpoint(value.checkpoint),
    destinationIdentity: parseLocalRecoveryIdentity(value.destinationIdentity),
    mode: value.mode,
    selection: parseActionHistoryCheckpointSelection(value.selection),
  });
}

/** Persist the initial recovery baseline and ordered selection once, without activating writes. */
export async function installRecoveryMaterialization(
  destination: DB,
  input: RecoveryActionHistoryOptions,
): Promise<RecoveryMaterializationInstallation> {
  const request = own(input);
  await requireRecoveryBundleCheckpoint(
    request.index,
    request.checkpoint,
    request.expected,
    request.contents,
  );
  const wanted = plan(request),
    owner = await imageOwner(request),
    record = materializationRecord(request);
  const check = async (tx: Tx | ReadTx) => {
    await staged(tx, request, owner);
    if (!(await state(tx, wanted)))
      throw new RecoveryActionHistoryError(
        "Materialization installation requires restored canonical history",
      );
    const existing = await readRecoveryMaterializationInstallation(tx);
    if (existing && !same(existing, record))
      throw new RecoveryActionHistoryError(
        "Destination has conflicting materialization bookkeeping",
      );
    await verifyHistoryRoots(tx, request.contents.actionArchive.selection.rootIds);
    if (!existing)
      await verifySharedRecoveryProjection(
        tx,
        reconstructSharedRecoveryProjection(
          request.contents.sharedHistory.history,
          request.contents.sharedHistory.selection,
        ),
      );
    return existing;
  };
  await withReadTx(destination, check);
  return withTx(destination, async (tx) => {
    const execute = (query: string) => tx.values(sql.raw(query));
    await configureActionConnection(execute);
    await tx.run(
      sql`UPDATE recovery_materialization_installation SET descriptor=descriptor WHERE 0`,
    );
    const existing = await check(tx),
      protectedRows = await captureRecoveryDestinationRows(
        tx,
        new Set(["recovery_materialization_installation"]),
      ),
      sequence = await sequences(tx);
    if (!existing)
      await tx.run(
        sql`INSERT INTO recovery_materialization_installation(id,descriptor,installed_at) VALUES(1,${JSON.stringify(record)},${Math.floor(Date.now() / 1000)})`,
      );
    const installationReceipt = async () =>
        (
          await tx.values(
            sql`SELECT descriptor,typeof(installed_at),CAST(installed_at AS TEXT) FROM recovery_materialization_installation ORDER BY id`,
          )
        ).map((row) => [row[0], row[1], row[2]]),
      installed = await installationReceipt();
    await request.verify?.(tx);
    await staged(tx, request, owner);
    if (
      !same(await readRecoveryMaterializationInstallation(tx), record) ||
      !same(await installationReceipt(), installed) ||
      !same(
        await captureRecoveryDestinationRows(
          tx,
          new Set(["recovery_materialization_installation"]),
        ),
        protectedRows,
      ) ||
      !same(await sequences(tx), sequence)
    )
      throw new RecoveryActionHistoryError(
        "Materialization installation changed protected rows or its receipt",
      );
    await verifyActionConnection(execute);
    return Object.freeze({ ...record, changed: !existing });
  });
}
function statement(value: InstallationValue) {
  const parts = value.sql.split("?");
  if (parts.length !== value.args.length + 1)
    throw new RecoveryActionHistoryError("Invalid history installation statement");
  return sql.join(
    parts.flatMap((part, index) =>
      index === 0 ? [sql.raw(part)] : [sql`${value.args[index - 1]}`, sql.raw(part)],
    ),
    sql``,
  );
}
async function sequences(tx: Tx | ReadTx) {
  return (
    await tx.values(
      sql`SELECT name,typeof(seq),CAST(seq AS TEXT) FROM sqlite_sequence ORDER BY name`,
    )
  ).map((row) => [row[0], row[1], row[2]]);
}
async function imageOwner(request: Request) {
  const id = request.destinationExpected,
    cp = request.checkpoint,
    bytes = new TextEncoder().encode(
      JSON.stringify([
        request.mode,
        cp.version,
        cp.byteLength,
        cp.sha256,
        id.workspaceId,
        id.deviceId,
        id.epochId,
        id.checkpointId,
        id.schemaId,
      ]),
    ),
    digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return (
    "installed-recovery:v1:" +
    Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}
async function staged(tx: Tx | ReadTx, request: Request, owner: string) {
  const staging = await readRecoveryStagingDestination(
    tx,
    request.checkpoint,
    request.expected,
    request.destinationExpected,
    request.mode,
  );
  await requireActionHistoryReadState(tx);
  if ((await tx.values(sql`SELECT 1 FROM action_capture_scope LIMIT 1`)).length)
    throw new RecoveryActionHistoryError("Recovery requires an empty durable capture scope");
  const rows = await tx.values(
    sql`SELECT state,manifest FROM local_asset_manifest WHERE owner_kind='recovery' AND owner_id=${owner}`,
  );
  if (
    rows.length !== 1 ||
    rows[0][0] !== "retained" ||
    rows[0][1] !== JSON.stringify(request.index.manifest)
  )
    throw new RecoveryActionHistoryError(
      "History restoration requires matching retained destination image protection",
    );
  return staging;
}
async function state(tx: Tx | ReadTx, wanted: Plan) {
  const actual = await readActionHistoryReceipt(tx),
    matched = Object.entries(wanted.receipt).every(([table, rows]) => {
      const present = new Set(actual[table]);
      return rows.every((row) => present.has(row));
    });
  if (matched) {
    if (wanted.maxSequence !== null) {
      const head = (await sequences(tx)).find((row) => row[0] === "action");
      if (!head || head[1] !== "integer" || BigInt(String(head[2])) < BigInt(wanted.maxSequence))
        throw new RecoveryActionHistoryError(
          "Restored history has an invalid action sequence high-water mark",
        );
    }
    return true;
  }
  if (!(await hasEmptyActionHistory(tx)))
    throw new RecoveryActionHistoryError(
      "History destination contains partial or conflicting records",
    );
  const head = (await sequences(tx)).find((row) => row[0] === "action");
  if (head && (head[1] !== "integer" || head[2] !== "0"))
    throw new RecoveryActionHistoryError(
      "Empty history destination already has a sequence high-water mark",
    );
  return false;
}
async function verifyRows(tx: Tx | ReadTx, wanted: Plan) {
  if (!same(await readActionHistoryReceipt(tx), wanted.receipt))
    throw new RecoveryActionHistoryError("Restored history differs from its exact SQL receipt");
  const head = (await sequences(tx)).find((row) => row[0] === "action");
  if (
    wanted.maxSequence !== null &&
    (!head || head[1] !== "integer" || head[2] !== wanted.maxSequence)
  )
    throw new RecoveryActionHistoryError(
      "Restored history did not preserve exact sequence integers",
    );
  await verifyHistoryRoots(
    tx,
    wanted.rows.action.filter((row) => row.parent_id[0] === "null").map((row) => String(row.id[1])),
  );
  if ((await tx.values(sql`PRAGMA foreign_key_check`)).length)
    throw new RecoveryActionHistoryError("Restored history foreign-key check failed");
}
async function write(tx: Tx, wanted: Plan) {
  await tx.run(sql`UPDATE action_context SET mode='restore' WHERE singleton=1`);
  for (const row of wanted.rows.action) await tx.run(statement(installationInsert("action", row)));
  for (const group of wanted.groups) {
    await tx.run(
      statement(installationInsert("action_effect_set", { ...group.row, complete: integer(0) })),
    );
    for (const row of group.executions)
      await tx.run(statement(installationInsert("action_execution", row)));
    for (const row of group.effects)
      await tx.run(statement(installationInsert("action_effect", row)));
    await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id=${group.id}`);
  }
  await tx.run(sql`UPDATE action_context SET mode='record' WHERE singleton=1`);
  await verifyRows(tx, wanted);
}
async function validateLedger(createDatabase: () => Promise<DB>, wanted: Plan) {
  const db = await createDatabase();
  await withTx(db, async (tx) => {
    const execute = (query: string) => tx.values(sql.raw(query));
    await configureActionConnection(execute);
    await requireActionHistoryReadState(tx);
    for (const table of canonicalSchemaManifest.filter(
      (table) =>
        table.type === "table" &&
        table.name !== "__drizzle_migrations" &&
        table.name !== "action_context",
    ))
      if ((await tx.values(sql`SELECT 1 FROM ${sql.identifier(table.name)} LIMIT 1`)).length)
        throw new RecoveryActionHistoryError("History validation requires an empty database");
    const before = await readActionHistoryReceipt(tx),
      sequence = await sequences(tx);
    await tx.run(sql`SAVEPOINT recovery_action_history_validation`);
    try {
      await write(tx, wanted);
    } finally {
      await tx.run(sql`ROLLBACK TO recovery_action_history_validation`);
      await tx.run(sql`RELEASE recovery_action_history_validation`);
    }
    if (!same(await readActionHistoryReceipt(tx), before) || !same(await sequences(tx), sequence))
      throw new RecoveryActionHistoryError(
        "History validation did not roll back temporary records",
      );
    await requireActionHistoryReadState(tx);
    await verifyActionConnection(execute);
  });
}

/** Restore only into matching staged authority. Acknowledgements recheck expected rows and preserve later history. */
export async function installRecoveryActionHistory(
  destination: DB,
  createValidationDatabase: () => Promise<DB>,
  input: RecoveryActionHistoryOptions,
): Promise<RecoveryActionHistoryInstallation> {
  const request = own(input);
  if (typeof createValidationDatabase !== "function")
    throw new RecoveryActionHistoryError(
      "History restoration requires a validation database factory",
    );
  await requireRecoveryBundleCheckpoint(
    request.index,
    request.checkpoint,
    request.expected,
    request.contents,
  );
  const wanted = plan(request),
    owner = await imageOwner(request),
    already = await withReadTx(destination, async (tx) => {
      await staged(tx, request, owner);
      return state(tx, wanted);
    });
  const factory = async () => {
    const db = await createValidationDatabase();
    if (db === destination)
      throw new RecoveryActionHistoryError("History validation requires a separate database");
    return db;
  };
  const runContexts = await Promise.all(
    request.contents.runArchive.effectSets.map(async (run) => {
      const context = {
        version: 2,
        identity: {
          workspaceId: request.destinationExpected.workspaceId,
          deviceId: request.destinationExpected.deviceId,
          epochId: request.destinationExpected.epochId,
        },
        baseline: run.history.history.baseline,
      };
      return {
        id: run.id,
        rootId: run.rootId,
        descriptor: JSON.stringify({ ...context, sha256: await workspaceDigest(context) }),
      };
    }),
  );
  if (!already) {
    await validateSharedRecoveryRunArchive(
      factory,
      request.contents.runArchive,
      request.checkpoint.runAssetCheckpoint.binding.checkpoint,
      request.expected,
      {
        actionArchive: request.contents.actionArchive,
        originals: request.contents.originalActions,
        executions: request.contents.executions,
        sharedHistory: request.contents.sharedHistory,
      },
    );
    await validateLedger(factory, wanted);
  }
  return withTx(destination, async (tx) => {
    const execute = (query: string) => tx.values(sql.raw(query));
    await configureActionConnection(execute);
    const staging = await staged(tx, request, owner),
      matched = await state(tx, wanted);
    if (!matched && already)
      throw new RecoveryActionHistoryError("History destination changed during verification");
    const protectedRows = await captureRecoveryDestinationRows(
        tx,
        new Set([...actionHistoryTableNames, "action_workspace_run_context"]),
      ),
      before = await readActionHistoryReceipt(tx),
      sequenceBefore = await sequences(tx);
    if (!matched) await write(tx, wanted);
    for (const context of runContexts) {
      const rows = await tx.values(
        sql`SELECT descriptor FROM action_workspace_run_context WHERE effect_set_id=${context.id}`,
      );
      if (rows.length) {
        if (rows.length !== 1 || rows[0][0] !== context.descriptor)
          throw new RecoveryActionHistoryError("Restored run context differs from its bundle");
      } else {
        if (matched) throw new RecoveryActionHistoryError("Restored run context is missing");
        await withRecoveryInstallationScope(
          tx,
          request.destinationExpected,
          async () => {
            await tx.run(
              sql`INSERT INTO action_workspace_run_context(effect_set_id,descriptor) VALUES(${context.id},${context.descriptor})`,
            );
          },
          context.rootId,
          context.id,
        );
      }
    }
    const contextReceipt = JSON.stringify(
      (
        await tx.values(
          sql`SELECT effect_set_id,descriptor FROM action_workspace_run_context ORDER BY effect_set_id`,
        )
      ).map((row) => [row[0], row[1]]),
    );
    const installed = await readActionHistoryReceipt(tx),
      sequenceAfter = await sequences(tx);
    if (
      !same(
        sequenceBefore.filter((row) => row[0] !== "action"),
        sequenceAfter.filter((row) => row[0] !== "action"),
      )
    )
      throw new RecoveryActionHistoryError(
        "History restoration changed unrelated sequence counters",
      );
    await request.verify?.(tx);
    if (
      !same(await readActionHistoryReceipt(tx), matched ? before : installed) ||
      !same(await sequences(tx), sequenceAfter) ||
      !same(
        await captureRecoveryDestinationRows(
          tx,
          new Set([...actionHistoryTableNames, "action_workspace_run_context"]),
        ),
        protectedRows,
      )
    )
      throw new RecoveryActionHistoryError(
        "History restoration changed protected rows or its final receipt",
      );
    await staged(tx, request, owner);
    if (
      JSON.stringify(
        (
          await tx.values(
            sql`SELECT effect_set_id,descriptor FROM action_workspace_run_context ORDER BY effect_set_id`,
          )
        ).map((row) => [row[0], row[1]]),
      ) !== contextReceipt
    )
      throw new RecoveryActionHistoryError("Restored run context changed during publication");
    await verifyActionConnection(execute);
    return Object.freeze({
      ...staging,
      changed: !matched,
      rootIds: request.contents.actionArchive.selection.rootIds,
      effectSetIds: Object.freeze(wanted.groups.map((group) => group.id)),
      selectedEffectSetIds: Object.freeze(
        request.contents.executions.effectSets.map((set) => set.id),
      ),
      actionCount: wanted.rows.action.length,
      executionCount: wanted.rows.action_execution.length,
      effectCount: wanted.rows.action_effect.length,
    });
  });
}
