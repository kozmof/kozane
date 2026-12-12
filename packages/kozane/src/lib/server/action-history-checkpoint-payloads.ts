/** Save and reopen the four registered checkpoint payloads without claiming bundle publication. */
import * as fs from "node:fs/promises";
import { resolve, join } from "node:path";
import { sql } from "drizzle-orm";
import { withTx, withReadTx, type DB, type Tx, type ReadTx } from "../../db/database.js";
import {
  parseLocalRecoveryIdentity,
  parseLocalRecoverySnapshot,
  parseSharedRecoveryHistoryPayload,
  parseSharedRecoveryExecutionHistory,
  parseSharedRecoveryActionHistory,
  parseLocalRecoveryCheckpoint,
  parseSharedRecoveryCheckpoint,
  parseSharedRecoveryExecutionCheckpoint,
  parseSharedRecoveryActionCheckpoint,
  readLocalRecoveryCheckpoint,
  readSharedRecoveryCheckpoint,
  readSharedRecoveryExecutionCheckpoint,
  readSharedRecoveryActionCheckpoint,
  requireLocalRecoveryCheckpoint,
  requireSharedRecoveryCheckpoint,
  requireSharedRecoveryExecutionCheckpoint,
  requireSharedRecoveryActionCheckpoint,
  validateLocalRecoveryCheckpoint,
  validateSharedRecoveryCheckpoint,
  rememberActionHistoryCheckpointInTx,
  type LocalRecoveryIdentity,
  type LocalRecoverySnapshot,
  type SharedRecoveryHistoryPayload,
  type SharedRecoveryExecutionHistory,
  type SharedRecoveryActionHistory,
  type ActionHistoryCheckpointDescriptors,
} from "@kozane/core/recovery";
import {
  directory,
  paths,
  observe,
  readEntry,
  sameFile,
  publishRecoveryPayload,
} from "./recovery-payload-files.js";

export class ActionHistoryCheckpointPayloadError extends Error {
  override readonly name = "ActionHistoryCheckpointPayloadError";
}
export interface ActionHistoryCheckpointPayloads {
  readonly local: LocalRecoverySnapshot;
  readonly shared: SharedRecoveryHistoryPayload;
  readonly executions: SharedRecoveryExecutionHistory;
  readonly actions: SharedRecoveryActionHistory;
}
export type ActionHistoryCheckpointPayloadLimits = Readonly<
  Record<keyof ActionHistoryCheckpointPayloads, number>
>;
type Options = {
  readonly root: string;
  readonly db: DB;
  readonly expected: LocalRecoveryIdentity;
  readonly limits: ActionHistoryCheckpointPayloadLimits;
  readonly createValidationDatabase: () => Promise<DB>;
};
const roles = [
  { kind: "local", area: "checkpoints" },
  { kind: "shared", area: "shared-history" },
  { kind: "executions", area: "executions" },
  { kind: "actions", area: "actions" },
] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function fields(input: unknown): Record<keyof ActionHistoryCheckpointPayloads, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    Reflect.ownKeys(input).length !== roles.length
  )
    throw new ActionHistoryCheckpointPayloadError(
      "Checkpoint payloads require four plain data fields",
    );
  return Object.fromEntries(
    roles.map(({ kind }) => {
      const field = Object.getOwnPropertyDescriptor(input, kind);
      if (!field || !field.enumerable || !("value" in field))
        throw new ActionHistoryCheckpointPayloadError(
          "Checkpoint payloads require plain data fields",
        );
      return [kind, field.value];
    }),
  ) as Record<keyof ActionHistoryCheckpointPayloads, unknown>;
}
function payloads(input: unknown): ActionHistoryCheckpointPayloads {
  const value = fields(input);
  return Object.freeze({
    local: parseLocalRecoverySnapshot(value.local),
    shared: parseSharedRecoveryHistoryPayload(value.shared),
    executions: parseSharedRecoveryExecutionHistory(value.executions),
    actions: parseSharedRecoveryActionHistory(value.actions),
  });
}
function context(options: Options) {
  const { root, db, expected, limits, createValidationDatabase } = options;
  if (typeof root !== "string" || !root || root.includes("\0"))
    throw new ActionHistoryCheckpointPayloadError("Checkpoint payloads require a workspace root");
  if (typeof createValidationDatabase !== "function")
    throw new ActionHistoryCheckpointPayloadError(
      "Checkpoint payloads require a validation database factory",
    );
  const values = fields(limits);
  for (const { kind } of roles)
    if (!Number.isSafeInteger(values[kind]) || (values[kind] as number) < 1)
      throw new ActionHistoryCheckpointPayloadError(
        "Payload limits must be positive safe integers",
      );
  return Object.freeze({
    root: resolve(root),
    db,
    expected: parseLocalRecoveryIdentity(expected),
    limits: Object.freeze(values) as ActionHistoryCheckpointPayloadLimits,
    createValidationDatabase,
  });
}
type Context = ReturnType<typeof context>;
async function bindings(
  tx: Tx | ReadTx,
  expected: LocalRecoveryIdentity,
): Promise<ActionHistoryCheckpointDescriptors> {
  const { schemaId: _, ...key } = expected;
  const local = await readLocalRecoveryCheckpoint(tx, key),
    shared = await readSharedRecoveryCheckpoint(tx, key),
    executions = await readSharedRecoveryExecutionCheckpoint(tx, key),
    actions = await readSharedRecoveryActionCheckpoint(tx, key);
  if (
    !local ||
    !shared ||
    !executions ||
    !actions ||
    !same(local.identity, expected) ||
    !same(shared.localCheckpoint, local) ||
    !same(executions.localCheckpoint, local) ||
    !same(actions.localCheckpoint, local) ||
    !same(executions.checkpoint.checkpoint, shared.checkpoint) ||
    !same(actions.checkpoint.checkpoint, executions.checkpoint)
  )
    throw new ActionHistoryCheckpointPayloadError(
      "The complete registered checkpoint source chain is missing or changed",
    );
  return Object.freeze({
    local,
    shared: shared.checkpoint,
    executions: executions.checkpoint,
    actions: actions.checkpoint,
  });
}
function checkLimits(ctx: Context, checkpoints: ActionHistoryCheckpointDescriptors) {
  for (const { kind } of roles)
    if (checkpoints[kind].byteLength > ctx.limits[kind])
      throw new ActionHistoryCheckpointPayloadError(`Registered ${kind} payload exceeds its limit`);
}
function workspace(ctx: Context) {
  const known = new Map<string, { dev: bigint; ino: bigint }>();
  const parents = [
    ctx.root,
    join(ctx.root, ".kozane"),
    join(ctx.root, ".kozane", "recovery"),
    ...roles.map(({ area }) => join(ctx.root, ".kozane", "recovery", area)),
  ];
  return async () => {
    for (const path of parents) {
      let stat;
      try {
        stat = await fs.lstat(path, { bigint: true });
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT" &&
          path !== ctx.root &&
          !known.has(path)
        )
          continue;
        throw error;
      }
      const earlier = known.get(path);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (earlier && (earlier.dev !== stat.dev || earlier.ino !== stat.ino))
      )
        throw new ActionHistoryCheckpointPayloadError(
          "Checkpoint workspace or recovery directory changed",
        );
      known.set(path, { dev: stat.dev, ino: stat.ino });
    }
  };
}
async function validate(
  ctx: Context,
  input: ActionHistoryCheckpointPayloads,
  checkpoints: ActionHistoryCheckpointDescriptors,
  assertWorkspace: () => Promise<void>,
) {
  // Check every content binding before allocating SQL validation databases or creating files.
  await requireLocalRecoveryCheckpoint(input.local, checkpoints.local);
  await requireSharedRecoveryCheckpoint(input.shared, checkpoints.shared, ctx.expected);
  await requireSharedRecoveryExecutionCheckpoint(
    input.executions,
    checkpoints.executions,
    ctx.expected,
    input.shared,
  );
  await requireSharedRecoveryActionCheckpoint(
    input.actions,
    checkpoints.actions,
    ctx.expected,
    input.executions,
    input.shared,
  );
  const factory = async () => {
    await assertWorkspace();
    const db = await ctx.createValidationDatabase();
    if (db === ctx.db)
      throw new ActionHistoryCheckpointPayloadError("Validation must use a separate database");
    await assertWorkspace();
    return db;
  };
  await validateLocalRecoveryCheckpoint(factory, input.local, checkpoints.local, ctx.expected);
  await validateSharedRecoveryCheckpoint(factory, input.shared, checkpoints.shared, ctx.expected);
  await assertWorkspace();
}
async function ready(
  ctx: Context,
  checkpoints: ActionHistoryCheckpointDescriptors,
  complete: boolean,
) {
  for (const { kind, area } of roles) {
    const state = await observe(ctx.root, checkpoints[kind], area);
    if (
      state.temporary !== "absent" ||
      (state.published !== "matching-content" && (complete || state.published !== "absent"))
    )
      throw new ActionHistoryCheckpointPayloadError(`Saved ${kind} payload needs review`);
  }
}

/** Save a verified prefix in order. Failures retain published files and temporary evidence for explicit review. */
export async function saveRegisteredActionHistoryCheckpointPayloads(
  options: Options & { readonly input: unknown },
) {
  const ctx = context(options),
    input = payloads(options.input),
    assertWorkspace = workspace(ctx);
  await assertWorkspace();
  const checkpoints = await withReadTx(ctx.db, (tx) => bindings(tx, ctx.expected));
  checkLimits(ctx, checkpoints);
  await validate(ctx, input, checkpoints, assertWorkspace);
  return publish(ctx, input, checkpoints, assertWorkspace, async (tx) => {
    if (!same(await bindings(tx, ctx.expected), checkpoints))
      throw new ActionHistoryCheckpointPayloadError(
        "Registered checkpoint bindings changed during file work",
      );
  });
}

type PreparedOptions = Options & { readonly checkpoints: ActionHistoryCheckpointDescriptors };
function preparation(options: PreparedOptions) {
  const ctx = context(options),
    descriptors = fields(options.checkpoints),
    checkpoints = Object.freeze({
      local: parseLocalRecoveryCheckpoint(descriptors.local),
      shared: parseSharedRecoveryCheckpoint(descriptors.shared),
      executions: parseSharedRecoveryExecutionCheckpoint(descriptors.executions),
      actions: parseSharedRecoveryActionCheckpoint(descriptors.actions),
    }),
    assertWorkspace = workspace(ctx);
  if (!same(checkpoints.local.identity, ctx.expected))
    throw new ActionHistoryCheckpointPayloadError("Prepared checkpoint identity mismatch");
  checkLimits(ctx, checkpoints);
  const unregistered = async (tx: Tx | ReadTx) => {
    const { schemaId: _, ...key } = ctx.expected;
    for (const read of [
      readLocalRecoveryCheckpoint,
      readSharedRecoveryCheckpoint,
      readSharedRecoveryExecutionCheckpoint,
      readSharedRecoveryActionCheckpoint,
    ])
      if (await read(tx, key))
        throw new ActionHistoryCheckpointPayloadError(
          "Preparation requires an unregistered checkpoint identity",
        );
  };
  return { ctx, checkpoints, assertWorkspace, unregistered };
}
/** Persist original payloads before registration changes the local snapshot. The host retains trusted descriptors. */
export async function saveUnregisteredActionHistoryCheckpointPayloads(
  options: PreparedOptions & { readonly input: unknown },
) {
  const { ctx, checkpoints, assertWorkspace, unregistered } = preparation(options);
  const input = payloads(options.input);
  await assertWorkspace();
  await withReadTx(ctx.db, unregistered);
  await validate(ctx, input, checkpoints, assertWorkspace);
  return publish(ctx, input, checkpoints, assertWorkspace, unregistered);
}
/** Verify complete prepared files before registering independently retained descriptors. */
export async function loadUnregisteredActionHistoryCheckpointPayloads(options: PreparedOptions) {
  const { ctx, checkpoints, assertWorkspace, unregistered } = preparation(options);
  await assertWorkspace();
  await withReadTx(ctx.db, unregistered);
  return loadPayloads(ctx, checkpoints, assertWorkspace, unregistered);
}

/** Validate prepared files, then register and recheck them in the final writer transaction. */
export async function registerPreparedActionHistoryCheckpointPayloads(options: PreparedOptions) {
  const { ctx, checkpoints, assertWorkspace } = preparation(options);
  const compatible = async (tx: Tx | ReadTx) => {
    const { schemaId: _, ...key } = ctx.expected;
    const local = await readLocalRecoveryCheckpoint(tx, key);
    if (local && !same(local, checkpoints.local))
      throw new ActionHistoryCheckpointPayloadError("Prepared checkpoint registration conflicts");
    for (const [read, wanted] of [
      [readSharedRecoveryCheckpoint, checkpoints.shared],
      [readSharedRecoveryExecutionCheckpoint, checkpoints.executions],
      [readSharedRecoveryActionCheckpoint, checkpoints.actions],
    ] as const) {
      const existing = await read(tx, key);
      if (
        existing &&
        (!same(existing.localCheckpoint, checkpoints.local) || !same(existing.checkpoint, wanted))
      )
        throw new ActionHistoryCheckpointPayloadError("Prepared checkpoint registration conflicts");
    }
  };
  await assertWorkspace();
  await withReadTx(ctx.db, compatible);
  let changed = false;
  const loaded = await loadPayloads(ctx, checkpoints, assertWorkspace, compatible, async (tx) => {
    changed = (await rememberActionHistoryCheckpointInTx(tx, checkpoints)).changed;
    if (!same(await bindings(tx, ctx.expected), checkpoints))
      throw new ActionHistoryCheckpointPayloadError("Prepared checkpoint registration changed");
  });
  return Object.freeze({ ...loaded, changed });
}

async function publish(
  ctx: Context,
  input: ActionHistoryCheckpointPayloads,
  checkpoints: ActionHistoryCheckpointDescriptors,
  assertWorkspace: () => Promise<void>,
  requireAuthority: (tx: Tx) => Promise<void>,
) {
  return withTx(ctx.db, async (tx) => {
    await tx.run(sql`UPDATE local_recovery_checkpoint SET descriptor=descriptor WHERE 0`);
    const requireBinding = async () => {
      await assertWorkspace();
      await requireAuthority(tx);
    };
    await requireBinding();
    await ready(ctx, checkpoints, false);
    const files = {} as Record<
      keyof ActionHistoryCheckpointPayloads,
      Readonly<{ path: string; changed: boolean }>
    >;
    const receipts = [];
    for (const { kind, area } of roles) {
      const saved = await publishRecoveryPayload(
        ctx.root,
        area,
        checkpoints[kind],
        Buffer.from(JSON.stringify(input[kind]), "utf8"),
        requireBinding,
        ActionHistoryCheckpointPayloadError,
      );
      files[kind] = Object.freeze(saved);
      receipts.push({ path: saved.path, identity: await fs.lstat(saved.path, { bigint: true }) });
    }
    await ready(ctx, checkpoints, true);
    for (const receipt of receipts) {
      const current = await fs.lstat(receipt.path, { bigint: true });
      if (!current.isFile() || !sameFile(current, receipt.identity))
        throw new ActionHistoryCheckpointPayloadError(
          "Checkpoint payload changed during publication",
        );
    }
    await requireBinding();
    return Object.freeze({
      checkpoints,
      files: Object.freeze(files),
      changed: roles.some(({ kind }) => files[kind].changed),
    });
  });
}

/** Load every registered file within its own limit, validate outside the writer lock and recheck the whole source chain. */
export async function loadRegisteredActionHistoryCheckpointPayloads(options: Options) {
  const ctx = context(options),
    assertWorkspace = workspace(ctx);
  await assertWorkspace();
  const checkpoints = await withReadTx(ctx.db, (tx) => bindings(tx, ctx.expected));
  checkLimits(ctx, checkpoints);
  return loadPayloads(ctx, checkpoints, assertWorkspace, async (tx, phase) => {
    if (!same(await bindings(tx, ctx.expected), checkpoints))
      throw new ActionHistoryCheckpointPayloadError(
        "Registered checkpoint bindings changed " + phase,
      );
  });
}
async function loadPayloads(
  ctx: Context,
  checkpoints: ActionHistoryCheckpointDescriptors,
  assertWorkspace: () => Promise<void>,
  requireAuthority: (tx: Tx, phase: string) => Promise<void>,
  finalize?: (tx: Tx) => Promise<void>,
) {
  const loaded = await withTx(ctx.db, async (tx) => {
    await tx.run(sql`UPDATE local_recovery_checkpoint SET descriptor=descriptor WHERE 0`);
    await assertWorkspace();
    await requireAuthority(tx, "before reading");
    await ready(ctx, checkpoints, true);
    const inputs: Record<string, unknown> = {},
      receipts = [];
    for (const { kind, area } of roles) {
      const file = paths(await directory(ctx.root, false, area), checkpoints[kind]).published;
      const read = await readEntry(file, checkpoints[kind], true);
      if (read.evidence !== "matching-content" || !read.content || !read.identity)
        throw new ActionHistoryCheckpointPayloadError(`Saved ${kind} payload needs review`);
      inputs[kind] = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(read.content),
      );
      receipts.push({ file, identity: read.identity });
    }
    await ready(ctx, checkpoints, true);
    await assertWorkspace();
    await requireAuthority(tx, "while reading");
    return { input: payloads(inputs), receipts };
  });
  await validate(ctx, loaded.input, checkpoints, assertWorkspace);
  await withTx(ctx.db, async (tx) => {
    await tx.run(sql`UPDATE local_recovery_checkpoint SET descriptor=descriptor WHERE 0`);
    await assertWorkspace();
    await requireAuthority(tx, "during validation");
    await ready(ctx, checkpoints, true);
    for (const receipt of loaded.receipts) {
      const current = await fs.lstat(receipt.file, { bigint: true });
      if (!current.isFile() || !sameFile(current, receipt.identity))
        throw new ActionHistoryCheckpointPayloadError(
          "Checkpoint payload changed during validation",
        );
    }
    await assertWorkspace();
    await requireAuthority(tx, "after verification");
    if (finalize) {
      await finalize(tx);
      await ready(ctx, checkpoints, true);
      for (const receipt of loaded.receipts) {
        const current = await fs.lstat(receipt.file, { bigint: true });
        if (!current.isFile() || !sameFile(current, receipt.identity))
          throw new ActionHistoryCheckpointPayloadError(
            "Checkpoint payload changed during registration",
          );
      }
      await assertWorkspace();
      await requireAuthority(tx, "after registration");
    }
  });
  return Object.freeze({ payloads: loaded.input, checkpoints });
}
