import { recoveryWorkspace } from "./recovery-workspace.js";
import { afterEach, beforeEach, onTestFinished, vi } from "vitest";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import * as recovery from "@kozane/core/recovery";
import { createTestDB } from "./db.js";
import {
  createRecoveryValidationFactory,
  recoveryTestTimeouts,
} from "./recovery-validation-database.js";
import { retainedRecoveryAssetFixture, identity } from "./retained-recovery-assets.js";
import * as localLoader from "../lib/server/local-recovery-payload.js";
import * as sharedLoader from "../lib/server/shared-recovery-payload.js";
import * as executionLoader from "../lib/server/shared-recovery-execution-payload.js";
import * as actionLoader from "../lib/server/shared-recovery-action-payload.js";
import * as retainedLoader from "../lib/server/shared-recovery-retained-payload.js";
import * as assetLoader from "../lib/server/recovery-asset-payload.js";
import {
  saveRegisteredRetainedRecoveryAssetPayload,
  loadRegisteredRetainedRecoveryAssetPayload,
  inspectRegisteredRetainedRecoveryAssetPayload,
} from "../lib/server/retained-recovery-asset-payload.js";
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));
vi.mock("@kozane/core/recovery", async (original) => ({
  ...(await original<typeof import("@kozane/core/recovery")>()),
}));
// Durable file setup and verification also run with V8 coverage in CI.
vi.setConfig(recoveryTestTimeouts);
export let root: string;
export let db: Awaited<ReturnType<typeof createTestDB>>;
export let source: Awaited<ReturnType<typeof retainedRecoveryAssetFixture>>;
export let assets: Awaited<ReturnType<typeof recovery.describeRetainedRecoveryAssets>>;
const key = {
  workspaceId: identity.workspaceId,
  deviceId: identity.deviceId,
  epochId: identity.epochId,
  checkpointId: identity.checkpointId,
};
const openValidationDatabase = createRecoveryValidationFactory();
const preparationDatabases: Awaited<ReturnType<typeof openValidationDatabase>>[] = [];
export const factory = async () => {
  const opened = await openValidationDatabase();
  preparationDatabases.push(opened);
  onTestFinished(opened.close);
  return opened.db;
};
export const directory = () => join(root, ".kozane", "recovery", "retained-asset-manifests");
export const published = () => join(directory(), `${assets.checkpoint.sha256}.json`);
export const temporary = () => join(directory(), `.pending-${assets.checkpoint.sha256}.json`);
export const bytes = () => Buffer.from(JSON.stringify(assets.payload));
export const sourceNames = [
  "local",
  "shared",
  "executions",
  "originals",
  "retained",
  "current",
] as const;
type Source = (typeof sourceNames)[number];
export const tables = {
  assets: "local_recovery_retained_assets",
  retained: "local_recovery_retained_history",
  current: "local_recovery_assets",
  originals: "local_recovery_actions",
  executions: "local_recovery_executions",
  shared: "local_recovery_shared_history",
  local: "local_recovery_checkpoint",
} as const;
export function checkpoints() {
  const retained = assets.checkpoint.binding.checkpoint,
    originals = retained.checkpoint,
    executions = originals.checkpoint;
  return {
    assets: assets.checkpoint,
    retained,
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
        : name === "retained"
          ? "retained-history"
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
  retainedMaxBytes: sourceDescriptor("retained").byteLength,
  assetMaxBytes: sourceDescriptor("current").byteLength,
  maxBytes: assets.checkpoint.byteLength,
  createValidationDatabase: factory,
});
export const save = () =>
  saveRegisteredRetainedRecoveryAssetPayload({ ...options(), input: assets.payload });
export const load = () => loadRegisteredRetainedRecoveryAssetPayload(options());
export const inspect = () => inspectRegisteredRetainedRecoveryAssetPayload(root, db, key);
export const catalog = async () =>
  Promise.all(
    Object.values(tables).map((table) =>
      db.values(sql.raw(`SELECT descriptor,CAST(created_at AS TEXT) FROM ${table}`)),
    ),
  );
async function saveSources() {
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
  await retainedLoader.saveRegisteredSharedRecoveryRetainedPayload({
    ...ctx,
    input: source.retainedHistory,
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
const restore = recoveryWorkspace(
  "kozane-retained-assets-payload-",
  async (directory, database) => {
    root = directory;
    db = database;
    source = await retainedRecoveryAssetFixture();
    assets = await recovery.describeRetainedRecoveryAssets(source);
    const cp = checkpoints();
    await recovery.rememberLocalRecoveryCheckpoint(db, cp.local);
    await recovery.rememberSharedRecoveryCheckpoint(db, cp.shared);
    await recovery.rememberSharedRecoveryExecutionCheckpoint(db, cp.executions);
    await recovery.rememberSharedRecoveryActionCheckpoint(db, cp.originals);
    await recovery.rememberSharedRecoveryRetainedCheckpoint(db, cp.retained);
    await recovery.rememberRecoveryAssetCheckpoint(db, cp.current);
    await recovery.rememberRetainedRecoveryAssetCheckpoint(db, cp.assets);
    await saveSources();
    for (const opened of preparationDatabases.splice(0)) opened.close();
    return { source, assets };
  },
);
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  ({ root, db, source, assets } = await restore());
});
afterEach(() => {
  preparationDatabases.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
export function replaceAssets(value: typeof assets) {
  assets = value;
}
