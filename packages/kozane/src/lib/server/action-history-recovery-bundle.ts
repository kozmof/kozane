/** Save all eight registered canonical payloads and return only a verified complete publication. */
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { withReadTx } from "../../db/database.js";
import {
  parseRecoveryBundleIndex,
  parseRecoveryBundleSources,
  requireRecoveryBundleCheckpoint,
  validateLocalRecoveryCheckpoint,
  validateSharedRecoveryCheckpoint,
  validateSharedRecoveryRunArchive,
} from "@kozane/core/recovery";
import { saveRegisteredActionHistoryCheckpointPayloads } from "./action-history-checkpoint-payloads.js";
import { saveRegisteredSharedRecoveryActionArchivePayload } from "./shared-recovery-action-archive-payload.js";
import { saveRegisteredSharedRecoveryRunArchivePayload } from "./shared-recovery-run-archive-payload.js";
import { saveRegisteredRecoveryAssetPayload } from "./recovery-asset-payload.js";
import { saveRegisteredRunArchiveAssetPayload } from "./run-archive-asset-payload.js";
import { requireRecoveryCheckpointImageBindings } from "./recovery-checkpoint-images.js";
import {
  recoveryBundleContext,
  saveRegisteredRecoveryBundle,
  loadRegisteredRecoveryBundle,
} from "./recovery-bundle.js";
import { observe, paths, readEntry, sameFile } from "./recovery-payload-files.js";

export class ActionHistoryRecoveryBundleError extends Error {
  override readonly name = "ActionHistoryRecoveryBundleError";
}
type Options = Parameters<typeof saveRegisteredRecoveryBundle>[0] & {
  readonly contents: unknown;
  readonly maxBytes: number;
};
type Context = ReturnType<typeof recoveryBundleContext>;
function roles(ctx: Context) {
  const cp = ctx.checkpoint.runAssetCheckpoint,
    runs = cp.binding.checkpoint,
    archive = runs.checkpoint,
    actions = archive.checkpoint,
    executions = actions.checkpoint;
  return [
    { area: "checkpoints", checkpoint: cp.binding.localCheckpoint },
    { area: "shared-history", checkpoint: executions.checkpoint },
    { area: "executions", checkpoint: executions },
    { area: "actions", checkpoint: actions },
    { area: "action-archives", checkpoint: archive },
    { area: "run-archives", checkpoint: runs },
    { area: "asset-manifests", checkpoint: cp.assetCheckpoint },
    { area: "run-asset-manifests", checkpoint: cp },
    { area: "bundle-indexes", checkpoint: ctx.checkpoint },
  ] as const;
}
function workspace(ctx: Context) {
  const known = new Map<string, { dev: bigint; ino: bigint }>(),
    parents = [
      ctx.root,
      join(ctx.root, ".kozane"),
      join(ctx.root, ".kozane", "recovery"),
      ...roles(ctx).map(({ area }) => join(ctx.root, ".kozane", "recovery", area)),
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
      const before = known.get(path);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (before && (before.dev !== stat.dev || before.ino !== stat.ino))
      )
        throw new ActionHistoryRecoveryBundleError(
          "Recovery bundle workspace or directory changed",
        );
      known.set(path, { dev: stat.dev, ino: stat.ino });
    }
  };
}

/** Registrations and prior image pins remain host responsibilities. Never release them or retry callbacks. */
export async function saveRegisteredActionHistoryRecoveryBundle(options: Options) {
  const owned = recoveryBundleContext(options),
    index = parseRecoveryBundleIndex(options.input),
    contents = parseRecoveryBundleSources(options.contents),
    maxBytes = options.maxBytes;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || owned.checkpoint.byteLength > maxBytes)
    throw new ActionHistoryRecoveryBundleError("Bundle index exceeds its positive safe read limit");
  if (typeof owned.root !== "string" || !owned.root || owned.root.includes("\0"))
    throw new ActionHistoryRecoveryBundleError("Recovery bundle requires a workspace root");
  if (typeof owned.createValidationDatabase !== "function")
    throw new ActionHistoryRecoveryBundleError(
      "Recovery bundle requires a validation database factory",
    );
  const ctx = { ...owned, root: resolve(owned.root) },
    assertWorkspace = workspace(ctx);
  const files = new Map<string, NonNullable<Awaited<ReturnType<typeof readEntry>>["identity"]>>();
  const retainFileIdentities = async () => {
    for (const { area, checkpoint } of roles(ctx)) {
      const path = paths(join(ctx.root, ".kozane", "recovery", area), checkpoint).published;
      if (files.has(path)) continue;
      const file = await readEntry(path, checkpoint);
      if (file.evidence === "absent") continue;
      if (file.evidence !== "matching-content" || !file.identity)
        throw new ActionHistoryRecoveryBundleError(`Saved ${area} changed during assembly`);
      files.set(path, file.identity);
    }
  };
  const ready = async () => {
    await assertWorkspace();
    await withReadTx(ctx.db, (tx) => requireRecoveryCheckpointImageBindings(tx, ctx.bindings));
    for (const [path, before] of files) {
      const current = await fs.lstat(path, { bigint: true });
      if (!current.isFile() || !sameFile(current, before))
        throw new ActionHistoryRecoveryBundleError(
          "Recovery bundle payload identity changed during assembly",
        );
    }
  };
  const createValidationDatabase = async () => {
    await assertWorkspace();
    const db = await ctx.createValidationDatabase();
    if (db === ctx.db)
      throw new ActionHistoryRecoveryBundleError("Validation must use a separate database");
    await assertWorkspace();
    return db;
  };
  const common = { ...ctx, createValidationDatabase };
  // Authenticate the complete contents before SQL validation or any new file prefix.
  await assertWorkspace();
  await requireRecoveryBundleCheckpoint(index, ctx.checkpoint, ctx.expected, contents);
  await ready();
  await validateLocalRecoveryCheckpoint(
    createValidationDatabase,
    contents.localSnapshot,
    ctx.bindings.binding.localCheckpoint,
    ctx.expected,
  );
  await validateSharedRecoveryCheckpoint(
    createValidationDatabase,
    contents.sharedHistory,
    ctx.bindings.binding.checkpoint,
    ctx.expected,
  );
  await validateSharedRecoveryRunArchive(
    createValidationDatabase,
    contents.runArchive,
    ctx.bindings.runArchiveBinding.checkpoint,
    ctx.expected,
    {
      actionArchive: contents.actionArchive,
      originals: contents.originalActions,
      executions: contents.executions,
      sharedHistory: contents.sharedHistory,
    },
  );
  await ready();
  for (const { area, checkpoint } of roles(ctx)) {
    const evidence = await observe(ctx.root, checkpoint, area);
    if (
      evidence.temporary !== "absent" ||
      !["absent", "matching-content"].includes(evidence.published)
    )
      throw new ActionHistoryRecoveryBundleError(`Saved ${area} needs review`);
  }
  await retainFileIdentities();
  const step = async <T>(work: () => Promise<T>) => {
    await ready();
    const result = await work();
    await assertWorkspace();
    await retainFileIdentities();
    await ready();
    return result;
  };
  const current = await step(() =>
    saveRegisteredActionHistoryCheckpointPayloads({
      ...common,
      limits: {
        local: ctx.localMaxBytes,
        shared: ctx.sharedMaxBytes,
        executions: ctx.executionMaxBytes,
        actions: ctx.actionMaxBytes,
      },
      input: {
        local: contents.localSnapshot,
        shared: contents.sharedHistory,
        executions: contents.executions,
        actions: contents.originalActions,
      },
    }),
  );
  const actionArchive = await step(() =>
    saveRegisteredSharedRecoveryActionArchivePayload({ ...common, input: contents.actionArchive }),
  );
  const runArchive = await step(() =>
    saveRegisteredSharedRecoveryRunArchivePayload({ ...common, input: contents.runArchive }),
  );
  const currentAssets = await step(() =>
    saveRegisteredRecoveryAssetPayload({ ...common, input: contents.currentAssets }),
  );
  const runAssets = await step(() =>
    saveRegisteredRunArchiveAssetPayload({ ...common, input: contents.runAssets }),
  );
  const publication = await step(() => saveRegisteredRecoveryBundle({ ...common, input: index }));
  const reopened = await step(() => loadRegisteredRecoveryBundle({ ...common, maxBytes }));
  const receipt = ({ path, changed }: { path: string; changed: boolean }) =>
    Object.freeze({ path, changed });
  return Object.freeze({
    publication,
    payloads: Object.freeze({
      local: receipt(current.files.local),
      shared: receipt(current.files.shared),
      executions: receipt(current.files.executions),
      actions: receipt(current.files.actions),
      actionArchive: receipt(actionArchive),
      runArchive: receipt(runArchive),
      currentAssets: receipt(currentAssets),
      runAssets: receipt(runAssets),
    }),
    contents: reopened.contents,
  });
}
