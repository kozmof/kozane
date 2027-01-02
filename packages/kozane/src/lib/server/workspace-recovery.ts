/** Managed file binding for production initialization and complete recovery bundle publication. */
import { lstat } from "node:fs/promises";
import { parseAssetManifest, type AssetManifest } from "@kozane/core";
import { prepareInput } from "@kozane/core/services";
import type { ActionWorkspaceIdentity } from "@kozane/core/actions";
import {
  stageActionWorkspaceInitialization,
  repairActionWorkspaceInitialization,
  prepareActionWorkspaceBaseline,
  activateActionWorkspaceBaseline,
  describeActionWorkspaceRecoveryBundle,
  rememberActionHistoryCheckpoint,
  rememberSharedRecoveryActionArchiveCheckpoint,
  rememberSharedRecoveryRunArchiveCheckpoint,
  rememberRecoveryAssetCheckpoint,
  rememberRunArchiveAssetCheckpoint,
  type ActionWorkspaceInitialization,
  type ActionWorkspaceTransition,
} from "@kozane/core/recovery";
import type { DB } from "../../db/database.js";
import { serviceWorkspaceFile, type ServiceWorkspaceFile } from "../../db/service-action-host.js";
import { workspaceLinkError } from "./workspace-links.js";
import { readRecoveryImageBytes } from "./recovery-image-files.js";
import { inspectRetainedImageEvidence } from "./image-upload-evidence.js";
import { saveRegisteredActionHistoryRecoveryBundle } from "./action-history-recovery-bundle.js";

async function assertWorkspace(db: DB, expected?: ServiceWorkspaceFile) {
  const file = serviceWorkspaceFile(db);
  if (
    !file ||
    (expected &&
      (file.path !== expected.path ||
        file.fileIdentity.dev !== expected.fileIdentity.dev ||
        file.fileIdentity.ino !== expected.fileIdentity.ino ||
        file.fileIdentity.birthtimeNs !== expected.fileIdentity.birthtimeNs))
  )
    throw Error("Workspace recovery requires the same managed database file");
  for (const [path, identity, directory] of [
    [file.root, file.rootIdentity, true],
    [file.managed, file.managedIdentity, true],
    [file.path, file.fileIdentity, false],
  ] as const) {
    const observed = await lstat(path, { bigint: true });
    if (observed.isSymbolicLink()) throw workspaceLinkError(path, directory);
    if (
      (directory ? !observed.isDirectory() : !observed.isFile()) ||
      observed.dev !== identity.dev ||
      observed.ino !== identity.ino ||
      observed.birthtimeNs !== identity.birthtimeNs
    )
      throw Error("Workspace recovery file identity changed");
  }
  return file;
}
export { assertWorkspace as assertManagedWorkspaceFile };
/** Trusted identity and image catalog must already be established by the host. Matching steps resume. */
export async function initializeManagedActionWorkspace(options: {
  readonly db: DB;
  readonly initialization: ActionWorkspaceInitialization;
  readonly catalog: AssetManifest;
  readonly createValidationDatabase: () => Promise<DB>;
}) {
  const { db, createValidationDatabase } = options,
    initialization = {
      ...options.initialization,
      identity: { ...options.initialization.identity },
    },
    catalog = parseAssetManifest(options.catalog);
  if (typeof createValidationDatabase !== "function")
    throw Error("Workspace initialization requires a validation database factory");
  const file = await assertWorkspace(db);
  const staged = await stageActionWorkspaceInitialization(db, initialization, catalog);
  await assertWorkspace(db, file);
  if (initialization.repair) await repairActionWorkspaceInitialization(db, staged.request);
  return completeManagedWorkspaceTransition({
    db,
    request: staged.request,
    catalog,
    createValidationDatabase,
  });
}

/** Finish an already reserved initialization or epoch change against its exact managed files. */
export async function completeManagedWorkspaceTransition(options: {
  readonly db: DB;
  readonly request: ActionWorkspaceTransition;
  readonly catalog: AssetManifest;
  readonly createValidationDatabase: () => Promise<DB>;
}) {
  const { db, createValidationDatabase } = options;
  const request = prepareInput(options.request) as unknown as ActionWorkspaceTransition;
  const catalog = parseAssetManifest(options.catalog);
  if (typeof createValidationDatabase !== "function")
    throw Error("Workspace transition requires a validation database factory");
  const file = await assertWorkspace(db),
    entries = new Map(catalog.entries.map((entry) => [entry.name, entry]));
  const readAsset = async (name: string) => {
    await assertWorkspace(db, file);
    const value = entries.get(name);
    if (!value) throw Error("Workspace baseline image is outside its trusted catalog");
    const record = {
      filename: name.slice(".kozane/assets/images/".length),
      byteLength: value.byteLength,
      sha256: value.sha256,
    };
    const before = await inspectRetainedImageEvidence(file.root, record);
    if (before.published !== "matching-content" || before.temporary !== "absent")
      throw Error("Workspace baseline image needs review");
    const bytes = await readRecoveryImageBytes(file.root, value),
      after = await inspectRetainedImageEvidence(file.root, record);
    if (after.published !== "matching-content" || after.temporary !== "absent")
      throw Error("Workspace baseline image changed during validation");
    await assertWorkspace(db, file);
    return bytes;
  };
  await prepareActionWorkspaceBaseline(
    db,
    request,
    async () => {
      await assertWorkspace(db, file);
      return createValidationDatabase();
    },
    catalog,
    readAsset,
  );
  await assertWorkspace(db, file);
  return activateActionWorkspaceBaseline(db, request, readAsset);
}

type Prepared = Awaited<ReturnType<typeof describeActionWorkspaceRecoveryBundle>>;
export interface ManagedWorkspaceRecoveryBundle {
  readonly root: string;
  readonly contents: Prepared;
}
const preparedFiles = new WeakMap<ManagedWorkspaceRecoveryBundle, ServiceWorkspaceFile>();
/** Preserve this immutable plan through publication retries. Capture all source content before any writes. */
export async function prepareManagedWorkspaceRecoveryBundle(options: {
  readonly db: DB;
  readonly identity: ActionWorkspaceIdentity;
  readonly checkpointId: string;
  readonly catalog: AssetManifest;
}): Promise<ManagedWorkspaceRecoveryBundle> {
  const db = options.db,
    identity = { ...options.identity },
    checkpointId = options.checkpointId,
    catalog = parseAssetManifest(options.catalog);
  const file = await assertWorkspace(db),
    contents = await describeActionWorkspaceRecoveryBundle(db, identity, checkpointId, catalog);
  await assertWorkspace(db, file);
  const prepared = Object.freeze({ root: file.root, contents });
  preparedFiles.set(prepared, file);
  return prepared;
}
/** Reuse the captured plan rather than recapturing local metadata changed by publication itself. */
export async function publishManagedWorkspaceRecoveryBundle(
  db: DB,
  prepared: ManagedWorkspaceRecoveryBundle,
  createValidationDatabase: () => Promise<DB>,
) {
  const file = preparedFiles.get(prepared);
  if (!file || typeof createValidationDatabase !== "function")
    throw Error(
      "Workspace publication requires a trusted captured bundle plan and validation factory",
    );
  const source = prepared.contents,
    cp = source.sources.checkpoints;
  await assertWorkspace(db, file);
  await rememberActionHistoryCheckpoint(db, cp);
  await rememberSharedRecoveryActionArchiveCheckpoint(db, source.captured.actionArchive.checkpoint);
  await rememberSharedRecoveryRunArchiveCheckpoint(db, source.captured.runArchive.checkpoint);
  await rememberRecoveryAssetCheckpoint(db, source.assets.currentAssets.checkpoint);
  await rememberRunArchiveAssetCheckpoint(db, source.assets.runAssets.checkpoint);
  await assertWorkspace(db, file);
  const saved = await saveRegisteredActionHistoryRecoveryBundle({
    root: file.root,
    db,
    expected: cp.local.identity,
    checkpoint: source.bundle.checkpoint,
    input: source.bundle.index,
    contents: source.contents,
    maxBytes: source.bundle.checkpoint.byteLength,
    localMaxBytes: cp.local.byteLength,
    sharedMaxBytes: cp.shared.byteLength,
    executionMaxBytes: cp.executions.byteLength,
    actionMaxBytes: cp.actions.byteLength,
    actionArchiveMaxBytes: source.captured.actionArchive.checkpoint.byteLength,
    runArchiveMaxBytes: source.captured.runArchive.checkpoint.byteLength,
    assetMaxBytes: source.assets.currentAssets.checkpoint.byteLength,
    runAssetMaxBytes: source.assets.runAssets.checkpoint.byteLength,
    createValidationDatabase: async () => {
      await assertWorkspace(db, file);
      return createValidationDatabase();
    },
  });
  await assertWorkspace(db, file);
  return saved;
}
