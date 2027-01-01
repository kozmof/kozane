/** Publish and reopen the recovery bundle index that both suites verify. */
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import * as recovery from "@kozane/core/recovery";
import { migrateNodeDatabase } from "../db/tx.js";
import { runArchiveAssetFixture } from "./run-archive-assets.js";
import { openDb } from "../db/client.js";
import {
  createRecoveryValidationFactory,
  recoveryTestTimeouts,
} from "./recovery-validation-database.js";
import { localImageUploadTable } from "../db/schema.js";
import { identity, filename } from "./retained-recovery-assets.js";
import {
  storeImage,
  imageDirectory,
  collectUnusedImages,
  retryImageDeletions,
} from "../lib/server/image-assets.js";
import {
  inspectAssetManifest,
  reserveAssetManifest,
  releaseAssetManifest,
} from "../db/api/asset-manifest.js";
import { abandonImageUpload } from "../lib/server/image-upload-recovery.js";
import { registeredLocalRecoveryImageOwner } from "../lib/server/local-recovery-images.js";
import { saveRegisteredLocalRecoveryPayload } from "../lib/server/local-recovery-payload.js";
import { saveRegisteredSharedRecoveryPayload } from "../lib/server/shared-recovery-payload.js";
import { saveRegisteredSharedRecoveryExecutionPayload } from "../lib/server/shared-recovery-execution-payload.js";
import { saveRegisteredSharedRecoveryActionPayload } from "../lib/server/shared-recovery-action-payload.js";
import { saveRegisteredSharedRecoveryRunArchivePayload } from "../lib/server/shared-recovery-run-archive-payload.js";
import { saveRegisteredSharedRecoveryActionArchivePayload } from "../lib/server/shared-recovery-action-archive-payload.js";
import { saveRegisteredRecoveryAssetPayload } from "../lib/server/recovery-asset-payload.js";
import * as files from "../lib/server/run-archive-asset-payload.js";
import {
  saveRegisteredRecoveryBundle,
  loadRegisteredRecoveryBundle,
  inspectRecoveryBundlePublication,
} from "../lib/server/recovery-bundle.js";

// Set the limits before the hooks below are registered. They also cover the importing suite.
vi.setConfig(recoveryTestTimeouts);
export let root: string,
  db: Awaited<ReturnType<typeof factory>>,
  source: Awaited<ReturnType<typeof runArchiveAssetFixture>>,
  assets: Awaited<ReturnType<typeof recovery.describeRunArchiveAssets>>;
export let bundle: Awaited<ReturnType<typeof recovery.describeRecoveryBundleIndex>>;
export let uploads: (typeof localImageUploadTable.$inferSelect)[];
export const required = Array.from({ length: 32 }, (_, n) => n).filter((n) => n !== 3);
export const stage = { kind: "transfer" as const, id: "stage" };
export const owner = () => registeredLocalRecoveryImageOwner(identity);
let mainDatabase: Awaited<ReturnType<typeof openDb>> | undefined;
const validationDatabases: Awaited<ReturnType<typeof openDb>>[] = [];
const openValidationDb = createRecoveryValidationFactory();
export const factory = async () => {
  const opened = await openValidationDb();
  validationDatabases.push(opened);
  return opened.db;
};
export const file = (n: number) => join(imageDirectory(root), uploads[n].filename);
function checkpoints() {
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
export const tables = {
  assets: "local_recovery_run_assets",
  runs: "local_recovery_run_archives",
  archive: "local_recovery_action_archives",
  originals: "local_recovery_actions",
  executions: "local_recovery_executions",
  shared: "local_recovery_shared_history",
  local: "local_recovery_checkpoint",
  current: "local_recovery_assets",
} as const;
export type Name = keyof typeof tables;
const area = (name: Name) =>
  ({
    assets: "run-asset-manifests",
    runs: "run-archives",
    archive: "action-archives",
    originals: "actions",
    executions: "executions",
    shared: "shared-history",
    local: "checkpoints",
    current: "asset-manifests",
  })[name];
export const path = (name: Name) =>
  join(root, ".kozane", "recovery", area(name), `${checkpoints()[name].sha256}.json`);
export const temporary = (name: Name) =>
  join(root, ".kozane", "recovery", area(name), `.pending-${checkpoints()[name].sha256}.json`);
export const options = () => ({
  root,
  db,
  expected: identity,
  localMaxBytes: checkpoints().local.byteLength,
  sharedMaxBytes: checkpoints().shared.byteLength,
  executionMaxBytes: checkpoints().executions.byteLength,
  actionMaxBytes: checkpoints().originals.byteLength,
  actionArchiveMaxBytes: checkpoints().archive.byteLength,
  runArchiveMaxBytes: checkpoints().runs.byteLength,
  assetMaxBytes: checkpoints().current.byteLength,
  runAssetMaxBytes: assets.checkpoint.byteLength,
  createValidationDatabase: factory,
});
export const bundleOptions = () => ({
  ...options(),
  checkpoint: bundle.checkpoint,
  maxBytes: bundle.checkpoint.byteLength,
});
export const save = () => saveRegisteredRecoveryBundle({ ...bundleOptions(), input: bundle.index });
export const load = () => loadRegisteredRecoveryBundle(bundleOptions());
export const inspectOwner = () => inspectAssetManifest(db, owner());
export const inspect = () => inspectRecoveryBundlePublication(root, bundle.checkpoint);
export const directory = () => join(root, ".kozane", "recovery", "bundle-indexes");
export const published = () => join(directory(), bundle.checkpoint.sha256 + ".json");
export const pending = () => join(directory(), ".pending-" + bundle.checkpoint.sha256 + ".json");
export const bytes = () => Buffer.from(JSON.stringify(bundle.index));
export function contents() {
  return {
    localSnapshot: source.localSnapshot,
    sharedHistory: source.sharedHistory,
    executions: source.executions,
    originalActions: source.originalActions,
    actionArchive: source.actionArchive,
    runArchive: source.runArchive,
    currentAssets: source.currentAssets,
    runAssets: assets.payload,
  };
}
export const catalogs = () =>
  Promise.all(
    Object.values(tables).map((table) =>
      db.values(sql.raw("SELECT descriptor,CAST(created_at AS TEXT) FROM " + table)),
    ),
  );
export async function cleanup() {
  await collectUnusedImages(root, db);
  await retryImageDeletions(root, db);
}
export async function handoff() {
  await abandonImageUpload(db, uploads[13].filename, "Retained by checkpoint", true);
  await releaseAssetManifest(db, stage, "Retained by checkpoint");
  const queue = join(imageDirectory(root), ".pending-delete");
  await fs.mkdir(queue, { recursive: true });
  for (let n = 0; n < uploads.length; n++) {
    await fs.writeFile(join(queue, uploads[n].filename), "");
    if (existsSync(file(n))) await fs.utimes(file(n), new Date(0), new Date(0));
  }
}
async function prepareSource() {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-bundle-publication-"));
  mainDatabase = await openDb(`file:${join(root, "db.sqlite")}`);
  db = mainDatabase.db;
  await migrateNodeDatabase(db, { migrationsFolder: resolve("drizzle") });
  uploads = [];
  for (let n = 0; n < 32; n++) {
    const url = await storeImage(
      root,
      db,
      "image.svg",
      new TextEncoder().encode(`<svg><text>${n}</text></svg>`),
    );
    uploads.push(
      (await db.select().from(localImageUploadTable)).find(
        (row) => row.filename === url.split("/").pop(),
      )!,
    );
  }
  await db.run(
    sql`UPDATE local_image_upload SET state='completed',completed_at=1 WHERE filename<>${uploads[13].filename}`,
  );
  let json = JSON.stringify(await runArchiveAssetFixture());
  for (let n = 0; n < 32; n++) json = json.replaceAll(filename(n), uploads[n].filename);
  const f = JSON.parse(json);
  function walk(value: any) {
    if (!value || typeof value !== "object") return;
    if (typeof value.name === "string" && value.name.startsWith(".kozane/assets/images/")) {
      const upload = uploads.find((row) => value.name.endsWith(row.filename))!;
      value.byteLength = upload.byteLength;
      value.sha256 = upload.sha256;
    }
    for (const child of Object.values(value)) walk(child);
  }
  walk(f);
  const local = await recovery.captureLocalRecoveryCheckpoint(
    db,
    identity,
    async () => f.localSnapshot.selection,
  );
  const shared = await recovery.describeSharedRecoveryHistory(
    f.sharedHistory.history,
    identity,
    f.sharedHistory.selection,
  );
  const executions = await recovery.describeSharedRecoveryExecutions({
    checkpoint: shared.checkpoint,
    sharedHistory: shared.payload,
    selection: f.executions.selection,
    effectSets: f.executions.effectSets,
  });
  const originals = await recovery.describeSharedRecoveryActions({
    checkpoint: executions.checkpoint,
    executions: executions.payload,
    sharedHistory: shared.payload,
    selection: f.originalActions.selection,
    actions: f.originalActions.actions,
  });
  for (const run of f.runArchive.effectSets) {
    const history = await recovery.describeSharedRecoveryHistory(
      run.history.history,
      identity,
      run.history.selection,
    );
    run.history = history.payload;
    run.executions = (
      await recovery.describeSharedRecoveryExecutions({
        checkpoint: history.checkpoint,
        sharedHistory: history.payload,
        selection: run.executions.selection,
        effectSets: run.executions.effectSets,
      })
    ).payload;
  }
  const archive = await recovery.describeSharedRecoveryActionArchive({
    checkpoint: originals.checkpoint,
    originals: originals.payload,
    executions: executions.payload,
    sharedHistory: shared.payload,
    selection: f.actionArchive.selection,
    actions: f.actionArchive.actions,
  });
  const runs = await recovery.describeSharedRecoveryRunArchive({
    checkpoint: archive.checkpoint,
    selection: f.runArchive.selection,
    effectSets: f.runArchive.effectSets,
    actionArchive: archive.payload,
    originals: originals.payload,
    executions: executions.payload,
    sharedHistory: shared.payload,
  });
  const current = await recovery.describeRecoveryAssets({
    binding: { checkpoint: shared.checkpoint, localCheckpoint: local.checkpoint },
    localSnapshot: local.snapshot,
    sharedHistory: shared.payload,
    history: f.currentAssets.history,
  });
  source = {
    binding: { checkpoint: runs.checkpoint, localCheckpoint: local.checkpoint },
    assetCheckpoint: current.checkpoint,
    history: f.history,
    originalImages: f.originalImages,
    localSnapshot: local.snapshot,
    sharedHistory: shared.payload,
    executions: executions.payload,
    originalActions: originals.payload,
    actionArchive: archive.payload,
    runArchive: runs.payload,
    currentAssets: current.payload,
  };
  assets = await recovery.describeRunArchiveAssets(source);
  await recovery.rememberLocalRecoveryCheckpoint(db, local.checkpoint);
  await recovery.rememberSharedRecoveryCheckpoint(db, shared.checkpoint);
  await recovery.rememberSharedRecoveryExecutionCheckpoint(db, executions.checkpoint);
  await recovery.rememberSharedRecoveryActionCheckpoint(db, originals.checkpoint);
  await recovery.rememberSharedRecoveryActionArchiveCheckpoint(db, archive.checkpoint);
  await recovery.rememberSharedRecoveryRunArchiveCheckpoint(db, runs.checkpoint);
  await recovery.rememberRecoveryAssetCheckpoint(db, current.checkpoint);
  await recovery.rememberRunArchiveAssetCheckpoint(db, assets.checkpoint);
  const ctx = options();
  await saveRegisteredLocalRecoveryPayload({ ...ctx, input: local.snapshot });
  await saveRegisteredSharedRecoveryPayload({ ...ctx, input: shared.payload });
  await saveRegisteredSharedRecoveryExecutionPayload({ ...ctx, input: executions.payload });
  await saveRegisteredSharedRecoveryActionPayload({ ...ctx, input: originals.payload });
  await saveRegisteredSharedRecoveryActionArchivePayload({ ...ctx, input: archive.payload });
  await saveRegisteredSharedRecoveryRunArchivePayload({ ...ctx, input: runs.payload });
  await saveRegisteredRecoveryAssetPayload({
    root,
    db,
    expected: identity,
    localMaxBytes: ctx.localMaxBytes,
    sharedMaxBytes: ctx.sharedMaxBytes,
    createValidationDatabase: factory,
    input: current.payload,
  });
  await files.saveRegisteredRunArchiveAssetPayload({ ...ctx, input: assets.payload });
  await reserveAssetManifest(db, stage, assets.payload.manifest);
  bundle = await recovery.describeRecoveryBundleIndex(assets.checkpoint, contents());
}
let template: Awaited<ReturnType<typeof prepareTemplate>> | undefined;
let templateRoot: string | undefined;
async function prepareTemplate() {
  await prepareSource();
  const preparedRoot = root;
  try {
    templateRoot = await fs.mkdtemp(join(tmpdir(), "kozane-bundle-template-"));
    await fs.cp(join(root, ".kozane"), join(templateRoot, ".kozane"), { recursive: true });
    // A standalone committed image includes WAL data without copying a live connection.
    await db.run(sql`VACUUM INTO ${join(templateRoot, "db.sqlite")}`);
    return { root: templateRoot, source, assets, bundle, uploads };
  } finally {
    mainDatabase?.close();
    mainDatabase = undefined;
    for (const opened of validationDatabases.splice(0)) opened.close();
    await fs.rm(preparedRoot, { recursive: true, force: true });
    await globalThis.gc?.({ type: "major", execution: "async" });
  }
}
beforeAll(async () => {
  // Preparing all prerequisite publications is suite setup. Keep that cold start
  // separate from the unchanged per-case hook and operation budgets.
  template = await prepareTemplate();
}, 120_000);
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  // Only the common prerequisite publication is reused. Each case owns fresh files,
  // SQL connections and metadata and runs its own bundle save/load and refusal checks.
  const prepared = template!;
  root = await fs.mkdtemp(join(tmpdir(), "kozane-bundle-publication-"));
  await fs.cp(prepared.root, root, { recursive: true });
  ({ source, assets, bundle, uploads } = structuredClone(prepared));
  mainDatabase = await openDb(`file:${join(root, "db.sqlite")}`);
  db = mainDatabase.db;
  await migrateNodeDatabase(db, { migrationsFolder: resolve("drizzle") });
});
afterAll(async () => {
  if (templateRoot) await fs.rm(templateRoot, { recursive: true, force: true });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mainDatabase?.close();
  mainDatabase = undefined;
  for (const opened of validationDatabases.splice(0)) opened.close();
  await fs.rm(root, { recursive: true, force: true });
});
