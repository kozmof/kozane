/** Stage canonical bundle rows, images and artifacts without granting activation authority. */
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseLocalRecoveryIdentity } from "@kozane/core/recovery";
import { withReadTx } from "../../db/database.js";
import { recoveryBundleContext } from "./recovery-bundle.js";
import {
  installRegisteredRecoveryBundleLocalSnapshot,
  installRegisteredRecoveryBundleSharedSnapshot,
  installRegisteredRecoveryBundleSharedOnlySnapshot,
} from "./recovery-bundle-installation.js";
import { installRegisteredRecoveryBundleImages } from "./recovery-image-installation.js";
import {
  retainRegisteredRecoveryBundleInDestination,
  loadStagedRecoveryBundle,
} from "./staged-recovery-bundle.js";
import { paths, observe, readEntry, sameFile } from "./recovery-payload-files.js";
import { requireRecoveryCheckpointImageBindings } from "./recovery-checkpoint-images.js";

export class ActionHistoryRecoveryStagingError extends Error {
  override readonly name = "ActionHistoryRecoveryStagingError";
}
type Options = Parameters<typeof installRegisteredRecoveryBundleImages>[0];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const code = (error: unknown) => (error instanceof Error && "code" in error ? error.code : null);
function own(options: Options) {
  const source = recoveryBundleContext(options),
    { destination, destinationRoot, mode, maxBytes } = options,
    destinationExpected = parseLocalRecoveryIdentity(options.destinationExpected);
  if (mode !== "complete" && mode !== "shared-only")
    throw new ActionHistoryRecoveryStagingError(
      "Recovery staging requires an explicit complete or shared-only mode",
    );
  if (source.db === destination)
    throw new ActionHistoryRecoveryStagingError(
      "Recovery staging requires a separate destination database",
    );
  if (
    [source.root, destinationRoot].some(
      (path) => typeof path !== "string" || !path || path.includes("\0"),
    )
  )
    throw new ActionHistoryRecoveryStagingError(
      "Recovery staging requires explicit workspace roots",
    );
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || source.checkpoint.byteLength > maxBytes)
    throw new ActionHistoryRecoveryStagingError(
      "Bundle index exceeds its positive safe read limit",
    );
  if (typeof source.createValidationDatabase !== "function")
    throw new ActionHistoryRecoveryStagingError(
      "Recovery staging requires a validation database factory",
    );
  const { deviceId: _originDevice, ...origin } = source.expected,
    { deviceId: _receivingDevice, ...receiving } = destinationExpected;
  if (
    !same(origin, receiving) ||
    (mode === "complete" && !same(source.expected, destinationExpected))
  )
    throw new ActionHistoryRecoveryStagingError(
      "Recovery staging destination identity does not match its mode",
    );
  const root = resolve(source.root),
    target = resolve(destinationRoot);
  if (root === target)
    throw new ActionHistoryRecoveryStagingError(
      "Recovery staging requires separate workspace roots",
    );
  return {
    ...source,
    root,
    destination,
    destinationRoot: target,
    destinationExpected,
    mode,
    maxBytes,
  };
}
type Context = ReturnType<typeof own>;
function artifacts(ctx: Context) {
  const assets = ctx.checkpoint.runAssetCheckpoint,
    runs = assets.binding.checkpoint,
    archive = runs.checkpoint,
    actions = archive.checkpoint,
    executions = actions.checkpoint;
  return [
    { area: "checkpoints", checkpoint: assets.binding.localCheckpoint },
    { area: "shared-history", checkpoint: executions.checkpoint },
    { area: "executions", checkpoint: executions },
    { area: "actions", checkpoint: actions },
    { area: "action-archives", checkpoint: archive },
    { area: "run-archives", checkpoint: runs },
    { area: "asset-manifests", checkpoint: assets.assetCheckpoint },
    { area: "run-asset-manifests", checkpoint: assets },
    { area: "bundle-indexes", checkpoint: ctx.checkpoint },
  ] as const;
}
function workspace(root: string, areas: readonly string[]) {
  const known = new Map<string, { dev: bigint; ino: bigint }>(),
    parents = [
      root,
      join(root, ".kozane"),
      join(root, ".kozane", "recovery"),
      join(root, ".kozane", "assets"),
      join(root, ".kozane", "assets", "images"),
      ...areas.map((area) => join(root, ".kozane", "recovery", area)),
    ];
  return async () => {
    for (const path of parents) {
      let stat;
      try {
        stat = await fs.lstat(path, { bigint: true });
      } catch (error) {
        if (code(error) === "ENOENT" && path !== root && !known.has(path)) continue;
        throw error;
      }
      const before = known.get(path);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (before && (before.dev !== stat.dev || before.ino !== stat.ino))
      )
        throw new ActionHistoryRecoveryStagingError(
          "Recovery staging workspace or directory changed",
        );
      known.set(path, { dev: stat.dev, ino: stat.ino });
    }
  };
}

/** Matching complete artifacts are revalidated without the source. Partial attempts keep their durable stages. */
export async function stageRegisteredActionHistoryRecoveryBundle(options: Options) {
  const ctx = own(options),
    assertDestination = workspace(ctx.destinationRoot, ["staged-bundles"]);
  let assertSource: (() => Promise<void>) | undefined;
  const createValidationDatabase = async () => {
    await assertDestination();
    await assertSource?.();
    const db = await ctx.createValidationDatabase();
    if (db === ctx.db || db === ctx.destination)
      throw new ActionHistoryRecoveryStagingError(
        "Recovery staging validation requires a separate empty database",
      );
    await assertDestination();
    await assertSource?.();
    return db;
  };
  const common = { ...ctx, createValidationDatabase },
    destinationOptions = { ...common, db: ctx.destination, root: ctx.destinationRoot };
  await assertDestination();
  const indexPath = paths(
    join(ctx.destinationRoot, ".kozane", "recovery", "staged-bundles"),
    ctx.checkpoint,
  ).published;
  let completed = false;
  try {
    await fs.lstat(indexPath);
    completed = true;
  } catch (error) {
    if (code(error) !== "ENOENT") throw error;
  }
  if (completed) {
    const bundle = await loadStagedRecoveryBundle(destinationOptions);
    await assertDestination();
    return Object.freeze({
      bundle,
      localChanged: false,
      sharedChanged: false,
      imagesChanged: false,
      artifactsChanged: false,
      changed: false,
    });
  }
  assertSource = workspace(
    ctx.root,
    artifacts(ctx).map(({ area }) => area),
  );
  await assertSource();
  const [origin, target] = await Promise.all([
    fs.lstat(ctx.root, { bigint: true }),
    fs.lstat(ctx.destinationRoot, { bigint: true }),
  ]);
  if (origin.dev === target.dev && origin.ino === target.ino)
    throw new ActionHistoryRecoveryStagingError(
      "Recovery staging requires separate workspace roots",
    );
  const sourceFiles = new Map<
      string,
      NonNullable<Awaited<ReturnType<typeof readEntry>>["identity"]>
    >(),
    destinationFiles = new Map<
      string,
      NonNullable<Awaited<ReturnType<typeof readEntry>>["identity"]>
    >();
  for (const { area, checkpoint } of artifacts(ctx)) {
    const file = paths(join(ctx.root, ".kozane", "recovery", area), checkpoint).published,
      observed = await readEntry(file, checkpoint);
    if (observed.evidence !== "matching-content" || !observed.identity)
      throw new ActionHistoryRecoveryStagingError(`Source ${area} is incomplete or changed`);
    sourceFiles.set(file, observed.identity);
    const evidence = await observe(ctx.destinationRoot, checkpoint, "staged-bundles");
    if (
      evidence.temporary !== "absent" ||
      !["absent", "matching-content"].includes(evidence.published)
    )
      throw new ActionHistoryRecoveryStagingError("Destination staged artifact needs review");
    if (evidence.published === "matching-content") {
      const path = paths(
          join(ctx.destinationRoot, ".kozane", "recovery", "staged-bundles"),
          checkpoint,
        ).published,
        existing = await readEntry(path, checkpoint);
      if (existing.evidence !== "matching-content" || !existing.identity)
        throw new ActionHistoryRecoveryStagingError(
          "Destination staged artifact changed during preflight",
        );
      destinationFiles.set(path, existing.identity);
    }
  }
  const ready = async () => {
    await assertDestination();
    await assertSource!();
    await withReadTx(ctx.db, (tx) => requireRecoveryCheckpointImageBindings(tx, ctx.bindings));
    for (const [path, before] of [...sourceFiles, ...destinationFiles]) {
      const current = await fs.lstat(path, { bigint: true });
      if (!current.isFile() || !sameFile(current, before))
        throw new ActionHistoryRecoveryStagingError("Recovery staging artifact identity changed");
    }
  };
  const step = async <T>(work: () => Promise<T>) => {
    await ready();
    const result = await work();
    await ready();
    return result;
  };
  let localChanged = false,
    sharedChanged = false;
  if (ctx.mode === "complete") {
    localChanged = (await step(() => installRegisteredRecoveryBundleLocalSnapshot(common))).changed;
    sharedChanged = (await step(() => installRegisteredRecoveryBundleSharedSnapshot(common)))
      .changed;
  } else {
    sharedChanged = (await step(() => installRegisteredRecoveryBundleSharedOnlySnapshot(common)))
      .changed;
  }
  const images = await step(() => installRegisteredRecoveryBundleImages(common));
  const retained = await step(() => retainRegisteredRecoveryBundleInDestination(common));
  for (const { checkpoint } of artifacts(ctx)) {
    const path = paths(
        join(ctx.destinationRoot, ".kozane", "recovery", "staged-bundles"),
        checkpoint,
      ).published,
      file = await readEntry(path, checkpoint);
    if (file.evidence !== "matching-content" || !file.identity)
      throw new ActionHistoryRecoveryStagingError(
        "Destination staged artifact changed after retention",
      );
    const earlier = destinationFiles.get(path);
    if (earlier && !sameFile(earlier, file.identity))
      throw new ActionHistoryRecoveryStagingError("Destination staged artifact identity changed");
    destinationFiles.set(path, file.identity);
  }
  const bundle = await step(() => loadStagedRecoveryBundle(destinationOptions));
  return Object.freeze({
    bundle,
    localChanged,
    sharedChanged,
    imagesChanged: images.changed,
    artifactsChanged: retained.changed,
    changed: localChanged || sharedChanged || images.changed || retained.changed,
  });
}
