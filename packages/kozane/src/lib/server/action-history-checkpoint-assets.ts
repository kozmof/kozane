/** Derive canonical image requirements from saved, registered checkpoint files. */
import * as fs from "node:fs/promises";
import { resolve, join } from "node:path";
import { paths, readEntry, sameFile } from "./recovery-payload-files.js";
import { parseAssetManifest } from "@kozane/core";
import {
  describeActionHistoryCheckpointAssets,
  parseLocalRecoveryIdentity,
  rememberRecoveryAssetCheckpoint,
  readRecoveryAssetCheckpoint,
  type RecoveryAssetCheckpoint,
  readLocalRecoveryCheckpoint,
  readSharedRecoveryCheckpoint,
  readSharedRecoveryExecutionCheckpoint,
  readSharedRecoveryActionCheckpoint,
  type ActionHistoryCheckpointDescriptors,
} from "@kozane/core/recovery";
import { withReadTx } from "@kozane/core/database";
import { loadRegisteredActionHistoryCheckpointPayloads } from "./action-history-checkpoint-payloads.js";
import { saveRegisteredRecoveryAssetPayload } from "./recovery-asset-payload.js";
import {
  reserveRegisteredRecoveryCheckpointImages,
  retainRegisteredRecoveryCheckpointImages,
} from "./recovery-checkpoint-images.js";

/** Own the catalog before loading sources. Registration, image reads and retention remain separate. */
export async function describeRegisteredActionHistoryCheckpointAssets(
  options: Parameters<typeof loadRegisteredActionHistoryCheckpointPayloads>[0],
  catalog: unknown,
) {
  const available = parseAssetManifest(catalog);
  const loaded = await loadRegisteredActionHistoryCheckpointPayloads(options);
  return describeActionHistoryCheckpointAssets(
    {
      localSnapshot: loaded.payloads.local,
      sharedHistory: loaded.payloads.shared,
      executions: loaded.payloads.executions,
      actions: loaded.payloads.actions,
      checkpoints: loaded.checkpoints,
    },
    available,
  );
}

type SaveOptions = Omit<Parameters<typeof saveRegisteredRecoveryAssetPayload>[0], "input"> & {
  readonly executionMaxBytes: number;
  readonly actionMaxBytes: number;
  readonly assetMaxBytes: number;
};

type SavedAssets = Awaited<ReturnType<typeof saveRegisteredRecoveryAssetPayload>> & {
  readonly registrationChanged: boolean;
};
type ReservedAssets = Readonly<{
  saved: SavedAssets;
  reservation: Awaited<ReturnType<typeof reserveRegisteredRecoveryCheckpointImages>>;
}>;
type RetainedAssets = ReservedAssets &
  Readonly<{
    retention: Awaited<ReturnType<typeof retainRegisteredRecoveryCheckpointImages>>;
  }>;

/** Register and save the derived manifest. Prior image owners remain unchanged on failure and retry. */
export function saveActionHistoryCheckpointAssets(options: SaveOptions, catalog: unknown) {
  return saveAssets(options, catalog, "save");
}
/** Save the manifest and commit image protection before the caller releases any earlier owner. */
export function reserveActionHistoryCheckpointAssets(options: SaveOptions, catalog: unknown) {
  return saveAssets(options, catalog, "reserve");
}
/** Save, commit pending protection and verify physical image bytes before completing retention. */
export function retainActionHistoryCheckpointAssets(options: SaveOptions, catalog: unknown) {
  return saveAssets(options, catalog, "retain");
}
function saveAssets(options: SaveOptions, catalog: unknown, mode: "save"): Promise<SavedAssets>;
function saveAssets(
  options: SaveOptions,
  catalog: unknown,
  mode: "reserve",
): Promise<ReservedAssets>;
function saveAssets(
  options: SaveOptions,
  catalog: unknown,
  mode: "retain",
): Promise<RetainedAssets>;
async function saveAssets(
  options: SaveOptions,
  catalog: unknown,
  mode: "save" | "reserve" | "retain",
): Promise<SavedAssets | ReservedAssets | RetainedAssets> {
  const {
    root,
    db,
    expected,
    createValidationDatabase,
    localMaxBytes,
    sharedMaxBytes,
    executionMaxBytes,
    actionMaxBytes,
    assetMaxBytes,
  } = options;
  if (typeof root !== "string" || !root || root.includes("\0"))
    throw Error("Asset workflow requires a workspace root");
  if (typeof createValidationDatabase !== "function")
    throw Error("Asset workflow requires a validation database factory");
  const owned = Object.freeze({
    root: resolve(root),
    db,
    expected: parseLocalRecoveryIdentity(expected),
    createValidationDatabase,
    localMaxBytes,
    sharedMaxBytes,
    executionMaxBytes,
    actionMaxBytes,
  });
  for (const limit of [
    localMaxBytes,
    sharedMaxBytes,
    executionMaxBytes,
    actionMaxBytes,
    assetMaxBytes,
  ])
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw Error("Asset workflow limits must be positive safe integers");
  const available = parseAssetManifest(catalog);
  const roles = [
    { kind: "local", area: "checkpoints" },
    { kind: "shared", area: "shared-history" },
    { kind: "executions", area: "executions" },
    { kind: "actions", area: "actions" },
  ] as const;
  const directories = [
    owned.root,
    join(owned.root, ".kozane"),
    join(owned.root, ".kozane/recovery"),
    ...roles.map(({ area }) => join(owned.root, ".kozane/recovery", area)),
    join(owned.root, ".kozane/recovery/asset-manifests"),
  ];
  const known = new Map<string, { dev: bigint; ino: bigint }>();
  const files = new Map<string, NonNullable<Awaited<ReturnType<typeof readEntry>>["identity"]>>();
  let sourceCheckpoints: ActionHistoryCheckpointDescriptors | undefined;
  let assetCheckpoint: RecoveryAssetCheckpoint | undefined;
  const check = async () => {
    for (const path of directories) {
      let stat;
      try {
        stat = await fs.lstat(path, { bigint: true });
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT" &&
          path !== owned.root &&
          !known.has(path)
        )
          continue;
        throw error;
      }
      const previous = known.get(path);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (previous && (previous.dev !== stat.dev || previous.ino !== stat.ino))
      )
        throw Error("Checkpoint asset workspace or directory changed");
      known.set(path, stat);
    }
    for (const [path, previous] of files) {
      const current = await fs.lstat(path, { bigint: true });
      if (!current.isFile() || !sameFile(current, previous))
        throw Error("Checkpoint asset source file changed");
    }
    if (sourceCheckpoints) {
      const expected = sourceCheckpoints;
      const { schemaId: _, ...key } = owned.expected;
      await withReadTx(owned.db, async (tx) => {
        const local = await readLocalRecoveryCheckpoint(tx, key);
        if (JSON.stringify(local) !== JSON.stringify(expected.local))
          throw Error("Checkpoint asset source catalogs changed");
        for (const [read, wanted] of [
          [readSharedRecoveryCheckpoint, expected.shared],
          [readSharedRecoveryExecutionCheckpoint, expected.executions],
          [readSharedRecoveryActionCheckpoint, expected.actions],
        ] as const) {
          const current = await read(tx, key);
          if (
            !current ||
            JSON.stringify(current.localCheckpoint) !== JSON.stringify(expected.local) ||
            JSON.stringify(current.checkpoint) !== JSON.stringify(wanted)
          )
            throw Error("Checkpoint asset source catalogs changed");
        }
        if (
          assetCheckpoint &&
          JSON.stringify(await readRecoveryAssetCheckpoint(tx, key)) !==
            JSON.stringify(assetCheckpoint)
        )
          throw Error("Checkpoint asset catalog changed");
      });
    }
  };
  const factory = async () => {
    await check();
    const validation = await owned.createValidationDatabase();
    await check();
    return validation;
  };
  await check();
  const loaded = await loadRegisteredActionHistoryCheckpointPayloads({
    root: owned.root,
    db: owned.db,
    expected: owned.expected,
    createValidationDatabase: factory,
    limits: {
      local: localMaxBytes,
      shared: sharedMaxBytes,
      executions: executionMaxBytes,
      actions: actionMaxBytes,
    },
  });
  sourceCheckpoints = loaded.checkpoints;
  for (const { kind, area } of roles) {
    const path = paths(
      join(owned.root, ".kozane/recovery", area),
      loaded.checkpoints[kind],
    ).published;
    const read = await readEntry(path, loaded.checkpoints[kind]);
    if (read.evidence !== "matching-content" || !read.identity)
      throw Error("Checkpoint asset source file changed");
    files.set(path, read.identity);
  }
  const assets = await describeActionHistoryCheckpointAssets(
    {
      localSnapshot: loaded.payloads.local,
      sharedHistory: loaded.payloads.shared,
      executions: loaded.payloads.executions,
      actions: loaded.payloads.actions,
      checkpoints: loaded.checkpoints,
    },
    available,
  );
  await check();
  if (assets.checkpoint.byteLength > assetMaxBytes)
    throw Error("Derived asset payload exceeds its limit");
  const registered = await rememberRecoveryAssetCheckpoint(owned.db, assets.checkpoint);
  assetCheckpoint = assets.checkpoint;
  await check();
  const saved = await saveRegisteredRecoveryAssetPayload({
    ...owned,
    createValidationDatabase: factory,
    input: assets.payload,
  });
  const manifest = await readEntry(saved.path, saved.checkpoint);
  if (manifest.evidence !== "matching-content" || !manifest.identity)
    throw Error("Checkpoint asset manifest changed");
  files.set(saved.path, manifest.identity);
  await check();
  const result = Object.freeze({ ...saved, registrationChanged: registered.changed });
  if (mode === "save") return result;
  const protectionOptions = {
    ...owned,
    assetMaxBytes,
    createValidationDatabase: factory,
  };
  const reservation = await reserveRegisteredRecoveryCheckpointImages(protectionOptions);
  await check();
  if (mode === "retain") {
    const retention = await retainRegisteredRecoveryCheckpointImages(protectionOptions);
    await check();
    return Object.freeze({ saved: result, reservation, retention });
  }
  return Object.freeze({ saved: result, reservation });
}
