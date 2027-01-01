/** Publish and reopen the per-run asset manifests that both suites verify. */
import { afterEach, beforeEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import * as recovery from "@kozane/core/recovery";
import { runArchiveAssetFixture } from "./run-archive-assets.js";
import { openDb } from "../db/client.js";
import {
  createRecoveryValidationFactory,
  recoveryTestTimeouts,
} from "./recovery-validation-database.js";
import { recoveryWorkspace } from "./recovery-workspace.js";
import { identity } from "./retained-recovery-assets.js";
import * as localLoader from "../lib/server/local-recovery-payload.js";
import * as sharedLoader from "../lib/server/shared-recovery-payload.js";
import * as executionLoader from "../lib/server/shared-recovery-execution-payload.js";
import * as actionLoader from "../lib/server/shared-recovery-action-payload.js";
import * as runLoader from "../lib/server/shared-recovery-run-archive-payload.js";
import * as archiveLoader from "../lib/server/shared-recovery-action-archive-payload.js";
import * as assetLoader from "../lib/server/recovery-asset-payload.js";
import {
  saveRegisteredRunArchiveAssetPayload,
  loadRegisteredRunArchiveAssetPayload,
  inspectRegisteredRunArchiveAssetPayload,
} from "../lib/server/run-archive-asset-payload.js";

// Set the limits before the hooks below are registered. They also cover the importing suite.
vi.setConfig(recoveryTestTimeouts);
export let root: string;
export let db: Awaited<ReturnType<typeof factory>>;
export let source: Awaited<ReturnType<typeof runArchiveAssetFixture>>;
export let assets: Awaited<ReturnType<typeof recovery.describeRunArchiveAssets>>;
const key = {
  workspaceId: identity.workspaceId,
  deviceId: identity.deviceId,
  epochId: identity.epochId,
  checkpointId: identity.checkpointId,
};
const validationDatabases: Awaited<ReturnType<typeof openDb>>[] = [];
const closeValidationDatabases = () => {
  for (const opened of validationDatabases.splice(0)) opened.close();
};
const openValidationDb = createRecoveryValidationFactory();
export const factory = async () => {
  const opened = await openValidationDb();
  validationDatabases.push(opened);
  return opened.db;
};
export const directory = () => join(root, ".kozane", "recovery", "run-asset-manifests");
export const published = () => join(directory(), `${assets.checkpoint.sha256}.json`);
export const temporary = () => join(directory(), `.pending-${assets.checkpoint.sha256}.json`);
export const bytes = () => Buffer.from(JSON.stringify(assets.payload));
export const sourceNames = [
  "local",
  "shared",
  "executions",
  "originals",
  "runs",
  "archive",
  "current",
] as const;
type Source = (typeof sourceNames)[number];
export const tables = {
  assets: "local_recovery_run_assets",
  runs: "local_recovery_run_archives",
  archive: "local_recovery_action_archives",
  current: "local_recovery_assets",
  originals: "local_recovery_actions",
  executions: "local_recovery_executions",
  shared: "local_recovery_shared_history",
  local: "local_recovery_checkpoint",
} as const;
export function checkpoints() {
  const runs = assets.checkpoint.binding.checkpoint,
    archive = runs.checkpoint,
    originals = archive.checkpoint,
    executions = originals.checkpoint;
  return {
    assets: assets.checkpoint,
    runs,
    archive,
    originals,
    executions,
    shared: executions.checkpoint,
    local: assets.checkpoint.binding.localCheckpoint,
    current: assets.checkpoint.assetCheckpoint,
  };
}
const sourceDescriptor = (name: Source) => checkpoints()[name];
const sourceArea = (name: Source) =>
  name === "local"
    ? "checkpoints"
    : name === "shared"
      ? "shared-history"
      : name === "originals"
        ? "actions"
        : name === "runs"
          ? "run-archives"
          : name === "archive"
            ? "action-archives"
            : name === "current"
              ? "asset-manifests"
              : "executions";
const sourceDirectory = (name: Source) => join(root, ".kozane", "recovery", sourceArea(name));
export const sourcePath = (name: Source) =>
  join(sourceDirectory(name), `${sourceDescriptor(name).sha256}.json`);
export const sourceTemporary = (name: Source) =>
  join(sourceDirectory(name), `.pending-${sourceDescriptor(name).sha256}.json`);
export const options = () => ({
  root,
  db,
  expected: identity,
  localMaxBytes: sourceDescriptor("local").byteLength,
  sharedMaxBytes: sourceDescriptor("shared").byteLength,
  executionMaxBytes: sourceDescriptor("executions").byteLength,
  actionMaxBytes: sourceDescriptor("originals").byteLength,
  actionArchiveMaxBytes: sourceDescriptor("archive").byteLength,
  runArchiveMaxBytes: sourceDescriptor("runs").byteLength,
  assetMaxBytes: sourceDescriptor("current").byteLength,
  maxBytes: assets.checkpoint.byteLength,
  createValidationDatabase: factory,
});
export const save = () =>
  saveRegisteredRunArchiveAssetPayload({ ...options(), input: assets.payload });
export const load = () => loadRegisteredRunArchiveAssetPayload(options());
export const inspect = () => inspectRegisteredRunArchiveAssetPayload(root, db, key);
export const catalog = async () =>
  Promise.all(
    Object.values(tables).map((table) =>
      db.values(sql.raw(`SELECT descriptor,CAST(created_at AS TEXT) FROM ${table}`)),
    ),
  );
export async function saveSources() {
  const ctx = options();
  await localLoader.saveRegisteredLocalRecoveryPayload({ ...ctx, input: source.localSnapshot });
  await sharedLoader.saveRegisteredSharedRecoveryPayload({ ...ctx, input: source.sharedHistory });
  await executionLoader.saveRegisteredSharedRecoveryExecutionPayload({
    ...ctx,
    input: source.executions,
  });
  await actionLoader.saveRegisteredSharedRecoveryActionPayload({
    ...ctx,
    input: source.originalActions,
  });
  await archiveLoader.saveRegisteredSharedRecoveryActionArchivePayload({
    ...ctx,
    input: source.actionArchive,
  });
  await runLoader.saveRegisteredSharedRecoveryRunArchivePayload({
    ...ctx,
    input: source.runArchive,
  });
  await assetLoader.saveRegisteredRecoveryAssetPayload({
    root,
    db,
    expected: identity,
    localMaxBytes: ctx.localMaxBytes,
    sharedMaxBytes: ctx.sharedMaxBytes,
    createValidationDatabase: factory,
    input: source.currentAssets,
  });
}
// Publish the seven sources once. Each case changes its own copy of the files and database.
const prepareWorkspace = recoveryWorkspace("kozane-run-assets-payload-", async (...workspace) => {
  [root, db] = workspace;
  source = await runArchiveAssetFixture();
  assets = await recovery.describeRunArchiveAssets(source);
  await registerSources();
  await saveSources();
  closeValidationDatabases();
  return { source, assets };
});
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  ({ root, db, source, assets } = await prepareWorkspace());
});
export async function registerSources() {
  const cp = checkpoints();
  await recovery.rememberLocalRecoveryCheckpoint(db, cp.local);
  await recovery.rememberSharedRecoveryCheckpoint(db, cp.shared);
  await recovery.rememberSharedRecoveryExecutionCheckpoint(db, cp.executions);
  await recovery.rememberSharedRecoveryActionCheckpoint(db, cp.originals);
  await recovery.rememberSharedRecoveryActionArchiveCheckpoint(db, cp.archive);
  await recovery.rememberSharedRecoveryRunArchiveCheckpoint(db, cp.runs);
  await recovery.rememberRecoveryAssetCheckpoint(db, cp.current);
  await recovery.rememberRunArchiveAssetCheckpoint(db, cp.assets);
}
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  closeValidationDatabases();
});
export function descriptor(payload: recovery.RunArchiveAssetPayload) {
  const data = Buffer.from(JSON.stringify(payload));
  return {
    ...assets.checkpoint,
    binding: payload.binding,
    assetCheckpoint: payload.assetCheckpoint,
    byteLength: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
}

// Imported bindings are read-only, so cases that change the fixture assign through here.
export function replaceAssets(next: typeof assets) {
  assets = next;
}
export function replaceSource(next: typeof source) {
  source = next;
}
