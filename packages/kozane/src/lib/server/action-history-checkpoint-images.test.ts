import { recoveryWorkspace } from "../../test-utils/recovery-workspace.js";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  testValidationDatabaseFactory,
  recoveryTestTimeouts,
} from "../../test-utils/recovery-validation-database.js";
import * as fs from "node:fs/promises";
import { existsSync, type BigIntStats } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import { createRequire } from "node:module";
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
  readRecoveryAssetCheckpoint,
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
import {
  describeRegisteredActionHistoryCheckpointAssets,
  saveActionHistoryCheckpointAssets,
  reserveActionHistoryCheckpointAssets,
  retainActionHistoryCheckpointAssets,
} from "./action-history-checkpoint-assets.js";
import { saveRegisteredRecoveryAssetPayload } from "./recovery-asset-payload.js";
import {
  reserveRegisteredRecoveryCheckpointImages,
  retainRegisteredRecoveryCheckpointImages,
} from "./recovery-checkpoint-images.js";
import { collectUnusedImages } from "./image-assets.js";

// Multi-file retention and validation also run with V8 coverage in CI.
vi.setConfig(recoveryTestTimeouts);
let root: string;
const createValidationDatabase = testValidationDatabaseFactory();
const identity = (stat: BigIntStats) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs];
async function sourceState() {
  const client = createClient({ url: `file:${join(root, "catalog.sqlite")}`, intMode: "bigint" });
  try {
    const definitions = (
      await client.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name")
    ).rows.map((row) => ({ ...row }));
    const tables: Record<string, unknown[]> = {};
    for (const definition of definitions.filter((row) => row.type === "table")) {
      const name = String(definition.name).replaceAll('"', '""');
      tables[String(definition.name)] = (
        await client.execute(`SELECT * FROM "${name}" ORDER BY 1`)
      ).rows.map((row) => ({ ...row }));
    }
    expect((await client.execute("PRAGMA integrity_check")).rows[0].integrity_check).toBe("ok");
    expect((await client.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
    return { definitions, tables };
  } finally {
    client.close();
  }
}
async function killAssetWorker(request: string, stop: string, observe: () => Promise<void>) {
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  await new Promise<void>((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--expose-gc",
        "--import",
        loader,
        resolve("packages/kozane/src/test-utils/saved-checkpoint-assets-worker.ts"),
        request,
        stop,
      ],
      { stdio: ["ignore", "pipe", "pipe", "ipc"] },
    );
    let output = "",
      reached = false,
      failure: unknown;
    const timer = setTimeout(() => {
      failure = Error(`Timed out at ${stop}\n${output}`);
      child.kill("SIGKILL");
    }, 20000);
    child.stdout!.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr!.on("data", (chunk) => {
      output += chunk;
    });
    child.on("message", (message: { boundary?: string }) => {
      if (message.boundary === stop && !reached) {
        reached = true;
        observe()
          .catch((error) => {
            failure = error;
          })
          .finally(() => child.kill("SIGKILL"));
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (reached && signal === "SIGKILL") done();
      else reject(Error(`Asset worker exited ${code}/${signal} before ${stop}\n${output}`));
    });
  });
}
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const checkpointContents = () =>
  checkpointImageNames.map((_, n) => Buffer.from(`<svg>${n + 1}</svg>`));
function checkpointWorkspace(later?: "rebase") {
  return recoveryWorkspace(
    "kozane-canonical-checkpoint-images-",
    async (root, db) => {
      const contents = checkpointContents();
      const catalog = {
        version: 1 as const,
        entries: checkpointImageNames.map((name, n) => ({
          name: `.kozane/assets/images/${name}`,
          byteLength: contents[n].length,
          sha256: createHash("sha256").update(contents[n]).digest("hex"),
        })),
      };
      const source = await actionHistoryCheckpointImageFixture({ later, catalog });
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
      const assets = await describeRegisteredActionHistoryCheckpointAssets(
        { ...common, limits },
        catalog,
      );
      return { prior, catalog, assets, checkpoints: source.checkpoints, limits };
    },
    "catalog.sqlite",
  );
}
const restoreInitial = checkpointWorkspace();
const restoreRebased = checkpointWorkspace("rebase");
async function fixture(later?: "rebase", saveAssets = true) {
  const workspace = await (later ? restoreRebased : restoreInitial)();
  root = workspace.root;
  const { db, prior, catalog, assets, checkpoints, limits } = workspace;
  const contents = checkpointContents();
  const common = { root, db, expected: checkpoints.local.identity, createValidationDatabase };
  if (saveAssets) await rememberRecoveryAssetCheckpoint(db, assets.checkpoint);
  const options = {
    ...common,
    localMaxBytes: limits.local,
    sharedMaxBytes: limits.shared,
    executionMaxBytes: limits.executions,
    actionMaxBytes: limits.actions,
    assetMaxBytes: assets.checkpoint.byteLength,
  };
  if (saveAssets) await saveRegisteredRecoveryAssetPayload({ ...options, input: assets.payload });
  return {
    db,
    prior,
    catalog,
    contents,
    assets,
    options,
    checkpoints,
    checkpointOptions: { ...common, limits },
  };
}
it.each([
  "asset-registration-before-commit",
  "asset-registration-committed",
  "manifest-temporary-created",
  "manifest-temporary-written",
  "manifest-temporary-synced",
  "manifest-linked",
  "manifest-published",
  "manifest-before-commit",
  "manifest-committed",
])(
  "preserves image manifest workflow evidence after process death at %s",
  async (stop) => {
    const f = await fixture("rebase", false);
    const request = join(root, "asset-crash-expectations.json");
    const metadata = {
      url: `file:${join(root, "catalog.sqlite")}`,
      root,
      expected: f.checkpointOptions.expected,
      limits: f.checkpointOptions.limits,
      catalog: f.catalog,
      assetCheckpoint: f.assets.checkpoint,
      save: true,
    };
    await fs.writeFile(request, JSON.stringify(metadata));
    const roles = [
      { kind: "local", area: "checkpoints" },
      { kind: "shared", area: "shared-history" },
      { kind: "executions", area: "executions" },
      { kind: "actions", area: "actions" },
    ] as const;
    const protectedFiles = [
      ...roles.map(({ kind, area }) =>
        join(root, ".kozane/recovery", area, `${f.checkpoints[kind].sha256}.json`),
      ),
      ...f.catalog.entries.map((entry) => join(root, entry.name)),
    ];
    const originals = await Promise.all(
      protectedFiles.map(async (path) => ({
        path,
        identity: identity(await fs.stat(path, { bigint: true })),
        bytes: await fs.readFile(path),
      })),
    );
    const before = await sourceState();
    let visible: Awaited<ReturnType<typeof sourceState>> | undefined;
    await killAssetWorker(request, stop, async () => {
      visible = await sourceState();
    });
    const durable = await sourceState();
    expect(durable).toEqual(visible);
    expect(durable.definitions).toEqual(before.definitions);
    const registered = stop !== "asset-registration-before-commit";
    const { schemaId: _, ...key } = f.options.expected;
    expect(await readRecoveryAssetCheckpoint(f.db, key)).toEqual(
      registered ? f.assets.checkpoint : null,
    );
    for (const [table, rows] of Object.entries(before.tables)) {
      if (table === "local_recovery_assets")
        expect(durable.tables[table]).toHaveLength(registered ? 1 : 0);
      else expect(durable.tables[table]).toEqual(rows);
    }
    const temporary = stop.startsWith("manifest-temporary-") || stop === "manifest-linked";
    const published = [
      "manifest-linked",
      "manifest-published",
      "manifest-before-commit",
      "manifest-committed",
    ].includes(stop);
    const directory = join(root, ".kozane/recovery/asset-manifests");
    const pending = join(directory, `.pending-${f.assets.checkpoint.sha256}.json`);
    const final = join(directory, `${f.assets.checkpoint.sha256}.json`);
    expect(existsSync(pending)).toBe(temporary);
    expect(existsSync(final)).toBe(published);
    if (temporary) {
      const bytes = await fs.readFile(pending);
      expect(bytes.toString()).toBe(
        stop === "manifest-temporary-created" ? "" : JSON.stringify(f.assets.payload),
      );
      const evidence = identity(await fs.stat(pending, { bigint: true }));
      if (stop === "manifest-linked")
        expect((await fs.stat(final, { bigint: true })).ino).toBe(evidence[1]);
      await expect(saveActionHistoryCheckpointAssets(f.options, f.catalog)).rejects.toThrow();
      expect(await fs.readFile(pending)).toEqual(bytes);
      expect(identity(await fs.stat(pending, { bigint: true }))).toEqual(evidence);
      expect(await sourceState()).toEqual(durable);
    } else {
      await fs.writeFile(
        request,
        JSON.stringify({
          ...metadata,
          expectRegistrationChanged: !registered,
          expectFileChanged: !published,
        }),
      );
      const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
      const resume = () =>
        execFileSync(
          process.execPath,
          [
            "--import",
            loader,
            resolve("packages/kozane/src/test-utils/saved-checkpoint-assets-worker.ts"),
            request,
          ],
          { encoding: "utf8", timeout: 15000 },
        );
      expect(resume()).toContain("Saved checkpoint assets without captured arrays or image reads");
      const finished = await sourceState();
      const fileIdentity = identity(await fs.stat(final, { bigint: true }));
      await fs.writeFile(
        request,
        JSON.stringify({ ...metadata, expectRegistrationChanged: false, expectFileChanged: false }),
      );
      expect(resume()).toContain("Saved checkpoint assets without captured arrays or image reads");
      expect(await sourceState()).toEqual(finished);
      expect(identity(await fs.stat(final, { bigint: true }))).toEqual(fileIdentity);
      expect(await fs.readFile(final, "utf8")).toBe(JSON.stringify(f.assets.payload));
    }
    for (const original of originals) {
      expect(identity(await fs.stat(original.path, { bigint: true }))).toEqual(original.identity);
      expect(await fs.readFile(original.path)).toEqual(original.bytes);
    }
  },
  30000,
);
it.each([
  "reservation-before-commit",
  "reservation-committed",
  "image-read",
  "retention-before-commit",
  "retention-committed",
])(
  "resumes checkpoint image retention after process death at %s",
  async (stop) => {
    const f = await fixture("rebase", false);
    const request = join(root, "retention-crash-expectations.json");
    const metadata = {
      url: `file:${join(root, "catalog.sqlite")}`,
      root,
      expected: f.checkpointOptions.expected,
      limits: f.checkpointOptions.limits,
      catalog: f.catalog,
      assetCheckpoint: f.assets.checkpoint,
      save: true,
      retain: true,
    };
    await fs.writeFile(request, JSON.stringify(metadata));
    const roles = [
      { kind: "local", area: "checkpoints" },
      { kind: "shared", area: "shared-history" },
      { kind: "executions", area: "executions" },
      { kind: "actions", area: "actions" },
    ] as const;
    const paths = [
      ...roles.map(({ kind, area }) =>
        join(root, ".kozane/recovery", area, `${f.checkpoints[kind].sha256}.json`),
      ),
      ...f.catalog.entries.map((entry) => join(root, entry.name)),
    ];
    const originals = await Promise.all(
      paths.map(async (path) => ({
        path,
        identity: identity(await fs.stat(path, { bigint: true })),
        bytes: await fs.readFile(path),
      })),
    );
    const before = await sourceState();
    const prior = await inspectAssetManifest(f.db, f.prior);
    let visible: Awaited<ReturnType<typeof sourceState>> | undefined;
    await killAssetWorker(request, stop, async () => {
      visible = await sourceState();
      const client = createClient({ url: metadata.url });
      try {
        await client.execute("PRAGMA busy_timeout=1");
        const write = client.execute(
          "UPDATE local_recovery_assets SET descriptor=descriptor WHERE 0",
        );
        if (stop.endsWith("-committed")) await write;
        else await expect(write).rejects.toThrow();
      } finally {
        client.close();
      }
    });
    const durable = await sourceState();
    expect(durable).toEqual(visible);
    expect(durable.definitions).toEqual(before.definitions);
    for (const [table, rows] of Object.entries(before.tables))
      if (!["local_recovery_assets", "local_asset_manifest"].includes(table))
        expect(durable.tables[table]).toEqual(rows);
    expect(durable.tables.local_recovery_assets).toHaveLength(1);
    const reserved = stop !== "reservation-before-commit",
      retained = stop === "retention-committed";
    const owners = durable.tables.local_asset_manifest as Record<string, unknown>[];
    expect(owners.filter((row) => row.owner_kind !== "recovery")).toEqual(
      before.tables.local_asset_manifest,
    );
    expect(owners.filter((row) => row.owner_kind === "recovery").map((row) => row.state)).toEqual(
      reserved ? [retained ? "retained" : "pending"] : [],
    );
    const manifest = join(
      root,
      ".kozane/recovery/asset-manifests",
      `${f.assets.checkpoint.sha256}.json`,
    );
    const manifestIdentity = identity(await fs.stat(manifest, { bigint: true }));
    const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
    const resume = () =>
      execFileSync(
        process.execPath,
        [
          "--import",
          loader,
          resolve("packages/kozane/src/test-utils/saved-checkpoint-assets-worker.ts"),
          request,
        ],
        { encoding: "utf8", timeout: 15000 },
      );
    await fs.writeFile(
      request,
      JSON.stringify({
        ...metadata,
        expectRegistrationChanged: false,
        expectFileChanged: false,
        expectReservationState: retained ? "retained" : "pending",
        expectReservationChanged: !reserved,
        expectRetentionChanged: !retained,
      }),
    );
    expect(resume()).toContain(
      "Retained checkpoint images from saved sources without captured arrays",
    );
    const finished = await sourceState();
    await fs.writeFile(
      request,
      JSON.stringify({
        ...metadata,
        expectRegistrationChanged: false,
        expectFileChanged: false,
        expectReservationState: "retained",
        expectReservationChanged: false,
        expectRetentionChanged: false,
      }),
    );
    expect(resume()).toContain(
      "Retained checkpoint images from saved sources without captured arrays",
    );
    expect(await sourceState()).toEqual(finished);
    expect(await inspectAssetManifest(f.db, f.prior)).toEqual(prior);
    expect(identity(await fs.stat(manifest, { bigint: true }))).toEqual(manifestIdentity);
    expect(await fs.readFile(manifest, "utf8")).toBe(JSON.stringify(f.assets.payload));
    for (const original of originals) {
      expect(identity(await fs.stat(original.path, { bigint: true }))).toEqual(original.identity);
      expect(await fs.readFile(original.path)).toEqual(original.bytes);
    }
  },
  // One worker start and two resumes have limits of 20, 15 and 15 seconds. Let those end first.
  60_000,
);
it("retains checkpoint bytes and rechecks physical files on matching retries", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  const result = await retainActionHistoryCheckpointAssets(f.options, f.catalog);
  expect(result.reservation.state).toBe("pending");
  expect(result.retention.state).toBe("retained");
  const retained = await inspectAssetManifest(f.db, result.retention.owner);
  const path = join(root, f.catalog.entries[2].name);
  await fs.writeFile(path, "Changed bytes");
  await expect(retainActionHistoryCheckpointAssets(f.options, f.catalog)).rejects.toThrow();
  expect(await inspectAssetManifest(f.db, result.retention.owner)).toEqual(retained);
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
  await fs.writeFile(path, f.contents[2]);
  const retry = await retainActionHistoryCheckpointAssets(f.options, f.catalog);
  expect(retry.saved.changed).toBe(false);
  expect(retry.reservation.changed).toBe(false);
  expect(retry.retention.changed).toBe(false);
  expect(await inspectAssetManifest(f.db, result.retention.owner)).toEqual(retained);
});
it("keeps pending checkpoint protection when retention finds missing bytes", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  const path = join(root, f.catalog.entries[2].name);
  await fs.rm(path);
  await expect(retainActionHistoryCheckpointAssets(f.options, f.catalog)).rejects.toThrow();
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
  const pending = await reserveRegisteredRecoveryCheckpointImages(f.options);
  expect(pending.state).toBe("pending");
  expect(pending.changed).toBe(false);
  await releaseAssetManifest(f.db, f.prior, "Checkpoint reservation confirmed");
  await collectUnusedImages(root, f.db, Date.now() + 100 * 86400000);
  for (const index of [0, 1, 3, 5, 6, 7])
    expect(await fs.readFile(join(root, f.catalog.entries[index].name))).toEqual(f.contents[index]);
  await fs.writeFile(path, f.contents[2]);
  expect((await retainActionHistoryCheckpointAssets(f.options, f.catalog)).retention.state).toBe(
    "retained",
  );
});
it("preserves the earlier reservation when the combined retention commit fails", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  let attempted = false;
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        const result = await work(tx);
        if (
          result &&
          typeof result === "object" &&
          "state" in result &&
          result.state === "retained"
        ) {
          attempted = true;
          await tx.run(sql`CREATE TABLE retention_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE retention_child(id TEXT REFERENCES retention_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO retention_child VALUES('missing')`);
        }
        return result;
      }),
  });
  await expect(
    retainActionHistoryCheckpointAssets({ ...f.options, db }, f.catalog),
  ).rejects.toThrow();
  expect(attempted).toBe(true);
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
  expect((await reserveRegisteredRecoveryCheckpointImages(f.options)).state).toBe("pending");
  const retry = await retainActionHistoryCheckpointAssets(f.options, f.catalog);
  expect(retry.saved.changed).toBe(false);
  expect(retry.saved.registrationChanged).toBe(false);
  expect(retry.retention.state).toBe("retained");
});
it("preserves retained ownership when final catalog evidence changes", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  let changed = false;
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        const result = await work(tx);
        if (
          !changed &&
          result &&
          typeof result === "object" &&
          "state" in result &&
          result.state === "retained"
        ) {
          changed = true;
          await tx.run(
            sql`UPDATE local_recovery_assets SET descriptor=json_set(descriptor,'$.sha256',${"f".repeat(64)})`,
          );
        }
        return result;
      }),
  });
  await expect(
    retainActionHistoryCheckpointAssets({ ...f.options, db }, f.catalog),
  ).rejects.toThrow("asset catalog changed");
  expect(changed).toBe(true);
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
  expect(
    (
      await f.db.values(sql`SELECT state FROM local_asset_manifest WHERE owner_kind='recovery'`)
    ).map((row) => row[0]),
  ).toEqual(["retained"]);
  await f.db.run(
    sql`UPDATE local_recovery_assets SET descriptor=${JSON.stringify(f.assets.checkpoint)}`,
  );
  expect((await retainActionHistoryCheckpointAssets(f.options, f.catalog)).retention.changed).toBe(
    false,
  );
});
it("retains checkpoint images with isolated WASM validation", async () => {
  const f = await fixture("rebase", false);
  const { createTestDB: createWasm } =
    await import("../../../../../scripts/database-parity/node-db.js");
  const result = await retainActionHistoryCheckpointAssets(
    {
      ...f.options,
      createValidationDatabase: async () => (await createWasm()) as unknown as typeof f.db,
    },
    f.catalog,
  );
  expect(result.retention.state).toBe("retained");
  expect(result.retention.manifest).toEqual(f.assets.payload.manifest);
});
it("retains checkpoint images after restart without captured source arrays", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  const request = join(root, "asset-retention-expectations.json");
  await fs.writeFile(
    request,
    JSON.stringify({
      url: `file:${join(root, "catalog.sqlite")}`,
      root,
      expected: f.checkpointOptions.expected,
      limits: f.checkpointOptions.limits,
      catalog: f.catalog,
      assetCheckpoint: f.assets.checkpoint,
      save: true,
      retain: true,
    }),
  );
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  expect(
    execFileSync(
      process.execPath,
      [
        "--import",
        loader,
        resolve("packages/kozane/src/test-utils/saved-checkpoint-assets-worker.ts"),
        request,
      ],
      { encoding: "utf8", timeout: 15000 },
    ),
  ).toContain("Retained checkpoint images from saved sources without captured arrays");
  const reserved = await reserveRegisteredRecoveryCheckpointImages(f.options);
  expect(reserved.state).toBe("retained");
  expect(reserved.changed).toBe(false);
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
});
it("saves and reserves checkpoint images before transfer release and keeps missing bytes retryable", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  const missing = join(root, f.catalog.entries[2].name);
  await fs.rm(missing);
  const result = await reserveActionHistoryCheckpointAssets(f.options, f.catalog);
  expect(result.saved.changed).toBe(true);
  expect(result.reservation.state).toBe("pending");
  expect(result.reservation.manifest).toEqual(f.assets.payload.manifest);
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
  const retry = await reserveActionHistoryCheckpointAssets(f.options, f.catalog);
  expect(retry.saved.changed).toBe(false);
  expect(retry.saved.registrationChanged).toBe(false);
  expect(retry.reservation.changed).toBe(false);
  await releaseAssetManifest(f.db, f.prior, "Checkpoint reservation committed");
  await collectUnusedImages(root, f.db, Date.now() + 100 * 86400000);
  for (const index of [0, 1, 3, 5, 6, 7])
    expect(await fs.readFile(join(root, f.catalog.entries[index].name))).toEqual(f.contents[index]);
  await expect(retainRegisteredRecoveryCheckpointImages(f.options)).rejects.toThrow();
  expect((await inspectAssetManifest(f.db, result.reservation.owner)).record.state).toBe("pending");
  await fs.writeFile(missing, f.contents[2]);
  expect((await retainRegisteredRecoveryCheckpointImages(f.options)).state).toBe("retained");
});
it("keeps saved manifest and prior protection when the reservation commit fails", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  let attempted = false;
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        const result = await work(tx);
        if (result && typeof result === "object" && "state" in result && "owner" in result) {
          attempted = true;
          await tx.run(sql`CREATE TABLE reservation_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE reservation_child(id TEXT REFERENCES reservation_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO reservation_child VALUES('missing')`);
        }
        return result;
      }),
  });
  await expect(
    reserveActionHistoryCheckpointAssets({ ...f.options, db }, f.catalog),
  ).rejects.toThrow();
  expect(attempted).toBe(true);
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
  expect(
    (await f.db.values(sql`SELECT owner_id FROM local_asset_manifest`)).map((row) => row[0]),
  ).toEqual([f.prior.id]);
  const result = await reserveActionHistoryCheckpointAssets(f.options, f.catalog);
  expect(result.saved.changed).toBe(false);
  expect(result.saved.registrationChanged).toBe(false);
  expect(result.reservation.state).toBe("pending");
});
it.each(["manifest", "catalog"] as const)(
  "keeps pending protection if %s changes after reservation",
  async (fault) => {
    const f = await fixture("rebase", false);
    const before = await inspectAssetManifest(f.db, f.prior);
    let changed = false;
    const manifest = join(
      root,
      ".kozane/recovery/asset-manifests",
      `${f.assets.checkpoint.sha256}.json`,
    );
    const db = createDatabaseAdapter(new Proxy(f.db, {}), {
      read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.db, async (tx) => {
          const result = await work(tx);
          if (
            !changed &&
            result &&
            typeof result === "object" &&
            "state" in result &&
            "owner" in result
          ) {
            changed = true;
            if (fault === "manifest") {
              const bytes = await fs.readFile(manifest);
              await fs.rename(manifest, `${manifest}.prior`);
              await fs.writeFile(manifest, bytes);
            } else
              await tx.run(
                sql`UPDATE local_recovery_assets SET descriptor=json_set(descriptor,'$.sha256',${"f".repeat(64)})`,
              );
          }
          return result;
        }),
    });
    await expect(
      reserveActionHistoryCheckpointAssets({ ...f.options, db }, f.catalog),
    ).rejects.toThrow(fault === "manifest" ? "source file changed" : "asset catalog changed");
    expect(changed).toBe(true);
    expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
    expect(
      (
        await f.db.values(sql`SELECT state FROM local_asset_manifest WHERE owner_kind='recovery'`)
      ).map((row) => row[0]),
    ).toEqual(["pending"]);
    if (fault === "catalog")
      await f.db.run(
        sql`UPDATE local_recovery_assets SET descriptor=${JSON.stringify(f.assets.checkpoint)}`,
      );
    const retried = await reserveActionHistoryCheckpointAssets(f.options, f.catalog);
    expect(retried.reservation.state).toBe("pending");
    expect(retried.reservation.changed).toBe(false);
  },
);
it("reserves saved checkpoint images with isolated WASM validation", async () => {
  const f = await fixture("rebase", false);
  const { createTestDB: createWasm } =
    await import("../../../../../scripts/database-parity/node-db.js");
  const result = await reserveActionHistoryCheckpointAssets(
    {
      ...f.options,
      createValidationDatabase: async () => (await createWasm()) as unknown as typeof f.db,
    },
    f.catalog,
  );
  expect(result.reservation.state).toBe("pending");
  expect(result.reservation.manifest).toEqual(f.assets.payload.manifest);
});
it("saves and reserves checkpoint images after restart with physical images offline", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  await fs.rename(join(root, ".kozane/assets/images"), join(root, ".kozane/assets/images.offline"));
  const request = join(root, "asset-reservation-expectations.json");
  await fs.writeFile(
    request,
    JSON.stringify({
      url: `file:${join(root, "catalog.sqlite")}`,
      root,
      expected: f.checkpointOptions.expected,
      limits: f.checkpointOptions.limits,
      catalog: f.catalog,
      assetCheckpoint: f.assets.checkpoint,
      save: true,
      reserve: true,
    }),
  );
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  expect(
    execFileSync(
      process.execPath,
      [
        "--import",
        loader,
        resolve("packages/kozane/src/test-utils/saved-checkpoint-assets-worker.ts"),
        request,
      ],
      { encoding: "utf8", timeout: 15000 },
    ),
  ).toContain("Reserved checkpoint images without captured arrays or image reads");
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
  const reserved = await reserveRegisteredRecoveryCheckpointImages(f.options);
  expect(reserved.state).toBe("pending");
  expect(reserved.changed).toBe(false);
});
it("registers and saves derived assets with matching retries while preserving prior image protection", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  const saved = await saveActionHistoryCheckpointAssets(f.options, f.catalog);
  expect(saved.registrationChanged).toBe(true);
  expect(saved.changed).toBe(true);
  expect(saved.checkpoint).toEqual(f.assets.checkpoint);
  expect(await fs.readFile(saved.path, "utf8")).toBe(JSON.stringify(f.assets.payload));
  const first = await fs.stat(saved.path, { bigint: true });
  const retry = await saveActionHistoryCheckpointAssets(f.options, f.catalog);
  expect(retry.registrationChanged).toBe(false);
  expect(retry.changed).toBe(false);
  const after = await fs.stat(saved.path, { bigint: true });
  expect([after.dev, after.ino, after.mtimeNs, after.ctimeNs]).toEqual([
    first.dev,
    first.ino,
    first.mtimeNs,
    first.ctimeNs,
  ]);
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
  await reserveRegisteredRecoveryCheckpointImages(f.options);
  expect((await retainRegisteredRecoveryCheckpointImages(f.options)).state).toBe("retained");
});
it("refuses an undersized derived manifest before asset registration", async () => {
  const f = await fixture("rebase", false);
  await expect(
    saveActionHistoryCheckpointAssets({ ...f.options, assetMaxBytes: 1 }, f.catalog),
  ).rejects.toThrow("exceeds its limit");
  const { schemaId: _, ...key } = f.options.expected;
  expect(await readRecoveryAssetCheckpoint(f.db, key)).toBeNull();
});
it("keeps committed asset metadata after save refusal and completes a fresh retry", async () => {
  const f = await fixture("rebase", false);
  const before = await inspectAssetManifest(f.db, f.prior);
  let count = 0;
  const options = {
    ...f.options,
    createValidationDatabase: async () => {
      if (++count === 3) throw Error("Interrupted asset file validation");
      return createTestDB();
    },
  };
  await expect(saveActionHistoryCheckpointAssets(options, f.catalog)).rejects.toThrow(
    "Interrupted asset file validation",
  );
  const { schemaId: _, ...key } = f.options.expected;
  expect(await readRecoveryAssetCheckpoint(f.db, key)).toEqual(f.assets.checkpoint);
  expect(await inspectAssetManifest(f.db, f.prior)).toEqual(before);
  const saved = await saveActionHistoryCheckpointAssets(f.options, f.catalog);
  expect(saved.registrationChanged).toBe(false);
  expect(saved.changed).toBe(true);
});
it("owns asset-save options and catalog before asynchronous source loading", async () => {
  const f = await fixture("rebase", false);
  const options = { ...f.options, expected: { ...f.options.expected } };
  const catalog = structuredClone(f.catalog);
  const pending = saveActionHistoryCheckpointAssets(options, catalog);
  options.root = join(root, "redirected");
  options.assetMaxBytes = 1;
  options.localMaxBytes = 1;
  options.expected.deviceId = "changed";
  options.createValidationDatabase = async () => {
    throw Error("Changed factory");
  };
  catalog.entries.length = 0;
  expect((await pending).checkpoint).toEqual(f.assets.checkpoint);
});
it("refuses a matching-byte source replacement between asset registration and publication", async () => {
  const f = await fixture("rebase", false);
  const source = join(root, ".kozane/recovery/actions", `${f.checkpoints.actions.sha256}.json`);
  let replaced = false;
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        const result = await work(tx);
        if (
          !replaced &&
          result &&
          typeof result === "object" &&
          "checkpoint" in result &&
          "changed" in result
        ) {
          replaced = true;
          const bytes = await fs.readFile(source);
          await fs.rename(source, `${source}.prior`);
          await fs.writeFile(source, bytes);
        }
        return result;
      }),
  });
  await expect(saveActionHistoryCheckpointAssets({ ...f.options, db }, f.catalog)).rejects.toThrow(
    "source file changed",
  );
  expect(replaced).toBe(true);
  expect(
    existsSync(
      join(root, ".kozane/recovery/asset-manifests", `${f.assets.checkpoint.sha256}.json`),
    ),
  ).toBe(false);
  expect((await saveActionHistoryCheckpointAssets(f.options, f.catalog)).registrationChanged).toBe(
    false,
  );
});
it("refuses source catalog changes after asset registration before publishing a manifest", async () => {
  const f = await fixture("rebase", false);
  let changed = false;
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        const result = await work(tx);
        if (
          !changed &&
          result &&
          typeof result === "object" &&
          "checkpoint" in result &&
          "changed" in result
        ) {
          changed = true;
          await tx.run(
            sql`UPDATE local_recovery_actions SET descriptor=json_set(descriptor,'$.sha256',${"f".repeat(64)})`,
          );
        }
        return result;
      }),
  });
  await expect(saveActionHistoryCheckpointAssets({ ...f.options, db }, f.catalog)).rejects.toThrow(
    "source catalogs changed",
  );
  expect(changed).toBe(true);
  expect(
    existsSync(
      join(root, ".kozane/recovery/asset-manifests", `${f.assets.checkpoint.sha256}.json`),
    ),
  ).toBe(false);
  await f.db.run(
    sql`UPDATE local_recovery_actions SET descriptor=${JSON.stringify(f.checkpoints.actions)}`,
  );
  expect((await saveActionHistoryCheckpointAssets(f.options, f.catalog)).registrationChanged).toBe(
    false,
  );
});
it("registers and saves derived assets with isolated WASM validation", async () => {
  const f = await fixture("rebase", false);
  const { createTestDB: createWasm } =
    await import("../../../../../scripts/database-parity/node-db.js");
  const saved = await saveActionHistoryCheckpointAssets(
    {
      ...f.options,
      createValidationDatabase: async () => (await createWasm()) as unknown as typeof f.db,
    },
    f.catalog,
  );
  expect(saved.registrationChanged).toBe(true);
  expect(saved.checkpoint).toEqual(f.assets.checkpoint);
});
it("saves assets from a fresh process without captured arrays or image reads", async () => {
  const f = await fixture("rebase", false);
  await fs.rename(join(root, ".kozane/assets/images"), join(root, ".kozane/assets/images.offline"));
  const request = join(root, "asset-save-expectations.json");
  await fs.writeFile(
    request,
    JSON.stringify({
      url: `file:${join(root, "catalog.sqlite")}`,
      root,
      expected: f.checkpointOptions.expected,
      limits: f.checkpointOptions.limits,
      catalog: f.catalog,
      assetCheckpoint: f.assets.checkpoint,
      save: true,
    }),
  );
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  expect(
    execFileSync(
      process.execPath,
      [
        "--import",
        loader,
        resolve("packages/kozane/src/test-utils/saved-checkpoint-assets-worker.ts"),
        request,
      ],
      { encoding: "utf8", timeout: 15000 },
    ),
  ).toContain("Saved checkpoint assets without captured arrays or image reads");
});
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
