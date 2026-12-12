/** Restore a staged bundle's canonical ledger while its artifacts and images remain verified. */
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  installRecoveryActionHistory,
  installRecoveryMaterialization,
  verifyRecoveryActivation,
  blockRecoveryWrites,
  activateRecoveryEpoch,
  readRecoveryEpochActivation,
  parseLocalRecoveryIdentity,
  type RecoveryActionHistoryOptions,
} from "@kozane/core/recovery";
import type { DB } from "@kozane/core/database";
import { recoveryBundleContext } from "./recovery-bundle.js";
import {
  loadStagedRecoveryBundle,
  type StagedRecoveryBundleOptions,
} from "./staged-recovery-bundle.js";
import { verifyRetainedImageManifestInTx } from "./image-manifest-retention.js";
import { paths, readEntry, sameFile } from "./recovery-payload-files.js";

export class RecoveryActionHistoryInstallationError extends Error {
  override readonly name = "RecoveryActionHistoryInstallationError";
}
/** This reads destination artifacts only and does not activate the destination or install selections. */
export function installStagedRecoveryActionHistory(options: StagedRecoveryBundleOptions) {
  return install(options, installRecoveryActionHistory);
}
/** Persist initial bookkeeping from destination artifacts without activating the workspace. */
export function installStagedRecoveryMaterialization(options: StagedRecoveryBundleOptions) {
  return install(options, (db, _factory, request) => installRecoveryMaterialization(db, request));
}
/** Verify current activation prerequisites and physical artifacts without activating writes. */
export function verifyStagedRecoveryActivation(options: StagedRecoveryBundleOptions) {
  return install(options, (db, _factory, request) => verifyRecoveryActivation(db, request));
}
/** Verify the staged destination and persist its write block without activating an epoch. */
export function blockStagedRecoveryWrites(options: StagedRecoveryBundleOptions) {
  return install(options, (db, _factory, request) => blockRecoveryWrites(db, request));
}
/** Activate verified staged recovery only for canonical captured writes. */
export function activateStagedRecoveryEpoch(options: StagedRecoveryBundleOptions) {
  return install(options, (db, _factory, request) => activateRecoveryEpoch(db, request));
}
/** Resume the separately committed history, bookkeeping, block and activation phases from destination artifacts. */
export function activateStagedRecoveryDestination(options: StagedRecoveryBundleOptions) {
  return install(options, async (db, factory, request) => {
    if (await readRecoveryEpochActivation(db)) {
      const activation = await activateRecoveryEpoch(db, request);
      return Object.freeze({
        activation,
        historyChanged: false,
        materializationChanged: false,
        writeBlockChanged: false,
        activationChanged: activation.changed,
        changed: activation.changed,
      });
    }
    const history = await installRecoveryActionHistory(db, factory, request);
    const materialization = await installRecoveryMaterialization(db, request);
    const block = await blockRecoveryWrites(db, request);
    const activation = await activateRecoveryEpoch(db, request);
    return Object.freeze({
      activation,
      historyChanged: history.changed,
      materializationChanged: materialization.changed,
      writeBlockChanged: block.changed,
      activationChanged: activation.changed,
      changed: history.changed || materialization.changed || block.changed || activation.changed,
    });
  });
}
async function install<T>(
  options: StagedRecoveryBundleOptions,
  operation: (
    db: DB,
    factory: () => Promise<DB>,
    request: RecoveryActionHistoryOptions,
  ) => Promise<T>,
) {
  const owned = recoveryBundleContext(options),
    mode = options.mode,
    maxBytes = options.maxBytes,
    destinationExpected = parseLocalRecoveryIdentity(options.destinationExpected);
  if (mode !== "complete" && mode !== "shared-only")
    throw new RecoveryActionHistoryInstallationError(
      "History installation requires an explicit staging mode",
    );
  if (typeof owned.root !== "string" || !owned.root || owned.root.includes("\0"))
    throw new RecoveryActionHistoryInstallationError(
      "History installation requires a workspace root",
    );
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || owned.checkpoint.byteLength > maxBytes)
    throw new RecoveryActionHistoryInstallationError(
      "Bundle index exceeds its positive safe read limit",
    );
  if (typeof owned.createValidationDatabase !== "function")
    throw new RecoveryActionHistoryInstallationError(
      "History installation requires a validation database factory",
    );
  const root = resolve(owned.root),
    known = new Map<string, { dev: bigint; ino: bigint }>(),
    parents = [
      root,
      join(root, ".kozane"),
      join(root, ".kozane", "recovery"),
      join(root, ".kozane", "recovery", "staged-bundles"),
      join(root, ".kozane", "assets"),
      join(root, ".kozane", "assets", "images"),
    ];
  const assertDirectories = async () => {
    for (const path of parents) {
      let stat;
      try {
        stat = await fs.lstat(path, { bigint: true });
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT" &&
          path !== root &&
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
        throw new RecoveryActionHistoryInstallationError(
          "History installation workspace or directory changed",
        );
      known.set(path, { dev: stat.dev, ino: stat.ino });
    }
  };
  const cp = owned.checkpoint.runAssetCheckpoint,
    runs = cp.binding.checkpoint,
    archive = runs.checkpoint,
    actions = archive.checkpoint,
    executions = actions.checkpoint,
    descriptors = [
      cp.binding.localCheckpoint,
      executions.checkpoint,
      executions,
      actions,
      archive,
      runs,
      cp.assetCheckpoint,
      cp,
      owned.checkpoint,
    ],
    files = new Map<string, NonNullable<Awaited<ReturnType<typeof readEntry>>["identity"]>>();
  const assertFiles = async () => {
    await assertDirectories();
    for (const [path, before] of files) {
      const current = await fs.lstat(path, { bigint: true });
      if (!current.isFile() || !sameFile(current, before))
        throw new RecoveryActionHistoryInstallationError(
          "Staged history artifact identity changed",
        );
    }
  };
  await assertDirectories();
  for (const descriptor of descriptors) {
    const path = paths(join(root, ".kozane", "recovery", "staged-bundles"), descriptor).published,
      file = await readEntry(path, descriptor);
    if (file.evidence !== "matching-content" || !file.identity)
      throw new RecoveryActionHistoryInstallationError(
        "Staged history artifact is incomplete or changed",
      );
    files.set(path, file.identity);
  }
  const createValidationDatabase = async () => {
    await assertFiles();
    const db = await owned.createValidationDatabase();
    if (db === owned.db)
      throw new RecoveryActionHistoryInstallationError(
        "History validation requires a separate empty database",
      );
    await assertFiles();
    return db;
  };
  const bundle = await loadStagedRecoveryBundle({
    ...owned,
    root,
    mode,
    maxBytes,
    destinationExpected,
    createValidationDatabase,
  });
  await assertFiles();
  const result = await operation(owned.db, createValidationDatabase, {
    index: bundle.index,
    checkpoint: owned.checkpoint,
    expected: owned.expected,
    destinationExpected,
    mode,
    contents: bundle.contents,
    verify: async (tx) => {
      await assertFiles();
      const protection = await verifyRetainedImageManifestInTx(tx, root, bundle.owner);
      if (JSON.stringify(protection.manifest) !== JSON.stringify(bundle.index.manifest))
        throw new RecoveryActionHistoryInstallationError(
          "Staged history image requirements changed",
        );
      for (const descriptor of descriptors) {
        const path = paths(
            join(root, ".kozane", "recovery", "staged-bundles"),
            descriptor,
          ).published,
          file = await readEntry(path, descriptor);
        if (
          file.evidence !== "matching-content" ||
          !file.identity ||
          !sameFile(file.identity, files.get(path)!)
        )
          throw new RecoveryActionHistoryInstallationError(
            "Staged history artifact changed before commit",
          );
      }
      await assertFiles();
    },
  });
  await assertFiles();
  return result;
}
