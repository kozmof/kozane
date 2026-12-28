import { beforeEach, afterEach, expect, it, vi, onTestFinished } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import {
  describeActionHistoryArchiveAssets,
  rememberActionHistoryCheckpoint,
  rememberRecoveryAssetCheckpoint,
  rememberSharedRecoveryActionArchiveCheckpoint,
  rememberSharedRecoveryRunArchiveCheckpoint,
  rememberRunArchiveAssetCheckpoint,
} from "@kozane/core/recovery";
import { createTestDB } from "../../test-utils/db.js";
import { createRecoveryValidationFactory } from "../../test-utils/recovery-validation-database.js";
import {
  actionHistoryArchiveImageFixture,
  archiveImageNames,
} from "../../test-utils/action-history-archive-images.js";
import {
  inspectAssetManifest,
  reserveAssetManifest,
  releaseAssetManifest,
} from "../../db/api/asset-manifest.js";
import {
  saveRegisteredActionHistoryCheckpointPayloads,
  loadRegisteredActionHistoryCheckpointPayloads,
} from "./action-history-checkpoint-payloads.js";
import {
  saveRegisteredSharedRecoveryActionArchivePayload,
  loadRegisteredSharedRecoveryActionArchivePayload,
} from "./shared-recovery-action-archive-payload.js";
import {
  saveRegisteredSharedRecoveryRunArchivePayload,
  loadRegisteredSharedRecoveryRunArchivePayload,
} from "./shared-recovery-run-archive-payload.js";
import { saveRegisteredRecoveryAssetPayload } from "./recovery-asset-payload.js";
import {
  saveRegisteredRunArchiveAssetPayload,
  loadRegisteredRunArchiveAssetPayload,
} from "./run-archive-asset-payload.js";
import {
  reserveRegisteredRecoveryCheckpointImages,
  retainRegisteredRecoveryCheckpointImages,
} from "./recovery-checkpoint-images.js";
import { collectUnusedImages } from "./image-assets.js";

let root: string;
const openValidationDatabase = createRecoveryValidationFactory();
const createValidationDatabase = async () => {
  const opened = await openValidationDatabase();
  onTestFinished(opened.close);
  return opened.db;
};
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-canonical-archive-images-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const contents = archiveImageNames.map((_, n) => Buffer.from(`<svg>${n + 1}</svg>`)),
    catalog = {
      version: 1 as const,
      entries: archiveImageNames.map((name, n) => ({
        name: `.kozane/assets/images/${name}`,
        byteLength: contents[n].length,
        sha256: createHash("sha256").update(contents[n]).digest("hex"),
      })),
    },
    source = await actionHistoryArchiveImageFixture({ catalog }),
    db = await createTestDB(join(root, "catalog.sqlite"));
  await rememberActionHistoryCheckpoint(db, source.sources.checkpoints);
  await rememberSharedRecoveryActionArchiveCheckpoint(db, source.captured.actionArchive.checkpoint);
  await rememberSharedRecoveryRunArchiveCheckpoint(db, source.captured.runArchive.checkpoint);
  const prior = { kind: "transfer" as const, id: "prior" };
  await reserveAssetManifest(db, prior, catalog);
  await fs.mkdir(join(root, ".kozane", "assets", "images"), { recursive: true });
  for (const [n, entry] of catalog.entries.entries())
    await fs.writeFile(join(root, entry.name), contents[n]);
  const limits = {
    local: source.sources.checkpoints.local.byteLength,
    shared: source.sources.checkpoints.shared.byteLength,
    executions: source.sources.checkpoints.executions.byteLength,
    actions: source.sources.checkpoints.actions.byteLength,
  };
  const common = {
    root,
    db,
    expected: source.sources.checkpoints.local.identity,
    createValidationDatabase,
  };
  await saveRegisteredActionHistoryCheckpointPayloads({
    ...common,
    limits,
    input: {
      local: source.sources.localSnapshot,
      shared: source.sources.sharedHistory,
      executions: source.sources.executions,
      actions: source.sources.actions,
    },
  });
  const options = {
    ...common,
    localMaxBytes: limits.local,
    sharedMaxBytes: limits.shared,
    executionMaxBytes: limits.executions,
    actionMaxBytes: limits.actions,
    actionArchiveMaxBytes: source.captured.actionArchive.checkpoint.byteLength,
    runArchiveMaxBytes: source.captured.runArchive.checkpoint.byteLength,
  };
  await saveRegisteredSharedRecoveryActionArchivePayload({
    ...options,
    input: source.captured.actionArchive.payload,
  });
  await saveRegisteredSharedRecoveryRunArchivePayload({
    ...options,
    input: source.captured.runArchive.payload,
  });
  const current = await loadRegisteredActionHistoryCheckpointPayloads({ ...common, limits }),
    archive = await loadRegisteredSharedRecoveryActionArchivePayload({
      ...options,
      maxBytes: options.actionArchiveMaxBytes,
    }),
    runs = await loadRegisteredSharedRecoveryRunArchivePayload({
      ...options,
      maxBytes: options.runArchiveMaxBytes,
    });
  const assets = await describeActionHistoryArchiveAssets(
    {
      localSnapshot: current.payloads.local,
      sharedHistory: current.payloads.shared,
      executions: current.payloads.executions,
      actions: current.payloads.actions,
      checkpoints: current.checkpoints,
      actionArchive: archive.payload,
      runArchive: runs.payload,
      actionArchiveCheckpoint: archive.binding.checkpoint,
      runArchiveCheckpoint: runs.binding.checkpoint,
    },
    catalog,
  );
  await rememberRecoveryAssetCheckpoint(db, assets.currentAssets.checkpoint);
  await rememberRunArchiveAssetCheckpoint(db, assets.runAssets.checkpoint);
  const imageOptions = {
    ...options,
    assetMaxBytes: assets.currentAssets.checkpoint.byteLength,
    runAssetMaxBytes: assets.runAssets.checkpoint.byteLength,
  };
  await saveRegisteredRecoveryAssetPayload({
    ...imageOptions,
    input: assets.currentAssets.payload,
  });
  await saveRegisteredRunArchiveAssetPayload({ ...imageOptions, input: assets.runAssets.payload });
  return {
    db,
    prior,
    catalog,
    contents,
    assets,
    options: imageOptions,
    runCheckpoint: runs.binding.checkpoint,
  };
}
it("reopens eight canonical files and protects unselected and superseded images after transfer release and cleanup", async () => {
  const f = await fixture(),
    reopened = await loadRegisteredRunArchiveAssetPayload({
      ...f.options,
      maxBytes: f.options.runAssetMaxBytes,
    });
  expect(reopened.payload).toEqual(f.assets.runAssets.payload);
  expect(reopened.checkpoint).toEqual(f.assets.runAssets.checkpoint);
  const reserved = await reserveRegisteredRecoveryCheckpointImages(f.options);
  expect(reserved.state).toBe("pending");
  expect(reserved.manifest).toEqual(f.assets.runAssets.payload.manifest);
  expect(reserved.runArchiveBinding!.checkpoint).toEqual(f.runCheckpoint);
  await releaseAssetManifest(f.db, f.prior, "Broader recovery reservation committed");
  await collectUnusedImages(root, f.db, Date.now() + 1000 * 60 * 60 * 24 * 100);
  for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10])
    expect(await fs.readFile(join(root, f.catalog.entries[index].name))).toEqual(f.contents[index]);
  for (const index of [8, 11])
    expect(existsSync(join(root, f.catalog.entries[index].name))).toBe(false);
  expect((await retainRegisteredRecoveryCheckpointImages(f.options)).state).toBe("retained");
  expect((await inspectAssetManifest(f.db, reserved.owner)).record.state).toBe("retained");
}, 60_000);
it("preserves pending protection after missing archived-only bytes and succeeds on explicit retry", async () => {
  const f = await fixture(),
    reserved = await reserveRegisteredRecoveryCheckpointImages(f.options),
    missing = join(root, f.catalog.entries[10].name);
  await fs.rm(missing);
  await releaseAssetManifest(f.db, f.prior, "Broader recovery reservation committed");
  await expect(retainRegisteredRecoveryCheckpointImages(f.options)).rejects.toThrow();
  expect((await inspectAssetManifest(f.db, reserved.owner)).record.state).toBe("pending");
  await collectUnusedImages(root, f.db, Date.now() + 1000 * 60 * 60 * 24 * 100);
  for (const index of [4, 9])
    expect(await fs.readFile(join(root, f.catalog.entries[index].name))).toEqual(f.contents[index]);
  await fs.writeFile(missing, f.contents[10]);
  expect((await retainRegisteredRecoveryCheckpointImages(f.options)).state).toBe("retained");
}, 60_000);
it("keeps the broader pending owner after a failed final retention commit", async () => {
  const f = await fixture(),
    reserved = await reserveRegisteredRecoveryCheckpointImages(f.options);
  await releaseAssetManifest(f.db, f.prior, "Broader recovery reservation committed");
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        const result = await work(tx);
        if ((result as any)?.state === "retained") {
          await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
        }
        return result;
      }),
  });
  await expect(retainRegisteredRecoveryCheckpointImages({ ...f.options, db })).rejects.toThrow();
  const pending = await inspectAssetManifest(f.db, reserved.owner);
  expect(pending.record.state).toBe("pending");
  expect(pending.manifest).toEqual(f.assets.runAssets.payload.manifest);
  expect((await retainRegisteredRecoveryCheckpointImages(f.options)).state).toBe("retained");
}, 60_000);
