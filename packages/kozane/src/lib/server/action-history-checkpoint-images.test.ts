import { beforeEach, afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import {
  rememberActionHistoryCheckpoint,
  rememberRecoveryAssetCheckpoint,
} from "@kozane/core/recovery";
import { createTestDB } from "../../test-utils/db.js";
import {
  actionHistoryCheckpointImageFixture,
  checkpointImageNames,
} from "../../test-utils/action-history-checkpoint-images.js";
import {
  inspectAssetManifest,
  reserveAssetManifest,
  releaseAssetManifest,
} from "../../db/api/asset-manifest.js";
import { saveRegisteredActionHistoryCheckpointPayloads } from "./action-history-checkpoint-payloads.js";
import { describeRegisteredActionHistoryCheckpointAssets } from "./action-history-checkpoint-assets.js";
import { saveRegisteredRecoveryAssetPayload } from "./recovery-asset-payload.js";
import {
  reserveRegisteredRecoveryCheckpointImages,
  retainRegisteredRecoveryCheckpointImages,
} from "./recovery-checkpoint-images.js";
import { collectUnusedImages } from "./image-assets.js";

let root: string;
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-canonical-checkpoint-images-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture(later?: "rebase") {
  const contents = checkpointImageNames.map((_, n) => Buffer.from(`<svg>${n + 1}</svg>`));
  const catalog = {
    version: 1 as const,
    entries: checkpointImageNames.map((name, n) => ({
      name: `.kozane/assets/images/${name}`,
      byteLength: contents[n].length,
      sha256: createHash("sha256").update(contents[n]).digest("hex"),
    })),
  };
  const source = await actionHistoryCheckpointImageFixture({ later, catalog }),
    db = await createTestDB(join(root, "catalog.sqlite"));
  await rememberActionHistoryCheckpoint(db, source.checkpoints);
  const prior = { kind: "transfer" as const, id: "prior" };
  await reserveAssetManifest(db, prior, catalog);
  await fs.mkdir(join(root, ".kozane", "assets", "images"), { recursive: true });
  for (const [n, entry] of catalog.entries.entries())
    await fs.writeFile(join(root, entry.name), contents[n]);
  const limits = {
    local: source.checkpoints.local.byteLength,
    shared: source.checkpoints.shared.byteLength,
    executions: source.checkpoints.executions.byteLength,
    actions: source.checkpoints.actions.byteLength,
  };
  const common = {
    root,
    db,
    expected: source.checkpoints.local.identity,
    createValidationDatabase: () => createTestDB(),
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
  const assets = await describeRegisteredActionHistoryCheckpointAssets(
    { ...common, limits },
    catalog,
  );
  await rememberRecoveryAssetCheckpoint(db, assets.checkpoint);
  const options = {
    ...common,
    localMaxBytes: limits.local,
    sharedMaxBytes: limits.shared,
    executionMaxBytes: limits.executions,
    actionMaxBytes: limits.actions,
    assetMaxBytes: assets.checkpoint.byteLength,
  };
  await saveRegisteredRecoveryAssetPayload({ ...options, input: assets.payload });
  return {
    db,
    prior,
    catalog,
    contents,
    assets,
    options,
    checkpoints: source.checkpoints,
    checkpointOptions: { ...common, limits },
  };
}
it("derives saved-checkpoint assets with isolated WASM validation", async () => {
  const f = await fixture("rebase");
  const { createTestDB: createWasm } =
    await import("../../../../../scripts/database-parity/node-db.js");
  expect(
    await describeRegisteredActionHistoryCheckpointAssets(
      {
        ...f.checkpointOptions,
        createValidationDatabase: async () => (await createWasm()) as unknown as typeof f.db,
      },
      f.catalog,
    ),
  ).toEqual(f.assets);
});
it("derives saved-checkpoint assets after restart without captured arrays or image reads", async () => {
  const f = await fixture("rebase");
  await fs.rename(join(root, ".kozane/assets/images"), join(root, ".kozane/assets/images.offline"));
  const request = join(root, "asset-expectations.json");
  await fs.writeFile(
    request,
    JSON.stringify({
      url: `file:${join(root, "catalog.sqlite")}`,
      root,
      expected: f.checkpointOptions.expected,
      limits: f.checkpointOptions.limits,
      catalog: f.catalog,
      assetCheckpoint: f.assets.checkpoint,
    }),
  );
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  const output = execFileSync(
    process.execPath,
    [
      "--import",
      loader,
      resolve("packages/kozane/src/test-utils/saved-checkpoint-assets-worker.ts"),
      request,
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  expect(output).toContain("without captured arrays or image reads");
});
it("owns saved-checkpoint asset inputs before loading and derives without reading image bytes", async () => {
  const f = await fixture("rebase");
  const owners = async () =>
    (
      await f.db.values(
        sql`SELECT owner_kind,owner_id,manifest,state,CAST(created_at AS TEXT),CAST(verified_at AS TEXT),CAST(released_at AS TEXT) FROM local_asset_manifest ORDER BY owner_kind,owner_id`,
      )
    ).map((row) => [row[0], row[1], row[2], row[3], row[4], row[5], row[6]]);
  const before = await owners();
  await fs.rename(join(root, ".kozane/assets/images"), join(root, ".kozane/assets/images.offline"));
  const catalog = structuredClone(f.catalog);
  const options = { ...f.checkpointOptions, limits: { ...f.checkpointOptions.limits } };
  const pending = describeRegisteredActionHistoryCheckpointAssets(options, catalog);
  catalog.entries.length = 0;
  options.root = join(root, "redirected");
  options.limits.local = 1;
  options.expected = { ...options.expected, deviceId: "changed" };
  options.createValidationDatabase = async () => {
    throw Error("Changed factory");
  };
  const derived = await pending;
  expect(derived).toEqual(f.assets);
  expect(await owners()).toEqual(before);
  expect(derived.payload.manifest.entries.map((entry) => entry.name)).toContain(
    f.catalog.entries[2].name,
  );
});
it.each(["local", "shared", "executions", "actions"] as const)(
  "refuses asset derivation from a missing saved %s source before SQL validation",
  async (role) => {
    const f = await fixture();
    const areas = {
      local: "checkpoints",
      shared: "shared-history",
      executions: "executions",
      actions: "actions",
    };
    await fs.rm(join(root, ".kozane/recovery", areas[role], `${f.checkpoints[role].sha256}.json`));
    const factory = vi.fn(() => createTestDB());
    const owner = await inspectAssetManifest(f.db, f.prior);
    await expect(
      describeRegisteredActionHistoryCheckpointAssets(
        { ...f.checkpointOptions, createValidationDatabase: factory },
        f.catalog,
      ),
    ).rejects.toThrow("needs review");
    expect(factory).not.toHaveBeenCalled();
    expect(await inspectAssetManifest(f.db, f.prior)).toEqual(owner);
  },
);
it("refuses a missing skipped-original image descriptor without changing prior protection", async () => {
  const f = await fixture("rebase");
  const prior = await inspectAssetManifest(f.db, f.prior);
  await expect(
    describeRegisteredActionHistoryCheckpointAssets(f.checkpointOptions, {
      version: 1,
      entries: f.catalog.entries.filter((_, index) => index !== 2),
    }),
  ).rejects.toThrow();
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(prior);
});
it("protects saved canonical baseline, transient, input-only and local images after transfer release and cleanup", async () => {
  const f = await fixture(),
    reserved = await reserveRegisteredRecoveryCheckpointImages(f.options);
  expect(reserved.state).toBe("pending");
  expect(reserved.manifest).toEqual(f.assets.payload.manifest);
  expect(reserved.actionBinding!.checkpoint).toEqual(f.checkpoints.actions);
  await releaseAssetManifest(f.db, f.prior, "Recovery reservation committed");
  await collectUnusedImages(root, f.db, Date.now() + 1000 * 60 * 60 * 24 * 100);
  for (const index of [0, 1, 2, 3, 4, 7])
    expect(await fs.readFile(join(root, f.catalog.entries[index].name))).toEqual(f.contents[index]);
  expect(existsSync(join(root, f.catalog.entries[8].name))).toBe(false);
  const retained = await retainRegisteredRecoveryCheckpointImages(f.options);
  expect(retained.state).toBe("retained");
  expect((await inspectAssetManifest(f.db, retained.owner)).record.state).toBe("retained");
  expect((await retainRegisteredRecoveryCheckpointImages(f.options)).state).toBe("retained");
});
it("keeps skipped original images pinned after missing-byte refusal and succeeds on a fresh retry", async () => {
  const f = await fixture("rebase"),
    reserved = await reserveRegisteredRecoveryCheckpointImages(f.options);
  const missing = join(root, f.catalog.entries[2].name);
  await fs.rm(missing);
  await releaseAssetManifest(f.db, f.prior, "Recovery reservation committed");
  await expect(retainRegisteredRecoveryCheckpointImages(f.options)).rejects.toThrow();
  expect((await inspectAssetManifest(f.db, reserved.owner)).record.state).toBe("pending");
  await collectUnusedImages(root, f.db, Date.now() + 1000 * 60 * 60 * 24 * 100);
  for (const index of [0, 1, 3, 5, 6, 7])
    expect(await fs.readFile(join(root, f.catalog.entries[index].name))).toEqual(f.contents[index]);
  await fs.writeFile(missing, f.contents[2]);
  const retained = await retainRegisteredRecoveryCheckpointImages(f.options);
  expect(retained.state).toBe("retained");
  expect(retained.manifest.entries.map((entry) => entry.name)).toContain(f.catalog.entries[2].name);
});
it("preserves committed pending protection when final image verification cannot commit", async () => {
  const f = await fixture(),
    reserved = await reserveRegisteredRecoveryCheckpointImages(f.options);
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
  expect(pending.manifest).toEqual(reserved.manifest);
  expect((await retainRegisteredRecoveryCheckpointImages(f.options)).state).toBe("retained");
});
