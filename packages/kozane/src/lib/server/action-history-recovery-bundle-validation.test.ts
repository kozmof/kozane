import {
  fixture,
  root,
  validationDatabase,
} from "../../test-utils/action-history-recovery-bundle.js";
import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { inspectAssetManifest } from "../../db/api/asset-manifest.js";
import * as archiveFiles from "./shared-recovery-action-archive-payload.js";
import { saveRegisteredActionHistoryRecoveryBundle as save } from "./action-history-recovery-bundle.js";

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
