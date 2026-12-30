import { testValidationDatabaseFactory } from "../../test-utils/recovery-validation-database.js";
import { createTestWorkspace } from "../../test-utils/workspace.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import {
  rememberActionHistoryCheckpoint,
  rememberSharedRecoveryActionArchiveCheckpoint,
  rememberSharedRecoveryRunArchiveCheckpoint,
  rememberRecoveryAssetCheckpoint,
  rememberRunArchiveAssetCheckpoint,
  describeSharedRecoveryHistory,
  describeSharedRecoveryExecutions,
  describeSharedRecoveryRunArchive,
  describeRunArchiveAssets,
  describeRecoveryBundleIndex,
} from "@kozane/core/recovery";
import { createTestDB } from "../../test-utils/db.js";
import { actionHistoryBundleFixture } from "../../test-utils/action-history-bundle.js";
import { archiveImageNames } from "../../test-utils/action-history-archive-images.js";
import {
  reserveAssetManifest,
  releaseAssetManifest,
  inspectAssetManifest,
} from "../../db/api/asset-manifest.js";
import { registeredLocalRecoveryImageOwner } from "./local-recovery-images.js";
import { collectUnusedImages } from "./image-assets.js";
import * as archiveFiles from "./shared-recovery-action-archive-payload.js";
import * as bundleFiles from "./recovery-bundle.js";
import { saveRegisteredActionHistoryRecoveryBundle as save } from "./action-history-recovery-bundle.js";

vi.mock("./shared-recovery-action-archive-payload.js", async (original) => ({
  ...(await original<typeof import("./shared-recovery-action-archive-payload.js")>()),
}));
vi.mock("./recovery-bundle.js", async (original) => ({
  ...(await original<typeof import("./recovery-bundle.js")>()),
}));
const validationDatabase = testValidationDatabaseFactory();
let root: string;
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = createTestWorkspace("kozane-canonical-bundle-assembly-");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function fixture(invalidSql = false) {
  const bytes = archiveImageNames.map((_, n) => Buffer.from(`<svg>${n + 1}</svg>`)),
    catalog = {
      version: 1 as const,
      entries: archiveImageNames.map((name, n) => ({
        name: `.kozane/assets/images/${name}`,
        byteLength: bytes[n].length,
        sha256: createHash("sha256").update(bytes[n]).digest("hex"),
      })),
    },
    capturedSource = await actionHistoryBundleFixture({ catalog }),
    db = await createTestDB(join(root, "catalog.sqlite"));
  let source = capturedSource;
  if (invalidSql) {
    const original = source.contents.runArchive.effectSets[0],
      history = structuredClone(original.history.history);
    const row = history.baseline.projection.tables
      .find((table) => table.name === "card")!
      .rows.find((row) => row.id[0] === "text" && row.id[1] === "baseline-only")!;
    (row as Record<string, unknown>).partition_id = ["text", "absent-partition"];
    const shared = await describeSharedRecoveryHistory(
        history,
        source.captured.local.snapshot.identity,
        original.history.selection,
      ),
      executions = await describeSharedRecoveryExecutions({
        checkpoint: shared.checkpoint,
        sharedHistory: shared.payload,
        selection: original.executions.selection,
        effectSets: original.executions.effectSets,
      }),
      sources = {
        originals: source.contents.originalActions,
        executions: source.contents.executions,
        sharedHistory: source.contents.sharedHistory,
        actionArchive: source.contents.actionArchive,
      },
      runArchive = await describeSharedRecoveryRunArchive({
        ...sources,
        checkpoint: source.captured.actionArchive.checkpoint,
        selection: source.contents.runArchive.selection,
        effectSets: source.contents.runArchive.effectSets.map((run, index) =>
          index === 0 ? { ...run, history: shared.payload, executions: executions.payload } : run,
        ),
      }),
      runAssets = await describeRunArchiveAssets({
        localSnapshot: source.contents.localSnapshot,
        sharedHistory: source.contents.sharedHistory,
        executions: source.contents.executions,
        originalActions: source.contents.originalActions,
        actionArchive: source.contents.actionArchive,
        runArchive: runArchive.payload,
        currentAssets: source.contents.currentAssets,
        binding: {
          checkpoint: runArchive.checkpoint,
          localCheckpoint: source.captured.local.checkpoint,
        },
        assetCheckpoint: source.assets.currentAssets.checkpoint,
        history: source.assets.runAssets.payload.history,
        originalImages: source.assets.runAssets.payload.originalImages,
      }),
      contents = {
        ...source.contents,
        runArchive: runArchive.payload,
        runAssets: runAssets.payload,
      },
      bundle = await describeRecoveryBundleIndex(runAssets.checkpoint, contents);
    source = {
      ...source,
      captured: { ...source.captured, runArchive },
      assets: { ...source.assets, runAssets },
      contents,
      bundle,
    };
  }
  await rememberActionHistoryCheckpoint(db, source.sources.checkpoints);
  await rememberSharedRecoveryActionArchiveCheckpoint(db, source.captured.actionArchive.checkpoint);
  await rememberSharedRecoveryRunArchiveCheckpoint(db, source.captured.runArchive.checkpoint);
  await rememberRecoveryAssetCheckpoint(db, source.assets.currentAssets.checkpoint);
  await rememberRunArchiveAssetCheckpoint(db, source.assets.runAssets.checkpoint);
  const prior = { kind: "transfer" as const, id: "before-assembly" };
  await reserveAssetManifest(db, prior, catalog);
  await fs.mkdir(join(root, ".kozane", "assets", "images"), { recursive: true });
  for (const [n, entry] of catalog.entries.entries())
    await fs.writeFile(join(root, entry.name), bytes[n]);
  const validate = vi.fn(validationDatabase),
    cp = source.sources.checkpoints;
  const options = {
    root,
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
    createValidationDatabase: validate,
  };
  const indexPath = join(
      root,
      ".kozane",
      "recovery",
      "bundle-indexes",
      `${source.bundle.checkpoint.sha256}.json`,
    ),
    localPath = join(root, ".kozane", "recovery", "checkpoints", `${cp.local.sha256}.json`);
  return {
    source,
    db,
    prior,
    bytes,
    catalog,
    validate,
    options,
    indexPath,
    localPath,
    owner: registeredLocalRecoveryImageOwner(cp.local.identity),
  };
}
it("assembles and reopens all eight canonical payloads without live source history and protects archived-only images", async () => {
  const f = await fixture(),
    saved = await save(f.options);
  expect((await f.db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(0);
  expect(saved.contents).toEqual(f.source.contents);
  expect(saved.publication.index).toEqual(f.source.bundle.index);
  expect(saved.publication.changed).toBe(true);
  expect(Object.values(saved.payloads).every((file) => file.changed)).toBe(true);
  expect(Object.isFrozen(saved.payloads)).toBe(true);
  expect((await inspectAssetManifest(f.db, f.prior)).record.state).toBe("pending");
  await releaseAssetManifest(f.db, f.prior, "Complete recovery bundle verified");
  await collectUnusedImages(root, f.db, Date.now() + 1000 * 60 * 60 * 24 * 100);
  for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10])
    expect(await fs.readFile(join(root, f.catalog.entries[index].name))).toEqual(f.bytes[index]);
  for (const index of [8, 11])
    expect(existsSync(join(root, f.catalog.entries[index].name))).toBe(false);
  expect((await bundleFiles.loadRegisteredRecoveryBundle(f.options)).contents).toEqual(
    f.source.contents,
  );
  const retried = await save(f.options);
  expect(retried.publication.changed).toBe(false);
  expect(Object.values(retried.payloads).every((file) => !file.changed)).toBe(true);
}, 120_000);
it("retains a completed four-file prefix after interruption and reuses it on a fresh retry", async () => {
  const f = await fixture(),
    failure = Error("Interrupted before archive publication");
  vi.spyOn(archiveFiles, "saveRegisteredSharedRecoveryActionArchivePayload").mockRejectedValueOnce(
    failure,
  );
  await expect(save(f.options)).rejects.toBe(failure);
  expect(existsSync(f.localPath)).toBe(true);
  expect(existsSync(f.indexPath)).toBe(false);
  expect((await inspectAssetManifest(f.db, f.prior)).record.state).toBe("pending");
  const retried = await save(f.options);
  for (const role of ["local", "shared", "executions", "actions"] as const)
    expect(retried.payloads[role].changed).toBe(false);
  expect(retried.payloads.actionArchive.changed).toBe(true);
  expect(retried.publication.changed).toBe(true);
}, 120_000);
it("preserves pending protection and a candidate index after final publication commit failure", async () => {
  const f = await fixture(),
    db = createDatabaseAdapter(new Proxy(f.db, {}), {
      read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.db, async (tx) => {
          const result = await work(tx);
          if ((result as any)?.index && "changed" in (result as object)) {
            await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
            await tx.run(
              sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
            );
            await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
          }
          return result;
        }),
    });
  await expect(save({ ...f.options, db })).rejects.toThrow();
  expect(existsSync(f.indexPath)).toBe(true);
  expect((await inspectAssetManifest(f.db, f.owner)).record.state).toBe("pending");
  await expect(bundleFiles.loadRegisteredRecoveryBundle(f.options)).rejects.toThrow("protection");
  const retried = await save(f.options);
  expect(retried.publication.changed).toBe(false);
  expect(Object.values(retried.payloads).every((file) => !file.changed)).toBe(true);
  expect((await inspectAssetManifest(f.db, f.owner)).record.state).toBe("retained");
}, 120_000);
it("returns no success after final revalidation fails while retaining a valid published candidate", async () => {
  const f = await fixture(),
    failure = Error("Final read failed");
  vi.spyOn(bundleFiles, "loadRegisteredRecoveryBundle").mockRejectedValueOnce(failure);
  await expect(save(f.options)).rejects.toBe(failure);
  expect(existsSync(f.indexPath)).toBe(true);
  expect((await inspectAssetManifest(f.db, f.owner)).record.state).toBe("retained");
  expect((await save(f.options)).publication.changed).toBe(false);
}, 120_000);
const changedContents: [
  keyof Awaited<ReturnType<typeof fixture>>["source"]["contents"],
  (value: any) => void,
][] = [
  [
    "localSnapshot",
    (value) =>
      (value.tables.find((table: any) => table.name === "taskspace_local").rows[0].path = [
        "text",
        "Changed",
      ]),
  ],
  [
    "sharedHistory",
    (value) =>
      (value.history.baseline.projection.tables.find(
        (table: any) => table.name === "card",
      ).rows[0].content = ["text", "Changed"]),
  ],
  ["executions", (value) => (value.effectSets[0].executions[1].input.reference = "Changed")],
  ["originalActions", (value) => (value.actions[1].input.reference = "Changed")],
  ["actionArchive", (value) => (value.actions.at(-1).input.reference = "Changed")],
  [
    "runArchive",
    (value) =>
      (value.effectSets[0].executions.effectSets[0].invocation.input.reference = "Changed"),
  ],
  [
    "currentAssets",
    (value) =>
      value.manifest.entries.push({
        name: ".kozane/assets/images/00000000-0000-4000-8000-000000000012.svg",
        byteLength: 1,
        sha256: "f".repeat(64),
      }),
  ],
  [
    "runAssets",
    (value) =>
      value.manifest.entries.push({
        name: ".kozane/assets/images/00000000-0000-4000-8000-000000000012.svg",
        byteLength: 1,
        sha256: "f".repeat(64),
      }),
  ],
];
it.each(changedContents)(
  "refuses changed %s before SQL validation or new payload files",
  async (role, change) => {
    const f = await fixture(),
      contents = structuredClone(f.source.contents);
    change(contents[role]);
    await expect(save({ ...f.options, contents })).rejects.toThrow();
    expect(f.validate).not.toHaveBeenCalled();
    expect(existsSync(join(root, ".kozane", "recovery"))).toBe(false);
  },
);
it.each([
  "localMaxBytes",
  "sharedMaxBytes",
  "executionMaxBytes",
  "actionMaxBytes",
  "actionArchiveMaxBytes",
  "runArchiveMaxBytes",
  "assetMaxBytes",
  "runAssetMaxBytes",
  "maxBytes",
] as const)("refuses a small %s before SQL validation or files", async (limit) => {
  const f = await fixture();
  await expect(save({ ...f.options, [limit]: f.options[limit] - 1 })).rejects.toThrow("limit");
  expect(f.validate).not.toHaveBeenCalled();
  expect(existsSync(join(root, ".kozane", "recovery"))).toBe(false);
});
it("refuses temporary evidence in a later role before writing a new prefix", async () => {
  const f = await fixture(),
    directory = join(root, ".kozane", "recovery", "run-asset-manifests"),
    pending = join(directory, `.pending-${f.source.assets.runAssets.checkpoint.sha256}.json`);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(pending, "Interrupted evidence");
  await expect(save(f.options)).rejects.toThrow("needs review");
  expect(existsSync(f.localPath)).toBe(false);
  expect(await fs.readFile(pending, "utf8")).toBe("Interrupted evidence");
});
it("owns caller contents, identity, paths and limits before validation callbacks", async () => {
  const f = await fixture(),
    options = structuredClone({
      ...f.options,
      db: undefined,
      createValidationDatabase: undefined,
    }) as any;
  options.db = f.db;
  options.createValidationDatabase = async () => {
    options.root = join(root, "redirected");
    options.contents.actionArchive.actions.length = 0;
    options.input.payloads.length = 0;
    options.checkpoint.sha256 = "f".repeat(64);
    options.localMaxBytes = 0;
    return validationDatabase();
  };
  const saved = await save(options);
  expect(saved.contents).toEqual(f.source.contents);
  expect(saved.publication.index).toEqual(f.source.bundle.index);
  expect(existsSync(join(root, "redirected"))).toBe(false);
}, 120_000);
it("refuses changed catalogs after SQL validation without saving a prefix", async () => {
  const f = await fixture();
  f.validate.mockImplementationOnce(async () => {
    await f.db.run(sql`DELETE FROM local_recovery_run_assets`);
    return validationDatabase();
  });
  await expect(save(f.options)).rejects.toThrow("binding changed");
  expect(existsSync(f.localPath)).toBe(false);
  expect((await inspectAssetManifest(f.db, f.prior)).record.state).toBe("pending");
});
it("refuses a matching-byte replacement of an earlier payload between save phases", async () => {
  const f = await fixture(),
    original = archiveFiles.saveRegisteredSharedRecoveryActionArchivePayload;
  vi.spyOn(archiveFiles, "saveRegisteredSharedRecoveryActionArchivePayload").mockImplementationOnce(
    async (options) => {
      const saved = await original(options),
        bytes = await fs.readFile(f.localPath);
      await fs.rename(f.localPath, `${f.localPath}.prior`);
      await fs.writeFile(f.localPath, bytes);
      return saved;
    },
  );
  await expect(save(f.options)).rejects.toThrow("identity changed");
  expect(existsSync(f.indexPath)).toBe(false);
  expect(await fs.readFile(f.localPath)).toEqual(await fs.readFile(`${f.localPath}.prior`));
  expect((await save(f.options)).publication.changed).toBe(true);
}, 120_000);
it("refuses recovery directory replacement during validation before creating files", async () => {
  const f = await fixture(),
    directory = join(root, ".kozane", "recovery");
  await fs.mkdir(directory);
  f.validate.mockImplementationOnce(async () => {
    await fs.rename(directory, `${directory}.prior`);
    await fs.mkdir(directory);
    return validationDatabase();
  });
  await expect(save(f.options)).rejects.toThrow("directory changed");
  expect(await fs.readdir(directory)).toEqual([]);
  expect(existsSync(f.localPath)).toBe(false);
});
it("refuses the catalog as the SQL validation database", async () => {
  const f = await fixture();
  await expect(save({ ...f.options, createValidationDatabase: async () => f.db })).rejects.toThrow(
    "separate database",
  );
  expect(existsSync(f.localPath)).toBe(false);
});
it("validates archived SQL endpoints before saving a prefix even when all eight hashes are valid", async () => {
  const f = await fixture(true);
  await expect(save(f.options)).rejects.toThrow();
  expect(f.validate).toHaveBeenCalled();
  expect(existsSync(join(root, ".kozane", "recovery"))).toBe(false);
  expect((await inspectAssetManifest(f.db, f.prior)).record.state).toBe("pending");
});
it("assembles and reopens the bundle with isolated WASM validation databases", async () => {
  const f = await fixture(),
    { createTestDB: createWasmDB } =
      await import("../../../../../scripts/database-parity/node-db.js");
  const saved = await save({
    ...f.options,
    createValidationDatabase: async () => (await createWasmDB()) as unknown as typeof f.db,
  });
  expect(saved.contents).toEqual(f.source.contents);
  expect(saved.publication.index).toEqual(f.source.bundle.index);
  expect((await inspectAssetManifest(f.db, f.owner)).record.state).toBe("retained");
}, 120_000);
it("keeps all saved payloads and pending protection when an archived-only image is missing", async () => {
  const f = await fixture(),
    path = join(root, f.catalog.entries[10].name);
  await fs.rm(path);
  await expect(save(f.options)).rejects.toThrow();
  expect(existsSync(f.localPath)).toBe(true);
  expect(existsSync(f.indexPath)).toBe(false);
  expect((await inspectAssetManifest(f.db, f.owner)).record.state).toBe("pending");
  await fs.writeFile(path, f.bytes[10]);
  const retried = await save(f.options);
  expect(retried.publication.changed).toBe(true);
  expect(Object.values(retried.payloads).every((file) => !file.changed)).toBe(true);
}, 120_000);
