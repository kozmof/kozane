import { unloggedSharedWrite } from "../../test-utils/unlogged-shared-write.js";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { brandDb } from "../../db/tx.js";
import * as schema from "../../db/schema.js";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
  createServiceContext,
} from "@kozane/core/database";
import {
  rememberActionHistoryCheckpoint,
  rememberSharedRecoveryActionArchiveCheckpoint,
  rememberSharedRecoveryRunArchiveCheckpoint,
  rememberRecoveryAssetCheckpoint,
  rememberRunArchiveAssetCheckpoint,
  inspectRecoveryStagingDestination,
  captureActiveRecoveryCheckpoint,
} from "@kozane/core/recovery";
import {
  composeActionsV3,
  createServiceActionRegistryV3,
  createActionBindings,
  createActionHistoryCaptureHooks,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import {
  saveRegisteredActionHistoryCheckpointPayloads,
  loadRegisteredActionHistoryCheckpointPayloads,
} from "./action-history-checkpoint-payloads.js";
import { createTestDB } from "../../test-utils/db.js";
import {
  createRecoveryValidationFactory,
  recoveryTestTimeouts,
} from "../../test-utils/recovery-validation-database.js";
import { actionHistoryBundleFixture } from "../../test-utils/action-history-bundle.js";
import { archiveImageNames } from "../../test-utils/action-history-archive-images.js";
import { reserveAssetManifest, inspectAssetManifest } from "../../db/api/asset-manifest.js";
import { saveRegisteredActionHistoryRecoveryBundle } from "./action-history-recovery-bundle.js";
import { registeredRecoveryDestinationImageOwner } from "./recovery-image-installation.js";
import * as installations from "./recovery-bundle-installation.js";
import * as artifacts from "./staged-recovery-bundle.js";
import * as payloadFiles from "./recovery-payload-files.js";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import { collectUnusedImages } from "./image-assets.js";
import {
  installStagedRecoveryActionHistory,
  installStagedRecoveryMaterialization,
  verifyStagedRecoveryActivation,
  blockStagedRecoveryWrites,
  activateStagedRecoveryEpoch,
  activateStagedRecoveryDestination,
} from "./recovery-action-history-installation.js";

vi.mock("./recovery-bundle-installation.js", async (original) => ({
  ...(await original<typeof import("./recovery-bundle-installation.js")>()),
}));
vi.mock("./staged-recovery-bundle.js", async (original) => ({
  ...(await original<typeof import("./staged-recovery-bundle.js")>()),
}));
vi.mock("./recovery-payload-files.js", async (original) => ({
  ...(await original<typeof import("./recovery-payload-files.js")>()),
}));
vi.setConfig(recoveryTestTimeouts);
let root: string;
const openValidationDatabase = createRecoveryValidationFactory();
const validationDatabases: Awaited<ReturnType<typeof openValidationDatabase>>[] = [];
async function validationDatabase() {
  const opened = await openValidationDatabase();
  validationDatabases.push(opened);
  return opened.db;
}
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-canonical-recovery-staging-"));
});
afterEach(async () => {
  for (const opened of validationDatabases.splice(0)) opened.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture(mode: "complete" | "shared-only" = "complete", publish = true) {
  const sourceRoot = join(root, "source"),
    destinationRoot = join(root, "destination");
  await fs.mkdir(sourceRoot);
  await fs.mkdir(destinationRoot);
  const bytes = archiveImageNames.map((_, n) => Buffer.from(`<svg>${n + 1}</svg>`)),
    catalog = {
      version: 1 as const,
      entries: archiveImageNames.map((name, n) => ({
        name: `.kozane/assets/images/${name}`,
        byteLength: bytes[n].length,
        sha256: createHash("sha256").update(bytes[n]).digest("hex"),
      })),
    },
    source = await actionHistoryBundleFixture({ catalog }),
    db = await createTestDB(join(sourceRoot, "catalog.sqlite")),
    destination = await createTestDB(join(destinationRoot, "destination.sqlite"));
  await rememberActionHistoryCheckpoint(db, source.sources.checkpoints);
  await rememberSharedRecoveryActionArchiveCheckpoint(db, source.captured.actionArchive.checkpoint);
  await rememberSharedRecoveryRunArchiveCheckpoint(db, source.captured.runArchive.checkpoint);
  await rememberRecoveryAssetCheckpoint(db, source.assets.currentAssets.checkpoint);
  await rememberRunArchiveAssetCheckpoint(db, source.assets.runAssets.checkpoint);
  const prior = { kind: "transfer" as const, id: "source-transfer" };
  await reserveAssetManifest(db, prior, catalog);
  await fs.mkdir(join(sourceRoot, ".kozane", "assets", "images"), { recursive: true });
  for (const [n, entry] of catalog.entries.entries())
    await fs.writeFile(join(sourceRoot, entry.name), bytes[n]);
  const cp = source.sources.checkpoints,
    validate = vi.fn(validationDatabase),
    options = {
      root: sourceRoot,
      db,
      destination,
      destinationRoot,
      mode,
      expected: cp.local.identity,
      destinationExpected:
        mode === "complete"
          ? cp.local.identity
          : { ...cp.local.identity, deviceId: "receiving-device" },
      checkpoint: source.bundle.checkpoint,
      localMaxBytes: cp.local.byteLength,
      sharedMaxBytes: cp.shared.byteLength,
      executionMaxBytes: cp.executions.byteLength,
      actionMaxBytes: cp.actions.byteLength,
      actionArchiveMaxBytes: source.captured.actionArchive.checkpoint.byteLength,
      runArchiveMaxBytes: source.captured.runArchive.checkpoint.byteLength,
      assetMaxBytes: source.assets.currentAssets.checkpoint.byteLength,
      runAssetMaxBytes: source.assets.runAssets.checkpoint.byteLength,
      maxBytes: source.bundle.checkpoint.byteLength,
      createValidationDatabase: validate,
    };
  if (publish)
    await saveRegisteredActionHistoryRecoveryBundle({
      ...options,
      input: source.bundle.index,
      contents: source.contents,
    });
  validate.mockClear();
  const owner = async () =>
    registeredRecoveryDestinationImageOwner(
      await inspectRecoveryStagingDestination(
        destination,
        options.checkpoint,
        options.expected,
        options.destinationExpected,
        mode,
      ),
    );
  const destinationIndex = join(
      destinationRoot,
      ".kozane",
      "recovery",
      "staged-bundles",
      `${source.bundle.checkpoint.sha256}.json`,
    ),
    sourceLocal = join(sourceRoot, ".kozane", "recovery", "checkpoints", `${cp.local.sha256}.json`);
  return {
    source,
    db,
    destination,
    sourceRoot,
    destinationRoot,
    options,
    validate,
    catalog,
    bytes,
    prior,
    owner,
    destinationIndex,
    sourceLocal,
  };
}
async function count(db: Awaited<ReturnType<typeof createTestDB>>, table: string) {
  return (await db.values(sql`SELECT count(*) FROM ${sql.identifier(table)}`))[0][0];
}
async function writeActivationRequest(f: Awaited<ReturnType<typeof fixture>>) {
  const request = {
    checkpoint: f.options.checkpoint,
    expected: f.options.expected,
    destinationExpected: f.options.destinationExpected,
    mode: f.options.mode,
    localMaxBytes: f.options.localMaxBytes,
    sharedMaxBytes: f.options.sharedMaxBytes,
    executionMaxBytes: f.options.executionMaxBytes,
    actionMaxBytes: f.options.actionMaxBytes,
    actionArchiveMaxBytes: f.options.actionArchiveMaxBytes,
    runArchiveMaxBytes: f.options.runArchiveMaxBytes,
    assetMaxBytes: f.options.assetMaxBytes,
    runAssetMaxBytes: f.options.runAssetMaxBytes,
    maxBytes: f.options.maxBytes,
  };
  await fs.writeFile(join(f.destinationRoot, "activation-request.json"), JSON.stringify(request));
  return request;
}
function recoveryCliEntry() {
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  return process.env.KOZANE_CLI_TEST_BUILT === "1"
    ? [resolve("packages/kozane/dist/cli/index.js")]
    : ["--import", loader, resolve("packages/kozane/src/cli/index.ts")];
}
function runRecoveryCommand(
  destinationRoot: string,
  operation: "inspect" | "activate" | "history" | "origin",
  expectations: string,
  ...flags: string[]
) {
  return spawnSync(
    process.execPath,
    [...recoveryCliEntry(), "db", "recovery", operation, expectations, ...flags],
    {
      cwd: destinationRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        NO_COLOR: "1",
        DATABASE_URL: `file:${join(destinationRoot, "ignored-override.sqlite")}`,
        ...(operation === "activate"
          ? { TMPDIR: join(destinationRoot, "validation-scratch") }
          : {}),
      },
      timeout: 30000,
    },
  );
}
function runRecoveryCli(destinationRoot: string, expectations: string, ...flags: string[]) {
  return runRecoveryCommand(destinationRoot, "inspect", expectations, ...flags);
}
async function prepareRecoveryCli(f: Awaited<ReturnType<typeof fixture>>) {
  await fs.writeFile(
    join(f.destinationRoot, ".kozane/config.json"),
    JSON.stringify({ name: "Recovered", taskspace: { searchRoots: ["."] } }),
  );
  const request = await writeActivationRequest(f);
  const expectations = join(f.destinationRoot, "trusted-expectations.json");
  await fs.writeFile(expectations, JSON.stringify({ version: 1, ...request }));
  await fs.copyFile(
    join(f.destinationRoot, "destination.sqlite"),
    join(f.destinationRoot, ".kozane/kozane.db"),
  );
  await fs.mkdir(join(f.destinationRoot, "validation-scratch"));
  return expectations;
}
function recoveryOriginRequest(f: Awaited<ReturnType<typeof fixture>>) {
  // Independently retained source metadata, never read from the destination being checked.
  const original = f.source.contents.originalActions.actions.find(
    (action) => action.id === "image-root",
  )!;
  return {
    version: 1,
    capture: {
      id: "origin",
      source: "origin",
      deviceId: original.deviceId,
      epochId: original.epochId,
      hlc: original.hlc,
      schemaVersion: migrations.at(-1)!.idx,
    },
    invocation: {
      id: original.id,
      kind: original.kind,
      contractVersion: original.contractVersion,
      input: original.input,
    },
    generated: original.generated,
  };
}
async function interruptRecoveryCli(
  destinationRoot: string,
  expectations: string,
  resumeAfter?: () => Promise<void>,
  inspection?: { operation: "history" | "origin"; argument: string; exitCode?: 0 | 1 },
) {
  const boundary = inspection ? "history-snapshot" : "history-committed";
  return new Promise<string>((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        resolve("packages/kozane/src/test-utils/recovery-cli-interruption.mjs"),
        ...recoveryCliEntry(),
        "db",
        "recovery",
        inspection?.operation ?? "activate",
        expectations,
        ...(inspection ? [inspection.argument] : ["--apply"]),
        "--json",
      ],
      {
        cwd: destinationRoot,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: {
          ...process.env,
          TMPDIR: join(destinationRoot, "validation-scratch"),
          KOZANE_RECOVERY_CLI_TEST_ROOT: destinationRoot,
          KOZANE_RECOVERY_CLI_TEST_BOUNDARY: boundary,
        },
      },
    );
    let output = "",
      reached = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
    child.stdout!.on("data", (bytes) => {
      output += bytes;
    });
    child.stderr!.on("data", (bytes) => {
      output += bytes;
    });
    child.on("message", (message: { boundary?: string }) => {
      if (message.boundary === boundary) {
        reached = true;
        if (resumeAfter) {
          Promise.resolve()
            .then(resumeAfter)
            .then(() => child.send("resume"))
            .catch((error) => {
              child.kill("SIGKILL");
              reject(error);
            });
        } else child.kill("SIGKILL");
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (
        reached &&
        (resumeAfter
          ? code === (inspection?.exitCode ?? (inspection ? 0 : 1)) && signal === null
          : signal === "SIGKILL")
      )
        done(output);
      else
        reject(
          Error(
            `Recovery CLI did not complete its ${boundary} boundary: ${code}/${signal}\n${output}`,
          ),
        );
    });
  });
}
async function runRecoveryWorker(
  destinationRoot: string,
  operation: string,
  stop = "",
  atBoundary?: () => Promise<void>,
  worker = "recovery-capture-crash-worker.ts",
  resumeAtBoundary = false,
) {
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  await new Promise<void>((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--expose-gc",
        "--import",
        loader,
        resolve("packages/kozane/src/test-utils", worker),
        destinationRoot,
        operation,
        stop,
      ],
      {
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: { ...process.env, KOZANE_MEMORY_MODE: "0" },
      },
    );
    let output = "",
      reached = false,
      complete = false,
      boundaryFailure: unknown;
    const timer = setTimeout(
      () => {
        boundaryFailure = Error(`Timed out during recovery ${operation} at ${stop}\n${output}`);
        child.kill("SIGKILL");
      },
      resumeAtBoundary ? 40000 : 20000,
    );
    child.stdout!.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr!.on("data", (chunk) => {
      output += chunk;
    });
    child.on("message", (message: { boundary?: string; complete?: boolean }) => {
      if (stop && message.boundary === stop && !reached) {
        reached = true;
        Promise.resolve()
          .then(atBoundary)
          .then(() => {
            if (resumeAtBoundary) child.send("resume");
            else child.kill("SIGKILL");
          })
          .catch((error) => {
            boundaryFailure = error;
            child.kill("SIGKILL");
          });
      }
      if (message.complete) complete = true;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (boundaryFailure) reject(boundaryFailure);
      else if (
        stop && !resumeAtBoundary
          ? reached && signal === "SIGKILL"
          : complete && code === 0 && (!stop || reached)
      )
        done();
      else
        reject(
          Error(`Unexpected recovery ${operation} exit ${code}/${signal} at ${stop}\n${output}`),
        );
    });
  });
}
async function recoveryState(destinationRoot: string, databaseFile = "destination.sqlite") {
  const connection = createClient({
    url: `file:${join(destinationRoot, databaseFile)}`,
    intMode: "bigint",
  });
  try {
    const definitions = (
      await connection.execute(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name",
      )
    ).rows.map((row) => ({ ...row }));
    const tables: Record<string, Record<string, unknown>[]> = {};
    for (const definition of definitions.filter((row) => row.type === "table")) {
      const name = String(definition.name).replaceAll('"', '""');
      tables[String(definition.name)] = (
        await connection.execute(`SELECT * FROM "${name}" ORDER BY 1`)
      ).rows.map((row) => ({ ...row }));
    }
    expect((await connection.execute("PRAGMA integrity_check")).rows[0].integrity_check).toBe("ok");
    expect((await connection.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
    return { definitions, tables };
  } finally {
    connection.close();
  }
}
it.each(["complete", "shared-only"] as const)(
  "stages canonical %s rows, all required images and nine artifacts",
  async (mode) => {
    const f = await fixture(mode),
      result = await stage(f.options);
    expect(result).toMatchObject({
      localChanged: mode === "complete",
      sharedChanged: true,
      imagesChanged: true,
      artifactsChanged: true,
      changed: true,
    });
    expect(result.bundle.contents).toEqual(f.source.contents);
    expect(result.bundle.mode).toBe(mode);
    expect(result.bundle.destinationIdentity).toEqual(f.options.destinationExpected);
    expect(await count(f.destination, "action")).toBe(0);
    expect(await count(f.destination, "card")).toBe(2);
    expect(
      (
        await f.destination.values(
          sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id='retained'`,
        )
      )[0],
    ).toMatchObject({ 0: "9223372036854775807", 1: "-9223372036854775808" });
    expect(await count(f.destination, "local_recovery_installation")).toBe(
      mode === "complete" ? 1 : 0,
    );
    expect(await count(f.destination, "shared_recovery_installation")).toBe(
      mode === "complete" ? 1 : 0,
    );
    expect(await count(f.destination, "shared_only_recovery_installation")).toBe(
      mode === "shared-only" ? 1 : 0,
    );
    expect(await count(f.destination, "taskspace_local")).toBe(mode === "complete" ? 1 : 0);
    expect(await count(f.destination, "local_image_upload")).toBe(mode === "complete" ? 1 : 0);
    expect(await count(f.destination, "local_recovery_checkpoint")).toBe(0);
    expect((await inspectAssetManifest(f.destination, result.bundle.owner)).record.state).toBe(
      "retained",
    );
    expect((await inspectAssetManifest(f.db, f.prior)).record.state).toBe("pending");
    await collectUnusedImages(
      f.destinationRoot,
      f.destination,
      Date.now() + 1000 * 60 * 60 * 24 * 100,
    );
    for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10])
      expect(await fs.readFile(join(f.destinationRoot, f.catalog.entries[index].name))).toEqual(
        f.bytes[index],
      );
    expect(
      (await fs.readdir(join(f.destinationRoot, ".kozane", "recovery", "staged-bundles"))).filter(
        (name) => name.endsWith(".json"),
      ),
    ).toHaveLength(9);
  },
  120_000,
);
it("revalidates completed artifacts without source access and preserves later receiving edits", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later receiving edit' WHERE id='retained'`,
  );
  await f.destination.run(
    sql`INSERT INTO taskspace_local VALUES('later','receiving/path','workspace_relative',9007199254740995)`,
  );
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const read = vi.fn(async () => {
      throw Error("Source is offline");
    }),
    write = vi.fn(async () => {
      throw Error("Source is offline");
    }),
    unavailable = createDatabaseAdapter(new Proxy(f.db, {}), { read, write });
  const result = await stage({ ...f.options, db: unavailable });
  expect(result).toMatchObject({
    localChanged: false,
    sharedChanged: false,
    imagesChanged: false,
    artifactsChanged: false,
    changed: false,
  });
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(
    (await f.destination.values(sql`SELECT content FROM card WHERE id='retained'`))[0][0],
  ).toBe("Later receiving edit");
  expect(
    (
      await f.destination.values(
        sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id='later'`,
      )
    )[0],
  ).toMatchObject({ 0: "receiving/path", 1: "9007199254740995" });
}, 120_000);
it("resumes after local staging without replaying later local observations", async () => {
  const f = await fixture(),
    failure = Error("Shared staging interrupted");
  vi.spyOn(installations, "installRegisteredRecoveryBundleSharedSnapshot").mockRejectedValueOnce(
    failure,
  );
  await expect(stage(f.options)).rejects.toBe(failure);
  expect(await count(f.destination, "local_recovery_installation")).toBe(1);
  expect(await count(f.destination, "shared_recovery_installation")).toBe(0);
  expect(await count(f.destination, "card")).toBe(0);
  await f.destination.run(
    sql`UPDATE taskspace_local SET path='later/local',last_seen_at=9007199254740995`,
  );
  const result = await stage(f.options);
  expect(result.localChanged).toBe(false);
  expect(result.sharedChanged).toBe(true);
  expect(
    (
      await f.destination.values(sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local`)
    )[0],
  ).toMatchObject({ 0: "later/local", 1: "9007199254740995" });
}, 120_000);
it("keeps staged rows and pending pins after an image conflict and resumes after explicit review", async () => {
  const f = await fixture(),
    path = join(f.destinationRoot, f.catalog.entries[0].name);
  await fs.mkdir(join(f.destinationRoot, ".kozane", "assets", "images"), { recursive: true });
  await fs.writeFile(path, "Conflicting bytes");
  await expect(stage(f.options)).rejects.toThrow();
  expect(await count(f.destination, "card")).toBe(2);
  expect((await inspectAssetManifest(f.destination, await f.owner())).record.state).toBe("pending");
  expect(await fs.readFile(path, "utf8")).toBe("Conflicting bytes");
  expect(existsSync(f.destinationIndex)).toBe(false);
  await fs.rm(path);
  const result = await stage(f.options);
  expect(result.localChanged).toBe(false);
  expect(result.sharedChanged).toBe(false);
  expect(result.imagesChanged).toBe(true);
  expect(result.artifactsChanged).toBe(true);
}, 120_000);
it("accepts a freshly verified completed artifact set after its earlier retention commit failed", async () => {
  const f = await fixture();
  let failed = false;
  const destination = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.destination, async (tx) => {
        const result = await work(tx);
        if ((result as any)?.index && (result as any)?.copied === 9) {
          failed = true;
          await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
        }
        return result;
      }),
  });
  await expect(stage({ ...f.options, destination })).rejects.toThrow();
  expect(failed).toBe(true);
  expect(existsSync(f.destinationIndex)).toBe(true);
  expect((await inspectAssetManifest(f.destination, await f.owner())).record.state).toBe(
    "retained",
  );
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  expect((await stage(f.options)).changed).toBe(false);
}, 120_000);
it("withholds success after final staged verification fails and verifies the completed retry", async () => {
  const f = await fixture(),
    failure = Error("Final staged verification failed");
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockRejectedValueOnce(failure);
  await expect(stage(f.options)).rejects.toBe(failure);
  expect(existsSync(f.destinationIndex)).toBe(true);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  expect((await stage(f.options)).changed).toBe(false);
}, 120_000);
it("refuses matching-byte source replacement between durable row stages", async () => {
  const f = await fixture(),
    original = installations.installRegisteredRecoveryBundleSharedSnapshot;
  vi.spyOn(installations, "installRegisteredRecoveryBundleSharedSnapshot").mockImplementationOnce(
    async (options) => {
      const bytes = await fs.readFile(f.sourceLocal);
      await fs.rename(f.sourceLocal, `${f.sourceLocal}.prior`);
      await fs.writeFile(f.sourceLocal, bytes);
      return original(options);
    },
  );
  await expect(stage(f.options)).rejects.toThrow("identity changed");
  expect(existsSync(f.destinationIndex)).toBe(false);
  expect(await count(f.destination, "local_recovery_installation")).toBe(1);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later edit' WHERE id='retained'`,
  );
  const result = await stage(f.options);
  expect(result.localChanged).toBe(false);
  expect(result.sharedChanged).toBe(false);
  expect(
    (await f.destination.values(sql`SELECT content FROM card WHERE id='retained'`))[0][0],
  ).toBe("Later edit");
}, 120_000);
it("owns mode, both identities, roots and callbacks before validation yields", async () => {
  const f = await fixture(),
    options = {
      ...f.options,
      checkpoint: structuredClone(f.options.checkpoint),
      expected: { ...f.options.expected },
      destinationExpected: { ...f.options.destinationExpected },
    };
  const sourceFactory = options.createValidationDatabase;
  options.createValidationDatabase = vi.fn(async () => {
    options.mode = "shared-only";
    options.destinationRoot = join(root, "redirected");
    options.destinationExpected.deviceId = "changed";
    options.expected.deviceId = "changed";
    (options.checkpoint as { sha256: string }).sha256 = "f".repeat(64);
    return sourceFactory();
  });
  const result = await stage(options);
  expect(result.bundle.mode).toBe("complete");
  expect(result.bundle.destinationIdentity).toEqual(f.options.destinationExpected);
  expect(existsSync(join(root, "redirected"))).toBe(false);
}, 120_000);
it("refuses source directory replacement during validation without installing destination rows", async () => {
  const f = await fixture(),
    directory = join(f.sourceRoot, ".kozane", "recovery");
  f.validate.mockImplementationOnce(async () => {
    await fs.rename(directory, `${directory}.prior`);
    await fs.mkdir(directory);
    return validationDatabase();
  });
  await expect(stage(f.options)).rejects.toThrow("directory changed");
  expect(await count(f.destination, "local_recovery_installation")).toBe(0);
  expect(await count(f.destination, "card")).toBe(0);
}, 120_000);
it("refuses temporary destination artifacts before installing rows or image pins", async () => {
  const f = await fixture(),
    directory = join(f.destinationRoot, ".kozane", "recovery", "staged-bundles"),
    pending = join(directory, `.pending-${f.source.assets.runAssets.checkpoint.sha256}.json`);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(pending, "Interrupted evidence");
  await expect(stage(f.options)).rejects.toThrow("needs review");
  expect(await count(f.destination, "card")).toBe(0);
  expect(await count(f.destination, "local_asset_manifest")).toBe(0);
  expect(await fs.readFile(pending, "utf8")).toBe("Interrupted evidence");
});
async function recoveryFiles(destinationRoot: string) {
  const result: Record<string, unknown> = {};
  const visit = async (directory: string) => {
    for (const entry of await fs.readdir(join(destinationRoot, directory), {
      withFileTypes: true,
    })) {
      const relative = join(directory, entry.name);
      if (entry.isDirectory()) await visit(relative);
      else {
        const path = join(destinationRoot, relative);
        const stat = await fs.lstat(path, { bigint: true });
        result[relative] = {
          identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs],
          bytes: (await fs.readFile(path)).toString("hex"),
        };
      }
    }
  };
  await visit(".kozane");
  return result;
}
it.each(["complete", "shared-only"] as const)(
  "activates staged %s recovery through the CLI and preserves matching retries",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const databaseFile = ".kozane/kozane.db";
    const before = await recoveryState(f.destinationRoot, databaseFile);
    const files = await recoveryFiles(f.destinationRoot);
    const denied = runRecoveryCommand(f.destinationRoot, "activate", expectations, "--json");
    expect(denied.status).toBe(1);
    expect(denied.stderr).toContain("--apply");
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    const activated = runRecoveryCommand(
      f.destinationRoot,
      "activate",
      expectations,
      "--apply",
      "--json",
    );
    expect(activated.status, activated.stderr).toBe(0);
    expect(JSON.parse(activated.stdout)).toMatchObject({
      phase: "active",
      mode,
      effectSetCount: 1,
      destinationIdentity: f.options.destinationExpected,
      changed: true,
      historyChanged: true,
      materializationChanged: true,
      writeBlockChanged: true,
      activationChanged: true,
    });
    const finished = await recoveryState(f.destinationRoot, databaseFile);
    expect(finished.definitions).toEqual(before.definitions);
    for (const [table, rows] of Object.entries(before.tables))
      if (
        ![
          "action",
          "action_effect_set",
          "action_execution",
          "action_effect",
          "sqlite_sequence",
          "recovery_materialization_installation",
          "recovery_write_block",
          "recovery_epoch_activation",
          "recovery_materialization",
          "action_workspace_run_context",
        ].includes(table)
      )
        expect(finished.tables[table]).toEqual(rows);
    expect(finished.tables.action).toHaveLength(4);
    const contexts = f.source.captured.runArchive.payload.effectSets.map((run) => {
      const context = {
        version: 2,
        identity: {
          workspaceId: f.options.destinationExpected.workspaceId,
          deviceId: f.options.destinationExpected.deviceId,
          epochId: f.options.destinationExpected.epochId,
        },
        baseline: run.history.history.baseline,
      };
      return {
        effect_set_id: run.id,
        descriptor: JSON.stringify({
          ...context,
          sha256: createHash("sha256").update(JSON.stringify(context)).digest("hex"),
        }),
      };
    });
    expect(finished.tables.action_workspace_run_context).toHaveLength(contexts.length);
    expect(finished.tables.action_workspace_run_context).toEqual(expect.arrayContaining(contexts));
    expect(finished.tables.recovery_epoch_activation).toHaveLength(1);
    const retried = runRecoveryCommand(
      f.destinationRoot,
      "activate",
      expectations,
      "--apply",
      "--json",
    );
    expect(retried.status, retried.stderr).toBe(0);
    expect(JSON.parse(retried.stdout)).toMatchObject({
      phase: "active",
      changed: false,
      historyChanged: false,
      materializationChanged: false,
      writeBlockChanged: false,
      activationChanged: false,
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(finished);
    const afterFiles = await recoveryFiles(f.destinationRoot);
    delete files[databaseFile];
    delete afterFiles[databaseFile];
    expect(afterFiles).toEqual(files);
    const inspection = runRecoveryCli(f.destinationRoot, expectations, "--json");
    expect(inspection.status, inspection.stderr).toBe(0);
    expect(JSON.parse(inspection.stdout).phase).toBe("active");
    const client = createClient({ url: `file:${join(f.destinationRoot, databaseFile)}` });
    try {
      await expect(
        client.execute("INSERT INTO scope VALUES('uncaptured','Refused')"),
      ).rejects.toThrow();
      const schemaVersion = migrations.at(-1)!.idx;
      const db = brandDb(drizzle(client, { schema }));
      const recover = async () => {
        throw Error("Unexpected filesystem recovery");
      };
      const registry = createServiceActionRegistryV3({
        "taskspaces.createFile": { recover },
        "taskspaces.saveFile": { recover },
        "taskspaces.createDirectory": { recover },
        "taskspaces.renameEntry": { recover },
        "taskspaces.removeEntry": { recover },
      });
      await composeActionsV3({
        db,
        registry,
        schemaVersion,
        id: "cli-activation-root",
        value: createServiceContext(),
        readers: {},
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => "cli-activation-child",
          now: () => {
            throw Error("Unexpected clock");
          },
        }),
        operation: async (actions) => {
          await actions.dispatch(["rename"], "namespaces.rename", {
            args: { namespaceId: "n" },
            body: { name: "After CLI activation" },
          });
        },
        ...createActionHistoryCaptureHooks({
          id: "cli-activation-set",
          source: "origin",
          deviceId: f.options.destinationExpected.deviceId,
          epochId: f.options.destinationExpected.epochId,
          schemaVersion,
          hlc: "cli:0",
        }),
      });
    } finally {
      client.close();
    }
    const captured = await recoveryState(f.destinationRoot, databaseFile);
    const history = runRecoveryCommand(
      f.destinationRoot,
      "history",
      expectations,
      "cli-activation-root",
      "--json",
    );
    expect(history.status, history.stderr).toBe(0);
    expect(JSON.parse(history.stdout)).toMatchObject({
      phase: "active",
      effectSetCount: 2,
      rootId: "cli-activation-root",
      status: "retained",
      root: { kind: "system.compose", contractVersion: 3, actionCount: 2 },
      effectSets: [
        { id: "cli-activation-set", source: "origin", executionCount: 2, effectCount: 1 },
      ],
      selectedEffectSets: [{ id: "cli-activation-set", ordinal: 1 }],
    });
    expect(history.stdout).not.toContain("After CLI activation");
    const acknowledged = runRecoveryCommand(
      f.destinationRoot,
      "activate",
      expectations,
      "--apply",
      "--json",
    );
    expect(acknowledged.status, acknowledged.stderr).toBe(0);
    expect(JSON.parse(acknowledged.stdout)).toMatchObject({
      phase: "active",
      changed: false,
      effectSetCount: 2,
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(captured);
    expect(
      (await fs.readdir(join(f.destinationRoot, "validation-scratch"))).filter((name) =>
        name.startsWith("kozane-recovery-validation-"),
      ),
    ).toEqual([]);
    expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "inspects retained %s root history through the CLI without exposing payloads or changing state",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const databaseFile = ".kozane/kozane.db";
    const inspect = (id: string, ...flags: string[]) =>
      runRecoveryCommand(f.destinationRoot, "history", expectations, id, ...flags);
    const staged = await recoveryState(f.destinationRoot, databaseFile);
    const stagedFiles = await recoveryFiles(f.destinationRoot);
    const missing = inspect("image-root", "--json");
    expect(missing.status, missing.stderr).toBe(0);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      phase: "staged",
      rootId: "image-root",
      status: "absent",
      root: null,
      effectSets: [],
      // The trusted bundle selection is already known before history installation.
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(staged);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(stagedFiles);
    const options = { ...f.options, root: f.destinationRoot, db: f.destination };
    await activateStagedRecoveryDestination(options);
    await fs.copyFile(
      join(f.destinationRoot, "destination.sqlite"),
      join(f.destinationRoot, databaseFile),
    );
    const before = await recoveryState(f.destinationRoot, databaseFile);
    const files = await recoveryFiles(f.destinationRoot);
    const selected = inspect("image-root", "--json");
    expect(selected.status, selected.stderr).toBe(0);
    expect(JSON.parse(selected.stdout)).toMatchObject({
      phase: "active",
      status: "retained",
      root: {
        kind: "root",
        contractVersion: 1,
        deviceId: "device",
        sequence: "9007199254740993",
        actionCount: 3,
      },
      effectSets: [
        { id: "later", source: "rebase", executionCount: 2 },
        { id: "origin", source: "origin", executionCount: 3 },
      ],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    const unselected = inspect("unselected-image-root", "--json");
    expect(unselected.status, unselected.stderr).toBe(0);
    expect(JSON.parse(unselected.stdout)).toMatchObject({
      status: "retained",
      root: { kind: "extra", actionCount: 1 },
      effectSets: [{ id: "unselected-origin", source: "origin" }],
      selectedEffectSets: [],
    });
    const absent = inspect("never-recorded", "--json");
    expect(absent.status, absent.stderr).toBe(0);
    expect(JSON.parse(absent.stdout)).toMatchObject({
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [],
    });
    for (const id of ["generated-1", " "]) {
      const refused = inspect(id, "--json");
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
    }
    const text = inspect("image-root");
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain("Original sequence: 9007199254740993");
    expect(text.stdout).toContain("Selected set: later (ordinal 0)");
    for (const output of [selected.stdout, unselected.stdout, text.stdout])
      for (const privateField of [
        "kozane-image:",
        '"input"',
        '"generated"',
        '"before"',
        '"after"',
        '"projection"',
      ])
        expect(output).not.toContain(privateField);
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
    expect(await fs.readdir(join(f.destinationRoot, "validation-scratch"))).toEqual([]);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "matches trusted %s origin requests through the CLI without exposing payloads or changing state",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const originFile = join(f.destinationRoot, "trusted-origin.json");
    const request = recoveryOriginRequest(f);
    await fs.writeFile(originFile, JSON.stringify(request));
    const inspect = (...flags: string[]) =>
      runRecoveryCommand(f.destinationRoot, "origin", expectations, originFile, ...flags);
    const databaseFile = ".kozane/kozane.db";
    const staged = await recoveryState(f.destinationRoot, databaseFile);
    const stagedFiles = await recoveryFiles(f.destinationRoot);
    const missing = inspect("--json");
    expect(missing.status, missing.stderr).toBe(0);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      phase: "staged",
      rootId: "image-root",
      originEffectSetId: "origin",
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(staged);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(stagedFiles);
    await activateStagedRecoveryDestination({
      ...f.options,
      root: f.destinationRoot,
      db: f.destination,
    });
    await fs.copyFile(
      join(f.destinationRoot, "destination.sqlite"),
      join(f.destinationRoot, databaseFile),
    );
    const before = await recoveryState(f.destinationRoot, databaseFile);
    const files = await recoveryFiles(f.destinationRoot);
    const matched = inspect("--json");
    expect(matched.status, matched.stderr).toBe(0);
    expect(JSON.parse(matched.stdout)).toMatchObject({
      phase: "active",
      status: "recorded",
      rootId: "image-root",
      originEffectSetId: "origin",
      root: { sequence: "9007199254740993", actionCount: 3 },
      effectSets: [
        { id: "later", source: "rebase" },
        { id: "origin", source: "origin" },
      ],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    const text = inspect();
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain("History: recorded");
    expect(text.stdout).toContain("Expected origin set: origin");
    for (const output of [matched.stdout, text.stdout])
      for (const hidden of [
        "kozane-image:",
        '"input"',
        '"generated"',
        '"before"',
        '"after"',
        '"projection"',
      ])
        expect(output).not.toContain(hidden);
    for (const conflict of [
      { ...request, capture: { ...request.capture, id: "later" } },
      { ...request, capture: { ...request.capture, deviceId: "foreign" } },
      { ...request, capture: { ...request.capture, source: "rebase" } },
      { ...request, generated: {} },
      { ...request, invocation: { ...request.invocation, input: { changed: "private-input" } } },
      { ...request, invocation: { ...request.invocation, id: "missing-root" } },
    ]) {
      await fs.writeFile(originFile, JSON.stringify(conflict));
      const refused = inspect("--json");
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).not.toContain("private-input");
    }
    await fs.writeFile(
      originFile,
      JSON.stringify({
        ...request,
        capture: { ...request.capture, id: "unused-set" },
        invocation: {
          id: "unused-root",
          kind: "system.repair",
          contractVersion: 3,
          input: { args: {}, body: { target: "inventories" } },
        },
        generated: {},
      }),
    );
    const absent = inspect("--json");
    expect(absent.status, absent.stderr).toBe(0);
    expect(JSON.parse(absent.stdout)).toMatchObject({
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [],
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
    expect(await fs.readdir(join(f.destinationRoot, "validation-scratch"))).toEqual([]);
  },
  120_000,
);
it.each(["history", "origin"] as const)(
  "keeps CLI %s lookup in its inspected snapshot while another connection activates",
  async (operation) => {
    const f = await fixture("shared-only");
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const argument =
      operation === "history" ? "image-root" : join(f.destinationRoot, "trusted-origin.json");
    if (operation === "origin")
      await fs.writeFile(argument, JSON.stringify(recoveryOriginRequest(f)));
    const databaseFile = ".kozane/kozane.db";
    const setup = createClient({ url: `file:${join(f.destinationRoot, databaseFile)}` });
    try {
      await setup.execute("PRAGMA journal_mode=WAL");
    } finally {
      setup.close();
    }
    const files = await recoveryFiles(f.destinationRoot);
    let committed: Awaited<ReturnType<typeof recoveryState>> | undefined;
    const output = await interruptRecoveryCli(
      f.destinationRoot,
      expectations,
      async () => {
        const client = createClient({ url: `file:${join(f.destinationRoot, databaseFile)}` });
        try {
          await activateStagedRecoveryDestination({
            ...f.options,
            root: f.destinationRoot,
            db: brandDb(drizzle(client, { schema })),
          });
        } finally {
          client.close();
        }
        committed = await recoveryState(f.destinationRoot, databaseFile);
        expect(committed.tables.action).toHaveLength(4);
        expect(committed.tables.recovery_epoch_activation).toHaveLength(1);
      },
      { operation, argument },
    );
    expect(JSON.parse(output)).toMatchObject({
      phase: "staged",
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    const current = runRecoveryCommand(
      f.destinationRoot,
      operation,
      expectations,
      argument,
      "--json",
    );
    expect(current.status, current.stderr).toBe(0);
    expect(JSON.parse(current.stdout)).toMatchObject({
      phase: "active",
      status: operation === "history" ? "retained" : "recorded",
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(committed);
    const afterFiles = await recoveryFiles(f.destinationRoot);
    // The concurrent writer owns SQLite's database and WAL sidecars. All managed
    // recovery artifacts and image identities must remain unchanged.
    for (const name of [databaseFile, `${databaseFile}-wal`, `${databaseFile}-shm`]) {
      delete files[name];
      delete afterFiles[name];
    }
    expect(afterFiles).toEqual(files);
  },
  120_000,
);
it("refuses replaced origin expectations after an actual CLI image read without changing state", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const expectations = await prepareRecoveryCli(f);
  const originFile = join(f.destinationRoot, "trusted-origin.json");
  const bytes = JSON.stringify({
    version: 1,
    capture: {
      id: "unused-set",
      source: "origin",
      deviceId: f.options.destinationExpected.deviceId,
      epochId: f.options.destinationExpected.epochId,
      hlc: "1:0",
      schemaVersion: migrations.at(-1)!.idx,
    },
    invocation: {
      id: "unused-root",
      kind: "system.repair",
      contractVersion: 3,
      input: { args: {}, body: { target: "inventories" } },
    },
    generated: {},
  });
  await fs.writeFile(originFile, bytes);
  const before = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  const files = await recoveryFiles(f.destinationRoot);
  const output = await interruptRecoveryCli(
    f.destinationRoot,
    expectations,
    async () => {
      await fs.rename(originFile, `${originFile}.prior`);
      await fs.writeFile(originFile, bytes);
    },
    { operation: "origin", argument: originFile, exitCode: 1 },
  );
  expect(output).toContain("expectations file identity changed");
  expect(output).not.toContain('"status"');
  expect(await fs.readFile(`${originFile}.prior`, "utf8")).toBe(bytes);
  const reviewed = runRecoveryCommand(
    f.destinationRoot,
    "origin",
    expectations,
    originFile,
    "--json",
  );
  expect(reviewed.status, reviewed.stderr).toBe(0);
  expect(JSON.parse(reviewed.stdout)).toMatchObject({ phase: "staged", status: "absent" });
  expect(await recoveryState(f.destinationRoot, ".kozane/kozane.db")).toEqual(before);
  expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
}, 120_000);
it("resumes CLI activation after process death preserves committed history", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const expectations = await prepareRecoveryCli(f);
  const databaseFile = ".kozane/kozane.db";
  const files = await recoveryFiles(f.destinationRoot);
  await interruptRecoveryCli(f.destinationRoot, expectations);
  const prefix = await recoveryState(f.destinationRoot, databaseFile);
  expect(prefix.tables.action).toHaveLength(4);
  expect(prefix.tables.recovery_materialization_installation).toEqual([]);
  expect(prefix.tables.recovery_write_block).toEqual([]);
  expect(prefix.tables.recovery_epoch_activation).toEqual([]);
  const completed = runRecoveryCommand(
    f.destinationRoot,
    "activate",
    expectations,
    "--apply",
    "--json",
  );
  expect(completed.status, completed.stderr).toBe(0);
  expect(JSON.parse(completed.stdout)).toMatchObject({
    phase: "active",
    historyChanged: false,
    materializationChanged: true,
    writeBlockChanged: true,
    activationChanged: true,
    changed: true,
  });
  const after = await recoveryState(f.destinationRoot, databaseFile);
  for (const table of [
    "action",
    "action_effect_set",
    "action_execution",
    "action_effect",
    "sqlite_sequence",
  ])
    expect(after.tables[table]).toEqual(prefix.tables[table]);
  const afterFiles = await recoveryFiles(f.destinationRoot);
  delete files[databaseFile];
  delete afterFiles[databaseFile];
  expect(afterFiles).toEqual(files);
}, 120_000);
it("refuses replaced CLI expectations before committing the next activation phase", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const expectations = await prepareRecoveryCli(f);
  const bytes = await fs.readFile(expectations);
  const output = await interruptRecoveryCli(f.destinationRoot, expectations, async () => {
    await fs.rename(expectations, `${expectations}.prior`);
    await fs.writeFile(expectations, bytes);
  });
  expect(output).toContain("Recovery expectations file identity changed");
  const prefix = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  expect(prefix.tables.action).toHaveLength(4);
  expect(prefix.tables.recovery_materialization_installation).toEqual([]);
  expect(prefix.tables.recovery_write_block).toEqual([]);
  expect(prefix.tables.recovery_epoch_activation).toEqual([]);
  const completed = runRecoveryCommand(
    f.destinationRoot,
    "activate",
    expectations,
    "--apply",
    "--json",
  );
  expect(completed.status, completed.stderr).toBe(0);
  expect(JSON.parse(completed.stdout)).toMatchObject({
    phase: "active",
    historyChanged: false,
    changed: true,
  });
  const after = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  for (const table of [
    "action",
    "action_effect_set",
    "action_execution",
    "action_effect",
    "sqlite_sequence",
  ])
    expect(after.tables[table]).toEqual(prefix.tables[table]);
  expect(await fs.readFile(`${expectations}.prior`)).toEqual(bytes);
  expect(
    (await fs.readdir(join(f.destinationRoot, "validation-scratch"))).filter((name) =>
      name.startsWith("kozane-recovery-validation-"),
    ),
  ).toEqual([]);
}, 120_000);
it.each(["complete", "shared-only"] as const)(
  "inspects staged %s recovery through the CLI without changing records or artifacts",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const { writeServerState } = await import("./runtime-state.js");
    await fs.writeFile(
      join(f.destinationRoot, ".kozane/config.json"),
      JSON.stringify({ name: "Recovered", taskspace: { searchRoots: ["."] } }),
    );
    writeServerState(f.destinationRoot, process.pid, {
      memory: true,
      databaseUrl: `file:${join(f.destinationRoot, "ignored-memory.sqlite")}`,
    });
    const request = await writeActivationRequest(f);
    const expectations = join(f.destinationRoot, "trusted-expectations.json");
    await fs.writeFile(expectations, JSON.stringify({ version: 1, ...request }));
    const databaseFile = ".kozane/kozane.db";
    const databasePath = join(f.destinationRoot, databaseFile);
    const options = { ...f.options, db: f.destination, root: f.destinationRoot };
    const check = async (phase: string) => {
      await fs.copyFile(join(f.destinationRoot, "destination.sqlite"), databasePath);
      const before = await recoveryState(f.destinationRoot, databaseFile);
      const files = await recoveryFiles(f.destinationRoot);
      const trustedBytes = await fs.readFile(expectations);
      const result = runRecoveryCli(f.destinationRoot, expectations, "--json");
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        phase,
        mode,
        destinationIdentity: f.options.destinationExpected,
        baselineId: "baseline",
        effectSetCount: 1,
      });
      expect(result.stdout).not.toContain("projection");
      expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
      expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
      expect(await fs.readFile(expectations)).toEqual(trustedBytes);
      expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
      expect(existsSync(join(f.destinationRoot, "ignored-memory.sqlite"))).toBe(false);
    };
    await check("staged");
    await installStagedRecoveryActionHistory(options);
    await check("history");
    await installStagedRecoveryMaterialization(options);
    await check("materialization");
    await blockStagedRecoveryWrites(options);
    await check("blocked");
    await activateStagedRecoveryEpoch(options);
    await check("active");
    const result = runRecoveryCli(f.destinationRoot, expectations);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Recovery phase: active");
    expect(result.stdout).toContain("Applied effect sets: 1");
  },
  120_000,
);
it("refuses recovery CLI failures without creating, migrating or repairing the destination", async () => {
  const f = await fixture("shared-only");
  const staged = await stage(f.options);
  await fs.writeFile(
    join(f.destinationRoot, ".kozane/config.json"),
    JSON.stringify({ name: "Recovered", taskspace: { searchRoots: ["."] } }),
  );
  const request = await writeActivationRequest(f);
  const expectations = join(f.destinationRoot, "trusted-expectations.json");
  await fs.writeFile(expectations, JSON.stringify({ version: 1, ...request }));
  const originFile = join(f.destinationRoot, "trusted-origin.json");
  await fs.writeFile(originFile, JSON.stringify(recoveryOriginRequest(f)));
  const databasePath = join(f.destinationRoot, ".kozane/kozane.db");
  let result = runRecoveryCli(f.destinationRoot, expectations);
  expect(result.status).toBe(1);
  expect(existsSync(databasePath)).toBe(false);
  await fs.copyFile(join(f.destinationRoot, "destination.sqlite"), databasePath);
  const before = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  const assertRefused = () => {
    const failed = runRecoveryCli(f.destinationRoot, expectations);
    expect(failed.status).toBe(1);
    expect(failed.stdout).toBe("");
    const history = runRecoveryCommand(
      f.destinationRoot,
      "history",
      expectations,
      "image-root",
      "--json",
    );
    expect(history.status).toBe(1);
    expect(history.stdout).toBe("");
    const origin = runRecoveryCommand(
      f.destinationRoot,
      "origin",
      expectations,
      originFile,
      "--json",
    );
    expect(origin.status).toBe(1);
    expect(origin.stdout).toBe("");
    return failed;
  };
  await fs.writeFile(expectations, JSON.stringify({ version: 2, ...request }));
  expect(assertRefused().stderr).toContain("Unsupported recovery expectations version");
  await fs.writeFile(expectations, JSON.stringify({ version: 1, ...request }));
  const prior = `${databasePath}.prior`;
  await fs.rename(databasePath, prior);
  await fs.symlink(prior, databasePath);
  expect(assertRefused().stderr).toContain("regular");
  await fs.unlink(databasePath);
  await fs.rename(prior, databasePath);
  const pending = join(
    f.destinationRoot,
    ".kozane/recovery/staged-bundles",
    `.pending-${request.checkpoint.sha256}.json`,
  );
  await fs.writeFile(pending, "Interrupted evidence");
  expect(assertRefused().stderr).toContain("Temporary");
  expect(await fs.readFile(pending, "utf8")).toBe("Interrupted evidence");
  await fs.unlink(pending);
  const image = join(f.destinationRoot, staged.bundle.index.manifest.entries[0].name);
  const originalImage = await fs.readFile(image);
  await fs.writeFile(image, "Changed bytes");
  assertRefused();
  await fs.mkdir(join(f.destinationRoot, "validation-scratch"));
  const refusedActivation = runRecoveryCommand(
    f.destinationRoot,
    "activate",
    expectations,
    "--apply",
  );
  expect(refusedActivation.status).toBe(1);
  expect(refusedActivation.stdout).toBe("");
  expect(await fs.readFile(image, "utf8")).toBe("Changed bytes");
  expect(await recoveryState(f.destinationRoot, ".kozane/kozane.db")).toEqual(before);
  result = runRecoveryCli(f.destinationRoot, expectations, "--apply");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("unknown option");
  await fs.writeFile(image, originalImage);
  const client = createClient({ url: `file:${databasePath}` });
  try {
    await client.execute(
      'DELETE FROM "__drizzle_migrations" WHERE created_at=(SELECT max(created_at) FROM "__drizzle_migrations")',
    );
  } finally {
    client.close();
  }
  const incomplete = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  expect(incomplete.tables.__drizzle_migrations).toHaveLength(
    before.tables.__drizzle_migrations.length - 1,
  );
  expect(assertRefused().stderr.toLowerCase()).toContain("migration");
  const incompleteActivation = runRecoveryCommand(
    f.destinationRoot,
    "activate",
    expectations,
    "--apply",
  );
  expect(incompleteActivation.status).toBe(1);
  expect(incompleteActivation.stderr.toLowerCase()).toContain("migration");
  expect(await recoveryState(f.destinationRoot, ".kozane/kozane.db")).toEqual(incomplete);
}, 120_000);
it.each(["complete", "shared-only"] as const)(
  "inspects staged %s activation progress from files without writers or validation allocation",
  async (mode) => {
    const f = await fixture(mode);
    const staged = await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const entry = staged.bundle.index.manifest.entries[0];
    const archive = join(f.destinationRoot, ".kozane/assets/images/.retained");
    await fs.mkdir(archive);
    await fs.rename(
      join(f.destinationRoot, entry.name),
      join(archive, entry.name.split("/").pop()!),
    );
    const files = await recoveryFiles(f.destinationRoot);
    const options = { ...f.options, db: f.destination, root: f.destinationRoot };
    let reads = 0;
    const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => {
        reads++;
        return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
      },
      write: async () => {
        throw Error("Staged progress inspection attempted a write");
      },
    });
    const check = async (phase: string) => {
      const before = await recoveryState(f.destinationRoot);
      const allocations = f.validate.mock.calls.length;
      const previousReads = reads;
      const progress = await artifacts.inspectStagedRecoveryActivationProgress({ ...options, db });
      expect(progress.phase).toBe(phase);
      expect(progress.destinationIdentity).toEqual(options.destinationExpected);
      expect(progress.selection.effectSets.map((set) => set.id)).toEqual(["later"]);
      expect(Object.isFrozen(progress)).toBe(true);
      expect(reads).toBe(previousReads + 1);
      expect(f.validate).toHaveBeenCalledTimes(allocations);
      expect(await recoveryState(f.destinationRoot)).toEqual(before);
      expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    };
    await check("staged");
    await installStagedRecoveryActionHistory(options);
    await check("history");
    await installStagedRecoveryMaterialization(options);
    await check("materialization");
    await blockStagedRecoveryWrites(options);
    await check("blocked");
    await activateStagedRecoveryEpoch(options);
    await check("active");
  },
  120_000,
);
it("owns staged progress options before asynchronous file and SQL reads", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const before = await recoveryState(f.destinationRoot);
  const files = await recoveryFiles(f.destinationRoot);
  const options = {
    ...f.options,
    db: f.destination,
    root: f.destinationRoot,
    expected: { ...f.options.expected },
    destinationExpected: { ...f.options.destinationExpected },
  };
  let reads = 0;
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => {
      reads++;
      options.root = join(root, "redirected");
      options.mode = "complete";
      options.maxBytes = 1;
      options.expected.deviceId = "changed";
      options.destinationExpected.deviceId = "changed";
      options.checkpoint = { ...options.checkpoint, sha256: "f".repeat(64) };
      return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
    },
    write: async () => {
      throw Error("Staged progress inspection attempted a write");
    },
  });
  const allocations = f.validate.mock.calls.length;
  options.db = db;
  expect((await artifacts.inspectStagedRecoveryActivationProgress(options)).phase).toBe("staged");
  expect(reads).toBe(1);
  expect(f.validate).toHaveBeenCalledTimes(allocations);
  expect(await recoveryState(f.destinationRoot)).toEqual(before);
  expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
}, 120_000);
it("refuses every staged progress artifact and read limit before SQL without consuming temporary evidence", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const before = await recoveryState(f.destinationRoot);
  const read = vi.fn(async () => {
    throw Error("Unexpected SQL read");
  });
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read,
    write: async () => {
      throw Error("Unexpected SQL write");
    },
  });
  const options = { ...f.options, db, root: f.destinationRoot };
  for (const name of [
    "localMaxBytes",
    "sharedMaxBytes",
    "executionMaxBytes",
    "actionMaxBytes",
    "actionArchiveMaxBytes",
    "runArchiveMaxBytes",
    "assetMaxBytes",
    "runAssetMaxBytes",
    "maxBytes",
  ])
    await expect(
      artifacts.inspectStagedRecoveryActivationProgress({ ...options, [name]: 1 }),
    ).rejects.toThrow("read limit");
  const directory = join(f.destinationRoot, ".kozane/recovery/staged-bundles");
  const names = await fs.readdir(directory);
  expect(names).toHaveLength(9);
  for (const name of names) {
    const path = join(directory, name);
    await fs.rename(path, `${path}.prior`);
    await expect(artifacts.inspectStagedRecoveryActivationProgress(options)).rejects.toThrow(
      "absent",
    );
    await fs.writeFile(path, "Changed bytes");
    await expect(artifacts.inspectStagedRecoveryActivationProgress(options)).rejects.toThrow(
      "different-content",
    );
    await fs.unlink(path);
    await fs.rename(`${path}.prior`, path);
  }
  const alias = join(root, "inspection-alias");
  await fs.symlink(f.destinationRoot, alias);
  await expect(
    artifacts.inspectStagedRecoveryActivationProgress({ ...options, root: alias }),
  ).rejects.toThrow("unsafe");
  const pending = join(directory, `.pending-${f.options.checkpoint.sha256}.json`);
  await fs.writeFile(pending, "Interrupted evidence");
  await expect(artifacts.inspectStagedRecoveryActivationProgress(options)).rejects.toThrow(
    "Temporary",
  );
  expect(await fs.readFile(pending, "utf8")).toBe("Interrupted evidence");
  expect(read).not.toHaveBeenCalled();
  expect(await recoveryState(f.destinationRoot)).toEqual(before);
}, 120_000);
it("allows a competing local writer while staged progress image reads hold a read snapshot", async () => {
  const f = await fixture("shared-only");
  const staged = await stage(f.options);
  await f.destination.run(sql`PRAGMA journal_mode=WAL`);
  const before = await recoveryState(f.destinationRoot);
  const files = await recoveryFiles(f.destinationRoot);
  const writer = createClient({ url: `file:${join(f.destinationRoot, "destination.sqlite")}` });
  await writer.execute("PRAGMA busy_timeout=1");
  const path = join(f.destinationRoot, staged.bundle.index.manifest.entries[0].name);
  const read = payloadFiles.readEntry;
  let committed = false;
  vi.spyOn(payloadFiles, "readEntry").mockImplementation(async (...args) => {
    const result = await read(...args);
    if (args[0] === path && !committed) {
      await writer.execute(
        "INSERT INTO taskspace_local VALUES('concurrent-observation','local/later','workspace_relative',9007199254740995)",
      );
      committed = true;
    }
    return result;
  });
  try {
    expect(
      (
        await artifacts.inspectStagedRecoveryActivationProgress({
          ...f.options,
          db: f.destination,
          root: f.destinationRoot,
        })
      ).phase,
    ).toBe("staged");
  } finally {
    writer.close();
  }
  expect(committed).toBe(true);
  const after = await recoveryState(f.destinationRoot);
  expect(after.definitions).toEqual(before.definitions);
  for (const [table, rows] of Object.entries(before.tables))
    if (table !== "taskspace_local") expect(after.tables[table]).toEqual(rows);
  expect(after.tables.taskspace_local).toEqual([
    ...before.tables.taskspace_local,
    {
      taskspace_id: "concurrent-observation",
      path: "local/later",
      path_kind: "workspace_relative",
      last_seen_at: 9007199254740995n,
    },
  ]);
  expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
}, 120_000);
it("refuses conflicting immutable image identities during staged progress inspection", async () => {
  const f = await fixture("shared-only");
  const staged = await stage(f.options);
  const entry = staged.bundle.index.manifest.entries[0];
  await f.destination.run(
    sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at,released_at,release_reason) VALUES('transfer','conflicting-owner',${JSON.stringify({ version: 1, entries: [{ ...entry, sha256: "f".repeat(64) }] })},'released',1,2,'Reviewed release')`,
  );
  const before = await recoveryState(f.destinationRoot);
  const files = await recoveryFiles(f.destinationRoot);
  await expect(
    artifacts.inspectStagedRecoveryActivationProgress({
      ...f.options,
      db: f.destination,
      root: f.destinationRoot,
    }),
  ).rejects.toThrow("Conflicting asset bytes");
  expect(await recoveryState(f.destinationRoot)).toEqual(before);
  expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
}, 120_000);
it.each(["artifact", "directory", "image"] as const)(
  "refuses changed staged progress %s after loading without changing SQL",
  async (change) => {
    const f = await fixture("shared-only");
    const staged = await stage(f.options);
    const before = await recoveryState(f.destinationRoot);
    let changed = false;
    const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: async (work) => {
        changed = true;
        if (change === "artifact") {
          const bytes = await fs.readFile(f.destinationIndex);
          await fs.rename(f.destinationIndex, `${f.destinationIndex}.prior`);
          await fs.writeFile(f.destinationIndex, bytes);
        } else if (change === "directory") {
          const directory = join(f.destinationRoot, ".kozane/recovery/staged-bundles");
          await fs.rename(directory, `${directory}.prior`);
          await fs.symlink(`${directory}.prior`, directory);
        } else
          await fs.writeFile(
            join(f.destinationRoot, staged.bundle.index.manifest.entries[0].name),
            "Changed bytes",
          );
        return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
      },
      write: async () => {
        throw Error("Unexpected SQL write");
      },
    });
    await expect(
      artifacts.inspectStagedRecoveryActivationProgress({
        ...f.options,
        db,
        root: f.destinationRoot,
      }),
    ).rejects.toThrow();
    expect(changed).toBe(true);
    expect(await recoveryState(f.destinationRoot)).toEqual(before);
    if (change === "image")
      expect(
        await fs.readFile(
          join(f.destinationRoot, staged.bundle.index.manifest.entries[0].name),
          "utf8",
        ),
      ).toBe("Changed bytes");
  },
  120_000,
);
it.each(["replacement", "appearing-live"] as const)(
  "refuses a staged progress image %s after reading its exact bytes",
  async (change) => {
    const f = await fixture("shared-only");
    const staged = await stage(f.options);
    const before = await recoveryState(f.destinationRoot);
    const entry = staged.bundle.index.manifest.entries[0];
    const live = join(f.destinationRoot, entry.name);
    let path = live;
    if (change === "appearing-live") {
      const archive = join(f.destinationRoot, ".kozane/assets/images/.retained");
      await fs.mkdir(archive);
      path = join(archive, entry.name.split("/").pop()!);
      await fs.rename(live, path);
    }
    const read = payloadFiles.readEntry;
    let changed = false;
    vi.spyOn(payloadFiles, "readEntry").mockImplementation(async (...args) => {
      const result = await read(...args);
      if (args[0] === path && !changed) {
        changed = true;
        const bytes = await fs.readFile(path);
        if (change === "replacement") await fs.rename(path, `${path}.prior`);
        await fs.writeFile(live, bytes);
      }
      return result;
    });
    await expect(
      artifacts.inspectStagedRecoveryActivationProgress({
        ...f.options,
        db: f.destination,
        root: f.destinationRoot,
      }),
    ).rejects.toThrow();
    expect(changed).toBe(true);
    expect(await recoveryState(f.destinationRoot)).toEqual(before);
    expect(
      createHash("sha256")
        .update(await fs.readFile(live))
        .digest("hex"),
    ).toBe(entry.sha256);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "activates a staged %s destination through the combined workflow and preserves later capture",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const options = { ...f.options, db: f.destination, root: f.destinationRoot };
    const input = {
      ...options,
      expected: { ...options.expected },
      destinationExpected: { ...options.destinationExpected },
    };
    f.validate.mockImplementationOnce(async () => {
      input.root = join(root, "redirected");
      input.mode = mode === "complete" ? "shared-only" : "complete";
      input.expected.deviceId = "changed";
      input.destinationExpected.deviceId = "changed";
      input.checkpoint = { ...input.checkpoint, sha256: "f".repeat(64) };
      return createTestDB();
    });
    const result = await activateStagedRecoveryDestination(input);
    expect(result).toMatchObject({
      historyChanged: true,
      materializationChanged: true,
      writeBlockChanged: true,
      activationChanged: true,
      changed: true,
    });
    expect(result.activation.destinationIdentity).toEqual(options.destinationExpected);
    const recover = async () => {
      throw Error("Unexpected filesystem action");
    };
    const registry = createServiceActionRegistryV3({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    await composeActionsV3({
      db: f.destination,
      id: "combined-active-root",
      schemaVersion: migrations.at(-1)!.idx,
      registry,
      value: createServiceContext(),
      readers: {},
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => "combined-active-child",
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      operation: async (actions) => {
        await actions.dispatch(["rename"], "namespaces.rename", {
          args: { namespaceId: "n" },
          body: { name: "After combined activation" },
        });
      },
      ...createActionHistoryCaptureHooks({
        id: "combined-active-set",
        source: "origin",
        deviceId: options.destinationExpected.deviceId,
        epochId: options.destinationExpected.epochId,
        schemaVersion: migrations.at(-1)!.idx,
        hlc: "combined-active",
      }),
    });
    const before = await recoveryState(f.destinationRoot);
    const inspected = await artifacts.inspectStagedRecoveryActivationProgress(options);
    expect(inspected.phase).toBe("active");
    expect(inspected.selection.effectSets.map((set) => set.id)).toEqual([
      "later",
      "combined-active-set",
    ]);
    expect(await activateStagedRecoveryDestination(options)).toMatchObject({
      historyChanged: false,
      materializationChanged: false,
      writeBlockChanged: false,
      activationChanged: false,
      changed: false,
    });
    expect(await recoveryState(f.destinationRoot)).toEqual(before);
    const checkpoint = await captureActiveRecoveryCheckpoint(
      f.destination,
      options.destinationExpected,
      "after-combined",
    );
    expect(checkpoint.shared.payload.selection.effectSets.map((set) => set.id)).toEqual([
      "later",
      "combined-active-set",
    ]);
  },
  120_000,
);
it("activates a staged WASM destination through the combined workflow", async () => {
  const f = await fixture("shared-only");
  const { createTestDB: createWasm } =
    await import("../../../../../scripts/database-parity/node-db.js");
  const destination = (await createWasm()) as unknown as typeof f.destination;
  const createValidationDatabase = async () =>
    (await createWasm()) as unknown as typeof f.destination;
  await stage({ ...f.options, destination, createValidationDatabase });
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const options = {
    ...f.options,
    root: f.destinationRoot,
    db: destination,
    createValidationDatabase,
  };
  expect(await activateStagedRecoveryDestination(options)).toMatchObject({
    historyChanged: true,
    materializationChanged: true,
    writeBlockChanged: true,
    activationChanged: true,
    changed: true,
  });
  expect(await count(destination, "recovery_epoch_activation")).toBe(1);
  expect(await count(destination, "action_capture_scope")).toBe(0);
  const readOnly = createDatabaseAdapter(new Proxy(destination, {}), {
    read: (work) => withReadTx(destination, (tx) => work(tx as unknown as DatabaseHandle)),
    write: async () => {
      throw Error("Unexpected WASM inspection write");
    },
  });
  expect(
    (await artifacts.inspectStagedRecoveryActivationProgress({ ...options, db: readOnly })).phase,
  ).toBe("active");
  expect((await activateStagedRecoveryDestination(options)).changed).toBe(false);
  await expect(
    destination.run(sql`INSERT INTO scope VALUES('uncaptured','Refused')`),
  ).rejects.toThrow();
}, 120_000);
it("refuses artifact replacement between combined activation phases and retains committed history", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const path = f.destinationIndex;
  let replaced = false;
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.destination, async (tx) => {
        const result = await work(tx);
        if (
          !replaced &&
          (await tx.values(sql`SELECT 1 FROM action LIMIT 1`)).length &&
          !(await tx.values(sql`SELECT 1 FROM recovery_materialization_installation`)).length
        ) {
          replaced = true;
          const bytes = await fs.readFile(path);
          await fs.rename(path, `${path}.prior`);
          await fs.writeFile(path, bytes);
        }
        return result;
      }),
  });
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await expect(activateStagedRecoveryDestination({ ...options, db })).rejects.toThrow(
    "identity changed",
  );
  expect(replaced).toBe(true);
  expect(await count(f.destination, "action")).toBeGreaterThan(0);
  expect(await count(f.destination, "recovery_materialization_installation")).toBe(0);
  expect(await count(f.destination, "recovery_write_block")).toBe(0);
  expect(await count(f.destination, "recovery_epoch_activation")).toBe(0);
  const history = await recoveryState(f.destinationRoot);
  expect(await activateStagedRecoveryDestination(options)).toMatchObject({
    historyChanged: false,
    materializationChanged: true,
    writeBlockChanged: true,
    activationChanged: true,
    changed: true,
  });
  const after = await recoveryState(f.destinationRoot);
  for (const table of [
    "action",
    "action_effect_set",
    "action_execution",
    "action_effect",
    "sqlite_sequence",
  ])
    expect(after.tables[table]).toEqual(history.tables[table]);
  expect(existsSync(`${path}.prior`)).toBe(true);
}, 120_000);
it.each(["history", "materialization", "block", "activation"] as const)(
  "resumes combined activation after the %s commit fails",
  async (phase) => {
    const f = await fixture("shared-only");
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const before = await recoveryState(f.destinationRoot);
    let attempted = false;
    const table = {
      history: "action",
      materialization: "recovery_materialization_installation",
      block: "recovery_write_block",
      activation: "recovery_epoch_activation",
    }[phase];
    const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.destination, async (tx) => {
          const value = await work(tx);
          if ((await tx.values(sql`SELECT 1 FROM ${sql.identifier(table)} LIMIT 1`)).length) {
            attempted = true;
            await tx.run(sql`CREATE TABLE staged_commit_parent(id TEXT PRIMARY KEY)`);
            await tx.run(
              sql`CREATE TABLE staged_commit_child(id TEXT REFERENCES staged_commit_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
            );
            await tx.run(sql`INSERT INTO staged_commit_child VALUES('missing')`);
          }
          return value;
        }),
    });
    const options = { ...f.options, root: f.destinationRoot, db: f.destination };
    await expect(activateStagedRecoveryDestination({ ...options, db })).rejects.toThrow();
    expect(attempted).toBe(true);
    expect(await count(f.destination, "recovery_epoch_activation")).toBe(0);
    expect(await count(f.destination, "recovery_materialization")).toBe(0);
    expect(Number(await count(f.destination, "action")) > 0).toBe(phase !== "history");
    expect(await count(f.destination, "recovery_materialization_installation")).toBe(
      ["block", "activation"].includes(phase) ? 1 : 0,
    );
    expect(await count(f.destination, "recovery_write_block")).toBe(phase === "activation" ? 1 : 0);
    if (phase === "history") expect(await recoveryState(f.destinationRoot)).toEqual(before);
    const retried = await activateStagedRecoveryDestination(options);
    expect(retried).toMatchObject({
      historyChanged: phase === "history",
      materializationChanged: ["history", "materialization"].includes(phase),
      writeBlockChanged: phase !== "activation",
      activationChanged: true,
      changed: true,
    });
    const finished = await recoveryState(f.destinationRoot);
    expect((await activateStagedRecoveryDestination(options)).changed).toBe(false);
    expect(await recoveryState(f.destinationRoot)).toEqual(finished);
    expect(finished.definitions).toEqual(before.definitions);
  },
  120_000,
);
it.each(
  (["history", "materialization", "block", "activation"] as const).flatMap((phase, index) =>
    (["before-commit", "committed"] as const).map((edge) => ({
      phase,
      index,
      edge,
      mode: edge === "before-commit" ? ("shared-only" as const) : ("complete" as const),
    })),
  ),
)(
  "resumes staged $mode activation after process death at $phase-$edge",
  async ({ phase, index, edge, mode }) => {
    const f = await fixture(mode);
    const staged = await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    await f.destination.run(
      sql`INSERT INTO taskspace_local VALUES('activation-observation','local/later','workspace_relative',9007199254740995)`,
    );
    await writeActivationRequest(f);
    await fs.writeFile(
      join(f.destinationRoot, "capture-request.json"),
      JSON.stringify({ identity: f.options.destinationExpected, catalog: f.catalog }),
    );
    const deletionRoot = join(f.destinationRoot, ".kozane/assets/images/.pending-delete");
    await fs.mkdir(deletionRoot, { recursive: true });
    for (const entry of staged.bundle.index.manifest.entries)
      await fs.writeFile(join(deletionRoot, entry.name.split("/").pop()!), "");
    const fileEvidence = async () => {
      const result: Record<string, unknown> = {};
      const visit = async (directory: string) => {
        for (const entry of await fs.readdir(join(f.destinationRoot, directory), {
          withFileTypes: true,
        })) {
          const relative = join(directory, entry.name);
          if (entry.isDirectory()) await visit(relative);
          else {
            const path = join(f.destinationRoot, relative);
            const stat = await fs.lstat(path, { bigint: true });
            result[relative] = {
              identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs],
              bytes: (await fs.readFile(path)).toString("hex"),
            };
          }
        }
      };
      await visit(".kozane");
      return result;
    };
    const files = await fileEvidence();
    const before = await recoveryState(f.destinationRoot);
    const progress = index + (edge === "committed" ? 1 : 0);
    const inspect = (phase: string) =>
      runRecoveryWorker(
        f.destinationRoot,
        `inspect-${phase}`,
        "",
        undefined,
        "recovery-activation-crash-worker.ts",
      );
    const observedPhase = ["staged", "history", "materialization", "blocked", "active"][progress];
    const historyTables = [
      "action",
      "action_effect_set",
      "action_execution",
      "action_effect",
      "action_workspace_run_context",
    ];
    const phaseTables = [
      [...historyTables, "sqlite_sequence"],
      ["recovery_materialization_installation"],
      ["recovery_write_block"],
      ["recovery_epoch_activation", "recovery_materialization"],
    ];
    const expectedContextIds = f.source.captured.runArchive.payload.effectSets
      .map((run) => run.id)
      .sort();
    let visible: Awaited<ReturnType<typeof recoveryState>> | undefined;
    await runRecoveryWorker(
      f.destinationRoot,
      "activate",
      `${phase}-${edge}`,
      async () => {
        visible = await recoveryState(f.destinationRoot);
        expect(visible.definitions).toEqual(before.definitions);
        const committedTables = phaseTables.slice(0, progress).flat();
        for (const [table, rows] of Object.entries(before.tables))
          if (!committedTables.includes(table)) expect(visible.tables[table]).toEqual(rows);
        expect(visible.tables.action).toHaveLength(progress > 0 ? 4 : 0);
        expect(
          visible.tables.action_workspace_run_context.map((row) => row.effect_set_id).sort(),
        ).toEqual(progress > 0 ? expectedContextIds : []);
        expect(visible.tables.recovery_materialization_installation).toHaveLength(
          progress > 1 ? 1 : 0,
        );
        expect(visible.tables.recovery_write_block).toHaveLength(progress > 2 ? 1 : 0);
        expect(visible.tables.recovery_epoch_activation).toHaveLength(progress > 3 ? 1 : 0);
        expect(visible.tables.recovery_materialization).toHaveLength(progress > 3 ? 1 : 0);
        await inspect(observedPhase);
        expect(await recoveryState(f.destinationRoot)).toEqual(visible);
        if (edge === "before-commit")
          await runRecoveryWorker(f.destinationRoot, "contending-cleanup");
        expect(await fileEvidence()).toEqual(files);
      },
      "recovery-activation-crash-worker.ts",
    );
    expect(await recoveryState(f.destinationRoot)).toEqual(visible);
    expect(await fileEvidence()).toEqual(files);
    await inspect(observedPhase);
    expect(await recoveryState(f.destinationRoot)).toEqual(visible);
    await runRecoveryWorker(
      f.destinationRoot,
      "activate",
      "",
      undefined,
      "recovery-activation-crash-worker.ts",
    );
    const finished = await recoveryState(f.destinationRoot);
    expect(finished.definitions).toEqual(before.definitions);
    const changedTables = phaseTables.flat();
    for (const [table, rows] of Object.entries(before.tables))
      if (!changedTables.includes(table)) expect(finished.tables[table]).toEqual(rows);
    for (const table of phaseTables.slice(0, progress).flat())
      expect(finished.tables[table]).toEqual(visible!.tables[table]);
    expect(finished.tables.action).toHaveLength(4);
    expect(finished.tables.action_execution).toHaveLength(6);
    expect(finished.tables.action_effect_set).toHaveLength(3);
    expect(
      finished.tables.action_workspace_run_context.map((row) => row.effect_set_id).sort(),
    ).toEqual(expectedContextIds);
    expect(finished.tables.sqlite_sequence).toEqual([
      ...before.tables.sqlite_sequence.filter((row) => row.name !== "action"),
      { name: "action", seq: 9007199254740996n },
    ]);
    expect(finished.tables.recovery_materialization).toEqual([
      { position: 0n, root_id: "image-root", effect_set_id: "later" },
    ]);
    expect(finished.tables.action_capture_scope).toEqual([]);
    await inspect("active");
    await runRecoveryWorker(
      f.destinationRoot,
      "activate",
      "",
      undefined,
      "recovery-activation-crash-worker.ts",
    );
    await runRecoveryWorker(f.destinationRoot, "cleanup");
    expect(await recoveryState(f.destinationRoot)).toEqual(finished);
    expect(await fileEvidence()).toEqual(files);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "keeps staged %s progress in one snapshot while another process activates",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    await f.destination.run(sql`PRAGMA journal_mode=WAL`);
    await writeActivationRequest(f);
    const files = await recoveryFiles(f.destinationRoot);
    const before = await recoveryState(f.destinationRoot);
    let activated: Awaited<ReturnType<typeof recoveryState>> | undefined;
    await runRecoveryWorker(
      f.destinationRoot,
      "inspect-staged",
      "inspection-image-read",
      async () => {
        expect(await recoveryState(f.destinationRoot)).toEqual(before);
        await runRecoveryWorker(
          f.destinationRoot,
          "activate",
          "",
          undefined,
          "recovery-activation-crash-worker.ts",
        );
        activated = await recoveryState(f.destinationRoot);
        expect(activated.tables.recovery_epoch_activation).toHaveLength(1);
        expect(activated.tables.recovery_materialization).toEqual([
          { position: 0n, root_id: "image-root", effect_set_id: "later" },
        ]);
        expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
      },
      "recovery-activation-crash-worker.ts",
      true,
    );
    expect(await recoveryState(f.destinationRoot)).toEqual(activated);
    expect(activated!.definitions).toEqual(before.definitions);
    expect(
      activated!.tables.action_workspace_run_context.map((row) => row.effect_set_id).sort(),
    ).toEqual(f.source.captured.runArchive.payload.effectSets.map((run) => run.id).sort());
    for (const [table, rows] of Object.entries(before.tables))
      if (
        ![
          "action",
          "action_execution",
          "action_effect",
          "action_effect_set",
          "sqlite_sequence",
          "recovery_materialization_installation",
          "recovery_write_block",
          "recovery_epoch_activation",
          "recovery_materialization",
          "action_workspace_run_context",
        ].includes(table)
      )
        expect(activated!.tables[table]).toEqual(rows);
    await runRecoveryWorker(
      f.destinationRoot,
      "inspect-active",
      "",
      undefined,
      "recovery-activation-crash-worker.ts",
    );
    expect(await recoveryState(f.destinationRoot)).toEqual(activated);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "retains successive activated checkpoints through failed file saves in %s mode",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    const activationOptions = { ...f.options, db: f.destination, root: f.destinationRoot };
    await installStagedRecoveryActionHistory(activationOptions);
    await installStagedRecoveryMaterialization(activationOptions);
    await blockStagedRecoveryWrites(activationOptions);
    await activateStagedRecoveryEpoch(activationOptions);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const recover = async () => {
      throw Error("Unexpected filesystem action");
    };
    const registry = createServiceActionRegistryV3({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    const record = (id: string, name: string) => {
      let allocation = 0;
      return composeActionsV3({
        db: f.destination,
        id,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        value: createServiceContext(),
        readers: {},
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => `${id}-child-${++allocation}`,
          now: () => {
            throw Error("Unexpected clock");
          },
        }),
        operation: async (actions) => {
          await actions.dispatch(["rename"], "namespaces.rename", {
            args: { namespaceId: "n" },
            body: { name },
          });
        },
        ...createActionHistoryCaptureHooks({
          id: `${id}-set`,
          source: "origin",
          deviceId: f.options.destinationExpected.deviceId,
          epochId: f.options.destinationExpected.epochId,
          schemaVersion: migrations.at(-1)!.idx,
          hlc: id,
        }),
      });
    };
    const capture = (id: string) =>
      captureActiveRecoveryCheckpoint(f.destination, f.options.destinationExpected, id);
    const descriptors = (captured: Awaited<ReturnType<typeof capture>>) => ({
      local: captured.local.checkpoint,
      shared: captured.shared.checkpoint,
      executions: captured.executions.checkpoint,
      actions: captured.actions.checkpoint,
    });
    const payloads = (captured: Awaited<ReturnType<typeof capture>>) => ({
      local: captured.local.snapshot,
      shared: captured.shared.payload,
      executions: captured.executions.payload,
      actions: captured.actions.payload,
    });
    await record("first-next-root", "First checkpoint");
    const first = await capture("first-next-checkpoint");
    const firstDescriptors = descriptors(first);
    expect((await rememberActionHistoryCheckpoint(f.destination, firstDescriptors)).changed).toBe(
      true,
    );
    const createValidationDatabase = vi.fn(async () => {
      if (mode === "complete") return createTestDB();
      const { createTestDB: createWasm } =
        await import("../../../../../scripts/database-parity/node-db.js");
      return (await createWasm()) as unknown as typeof f.destination;
    });
    const options = {
      db: f.destination,
      root: f.destinationRoot,
      expected: first.local.snapshot.identity,
      limits: Object.fromEntries(
        Object.entries(firstDescriptors).map(([role, descriptor]) => [role, descriptor.byteLength]),
      ) as Record<"local" | "shared" | "executions" | "actions", number>,
      createValidationDatabase,
    };
    await record("second-next-root", "Later live edit");
    const live = await recoveryState(f.destinationRoot);
    const save = () =>
      saveRegisteredActionHistoryCheckpointPayloads({ ...options, input: payloads(first) });
    createValidationDatabase.mockRejectedValueOnce(Error("Interrupted next-checkpoint validation"));
    await expect(save()).rejects.toThrow("Interrupted next-checkpoint validation");
    expect(await recoveryState(f.destinationRoot)).toEqual(live);
    const saved = await save();
    expect(saved.changed).toBe(true);
    const identities = await Promise.all(
      Object.values(saved.files).map((file) => fs.stat(file.path, { bigint: true })),
    );
    expect((await save()).changed).toBe(false);
    expect(
      await Promise.all(
        Object.values(saved.files).map((file) => fs.stat(file.path, { bigint: true })),
      ),
    ).toEqual(identities);
    const reopened = await loadRegisteredActionHistoryCheckpointPayloads(options);
    expect(reopened.payloads).toEqual(payloads(first));
    expect(reopened.payloads.shared.selection.effectSets.map((set) => set.id)).toEqual([
      "later",
      "first-next-root-set",
    ]);
    const recaptured = await capture("first-next-checkpoint");
    expect(recaptured.local.checkpoint.sha256).not.toBe(first.local.checkpoint.sha256);
    await expect(
      rememberActionHistoryCheckpoint(f.destination, descriptors(recaptured)),
    ).rejects.toThrow();
    expect(await recoveryState(f.destinationRoot)).toEqual(live);
    const second = await capture("second-next-checkpoint");
    const secondDescriptors = descriptors(second);
    expect(second.shared.payload.selection.effectSets.map((set) => set.id)).toEqual([
      "later",
      "first-next-root-set",
      "second-next-root-set",
    ]);
    const localCatalog = (captured: typeof first) =>
      captured.local.snapshot.tables.find((table) => table.name === "local_recovery_checkpoint")!
        .rows;
    expect(localCatalog(second)).toHaveLength(localCatalog(first).length + 1);
    await rememberActionHistoryCheckpoint(f.destination, secondDescriptors);
    const secondOptions = {
      ...options,
      expected: second.local.snapshot.identity,
      limits: Object.fromEntries(
        Object.entries(secondDescriptors).map(([role, descriptor]) => [
          role,
          descriptor.byteLength,
        ]),
      ) as typeof options.limits,
    };
    await saveRegisteredActionHistoryCheckpointPayloads({
      ...secondOptions,
      input: payloads(second),
    });
    expect((await loadRegisteredActionHistoryCheckpointPayloads(secondOptions)).payloads).toEqual(
      payloads(second),
    );
    expect((await loadRegisteredActionHistoryCheckpointPayloads(options)).payloads).toEqual(
      payloads(first),
    );
    expect((await activateStagedRecoveryEpoch(activationOptions)).changed).toBe(false);
    const finished = await recoveryState(f.destinationRoot);
    for (const [table, rows] of Object.entries(live.tables))
      if (
        ![
          "local_recovery_checkpoint",
          "local_recovery_shared_history",
          "local_recovery_executions",
          "local_recovery_actions",
        ].includes(table)
      )
        expect(finished.tables[table]).toEqual(rows);
    expect(finished.definitions).toEqual(live.definitions);
  },
  120_000,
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
] as const)("refuses a small %s before destination mutation", async (limit) => {
  const f = await fixture("complete", false);
  await expect(stage({ ...f.options, [limit]: f.options[limit] - 1 })).rejects.toThrow("limit");
  expect(f.validate).not.toHaveBeenCalled();
  expect(await count(f.destination, "card")).toBe(0);
  expect(existsSync(join(f.destinationRoot, ".kozane"))).toBe(false);
});
it("requires an explicit mode and matching receiving identity before source reads", async () => {
  const f = await fixture("complete", false);
  await expect(stage({ ...f.options, mode: undefined as any })).rejects.toThrow("explicit");
  await expect(
    stage({
      ...f.options,
      destinationExpected: { ...f.options.destinationExpected, deviceId: "foreign" },
    }),
  ).rejects.toThrow("identity");
  await expect(
    stage({
      ...f.options,
      mode: "shared-only",
      destinationExpected: { ...f.options.destinationExpected, workspaceId: "foreign" },
    }),
  ).rejects.toThrow("identity");
  expect(f.validate).not.toHaveBeenCalled();
  expect(await count(f.destination, "card")).toBe(0);
});
it("refuses aliased databases or workspace roots before mutation", async () => {
  const f = await fixture("complete", false);
  await expect(stage({ ...f.options, destination: f.db })).rejects.toThrow("separate destination");
  await expect(stage({ ...f.options, destinationRoot: f.sourceRoot })).rejects.toThrow(
    "separate workspace",
  );
  expect(await count(f.destination, "card")).toBe(0);
});
it("refuses changed source catalogs before acknowledging a new staging result", async () => {
  const f = await fixture(),
    original = artifacts.loadStagedRecoveryBundle;
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const result = await original(options);
    await f.db.run(sql`DELETE FROM local_recovery_run_assets`);
    return result;
  });
  await expect(stage(f.options)).rejects.toThrow("binding changed");
  expect(existsSync(f.destinationIndex)).toBe(true);
  // Independently verified destination artifacts no longer need the source catalogs.
  expect((await stage(f.options)).changed).toBe(false);
  expect(await count(f.db, "local_recovery_run_assets")).toBe(0);
}, 120_000);
it("refuses damaged completed artifacts without falling back to row installation", async () => {
  const f = await fixture();
  await stage(f.options);
  await fs.rm(join(f.destinationRoot, f.catalog.entries[10].name));
  const local = vi.spyOn(installations, "installRegisteredRecoveryBundleLocalSnapshot"),
    shared = vi.spyOn(installations, "installRegisteredRecoveryBundleSharedSnapshot");
  await expect(stage(f.options)).rejects.toThrow();
  expect(local).not.toHaveBeenCalled();
  expect(shared).not.toHaveBeenCalled();
  expect((await inspectAssetManifest(f.destination, await f.owner())).record.state).toBe(
    "retained",
  );
}, 120_000);
it.each(["source", "destination"] as const)(
  "refuses the %s database as the validation factory result",
  async (kind) => {
    const f = await fixture();
    await expect(
      stage({
        ...f.options,
        createValidationDatabase: async () => (kind === "source" ? f.db : f.destination),
      }),
    ).rejects.toThrow("separate empty database");
    expect(await count(f.destination, "card")).toBe(0);
    expect(await count(f.destination, "local_recovery_installation")).toBe(0);
  },
);
it("stages shared-only artifacts with a WASM destination and WASM validation databases", async () => {
  const f = await fixture("shared-only"),
    { createTestDB: createWasm } =
      await import("../../../../../scripts/database-parity/node-db.js"),
    destination = (await createWasm()) as unknown as typeof f.destination,
    options = {
      ...f.options,
      destination,
      createValidationDatabase: async () => (await createWasm()) as unknown as typeof f.destination,
    };
  const result = await stage(options);
  expect(result.bundle.contents).toEqual(f.source.contents);
  expect(result.bundle.mode).toBe("shared-only");
  expect(await count(destination, "card")).toBe(2);
  expect(await count(destination, "taskspace_local")).toBe(0);
  expect((await stage(options)).changed).toBe(false);
}, 120_000);
it("restores canonical history from completed destination artifacts after the source is offline", async () => {
  const f = await fixture();
  await stage(f.options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const options = { ...f.options, db: f.destination, root: f.destinationRoot },
    result = await installStagedRecoveryActionHistory(options);
  expect(result).toMatchObject({
    changed: true,
    actionCount: 4,
    executionCount: 6,
    rootIds: ["image-root", "unselected-image-root"],
  });
  expect(await count(f.destination, "action")).toBe(4);
  expect(
    (
      await f.destination.values(
        sql`SELECT CAST(seq AS TEXT) FROM sqlite_sequence WHERE name='action'`,
      )
    )[0][0],
  ).toBe("9007199254740996");
  expect((await installStagedRecoveryActionHistory(options)).changed).toBe(false);
  expect((await installStagedRecoveryMaterialization(options)).changed).toBe(true);
  expect(
    (await verifyStagedRecoveryActivation(options)).selection.effectSets.map((set) => set.id),
  ).toEqual(["later"]);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later receiving edit' WHERE id='retained'`,
  );
  await expect(verifyStagedRecoveryActivation(options)).rejects.toThrow();
  expect((await installStagedRecoveryMaterialization(options)).changed).toBe(false);
  expect((await stage(f.options)).changed).toBe(false);
}, 120_000);
it("refuses matching-byte staged file replacement during history validation before writing the ledger", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  f.validate.mockImplementationOnce(async () => {
    const bytes = await fs.readFile(f.destinationIndex);
    await fs.rename(f.destinationIndex, `${f.destinationIndex}.prior`);
    await fs.writeFile(f.destinationIndex, bytes);
    return createTestDB();
  });
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await expect(installStagedRecoveryActionHistory(options)).rejects.toThrow("identity changed");
  expect(await count(f.destination, "action")).toBe(0);
  expect((await installStagedRecoveryActionHistory(options)).changed).toBe(true);
}, 120_000);
it("blocks staged recovery writes across fresh processes and retains receiving observations", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await installStagedRecoveryActionHistory(options);
  await installStagedRecoveryMaterialization(options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  expect((await blockStagedRecoveryWrites(options)).changed).toBe(true);
  const script = `
    import assert from 'node:assert/strict';
    import {createClient} from '@libsql/client';
    const db=createClient({url:process.argv[1]});
    try {
      await db.execute('PRAGMA recursive_triggers=OFF');
      await db.execute('PRAGMA foreign_keys=OFF');
      const active=(await db.execute('SELECT 1 FROM recovery_epoch_activation')).rows.length;
      const selected=(await db.execute('SELECT CAST(position AS TEXT) AS position,effect_set_id FROM recovery_materialization ORDER BY position')).rows;
      assert.equal(selected.length,active?1:0);
      if(active){
        assert.equal(selected[0].effect_set_id,'later');
        await assert.rejects(db.execute('DELETE FROM recovery_materialization'),/append-only/);
        await assert.rejects(db.execute('UPDATE recovery_materialization SET position=1'),/append-only/);
        await assert.rejects(db.execute('INSERT INTO recovery_materialization SELECT 1,root_id,effect_set_id FROM recovery_materialization'),/publication ownership/);
      }
      await assert.rejects(db.execute("UPDATE card SET content='Blocked' WHERE id='retained'"),/Recovery writes are blocked/);
      await assert.rejects(db.execute("UPDATE action_context SET mode='restore'"),/Recovery writes are blocked/);
      await db.execute("INSERT OR REPLACE INTO taskspace_local VALUES('receiving-observation','local/later','workspace_relative',9007199254740995)");
      assert.equal((await db.execute("SELECT CAST(last_seen_at AS TEXT) AS observation FROM taskspace_local WHERE taskspace_id='receiving-observation'")).rows[0].observation,'9007199254740995');
    } finally {db.close();}
  `;
  for (let attempt = 0; attempt < 2; attempt++)
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        script,
        `file:${join(f.destinationRoot, "destination.sqlite")}`,
      ],
      { stdio: "pipe" },
    );
  expect((await blockStagedRecoveryWrites(options)).changed).toBe(false);
  expect((await verifyStagedRecoveryActivation(options)).mode).toBe("shared-only");
  expect((await activateStagedRecoveryEpoch(options)).changed).toBe(true);
  execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script, `file:${join(f.destinationRoot, "destination.sqlite")}`],
    { stdio: "pipe" },
  );
  expect((await activateStagedRecoveryEpoch(options)).changed).toBe(false);
}, 120_000);
it("refuses activation verification if protected image bytes change after the staged load", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await installStagedRecoveryActionHistory(options);
  await installStagedRecoveryMaterialization(options);
  const read = async () =>
      (
        await f.destination.values(
          sql`SELECT descriptor,CAST(installed_at AS TEXT) FROM recovery_materialization_installation`,
        )
      ).map((row) => [row[0], row[1]]),
    before = await read(),
    original = artifacts.loadStagedRecoveryBundle,
    path = join(f.destinationRoot, f.catalog.entries[10].name);
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const result = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return result;
  });
  await expect(verifyStagedRecoveryActivation(options)).rejects.toThrow();
  expect(await read()).toEqual(before);
  await fs.writeFile(path, f.bytes[10]);
  expect((await verifyStagedRecoveryActivation(options)).mode).toBe("shared-only");
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const loaded = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return loaded;
  });
  await expect(blockStagedRecoveryWrites(options)).rejects.toThrow();
  expect(await count(f.destination, "recovery_write_block")).toBe(0);
  await fs.writeFile(path, f.bytes[10]);
  expect((await blockStagedRecoveryWrites(options)).changed).toBe(true);
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const loaded = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return loaded;
  });
  await expect(activateStagedRecoveryEpoch(options)).rejects.toThrow();
  expect(await count(f.destination, "recovery_epoch_activation")).toBe(0);
  await fs.writeFile(path, f.bytes[10]);
  expect((await activateStagedRecoveryEpoch(options)).changed).toBe(true);
}, 120_000);
it("rolls back initial bookkeeping after protected image bytes change during the staged load", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await installStagedRecoveryActionHistory(options);
  const original = artifacts.loadStagedRecoveryBundle,
    path = join(f.destinationRoot, f.catalog.entries[10].name);
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const result = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return result;
  });
  await expect(installStagedRecoveryMaterialization(options)).rejects.toThrow();
  expect(await count(f.destination, "recovery_materialization_installation")).toBe(0);
  await fs.writeFile(path, f.bytes[10]);
  expect((await installStagedRecoveryMaterialization(options)).changed).toBe(true);
}, 120_000);
it.each([
  "handler-complete",
  "owner-retained",
  "staging-released",
  "capture-complete",
  "before-commit",
  "committed",
])(
  "recovers activated canonical capture after process death at %s",
  async (stop) => {
    const f = await fixture("shared-only");
    await stage(f.options);
    const options = { ...f.options, db: f.destination, root: f.destinationRoot };
    await installStagedRecoveryActionHistory(options);
    await installStagedRecoveryMaterialization(options);
    await blockStagedRecoveryWrites(options);
    await activateStagedRecoveryEpoch(options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const contents = ["<svg>New transient A</svg>", "<svg>New transient B</svg>"];
    const catalog = {
      version: 1 as const,
      entries: contents.map((bytes, index) => ({
        name: `.kozane/assets/images/00000000-0000-4000-8000-00000000004${index}.svg`,
        byteLength: Buffer.byteLength(bytes),
        sha256: createHash("sha256").update(bytes).digest("hex"),
      })),
    };
    await reserveAssetManifest(
      f.destination,
      { kind: "pending-work", id: "recovery-crash-staging" },
      catalog,
    );
    const deletionRoot = join(f.destinationRoot, ".kozane/assets/images/.pending-delete");
    await fs.mkdir(deletionRoot, { recursive: true });
    for (const [index, entry] of catalog.entries.entries()) {
      await fs.writeFile(join(f.destinationRoot, entry.name), contents[index]);
      await fs.writeFile(join(deletionRoot, entry.name.split("/").pop()!), "");
    }
    await fs.writeFile(
      join(f.destinationRoot, "capture-request.json"),
      JSON.stringify({
        identity: f.options.destinationExpected,
        catalog,
      }),
    );
    const recovered = await inspectAssetManifest(f.destination, await f.owner());
    const images = [...recovered.manifest.entries, ...catalog.entries];
    const identities = await Promise.all(
      images.map(async (entry) => {
        const stat = await fs.lstat(join(f.destinationRoot, entry.name), { bigint: true });
        return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs];
      }),
    );
    const before = await recoveryState(f.destinationRoot);
    const committed = stop === "committed";
    const originFile = join(f.destinationRoot, "captured-origin-expectations.json");
    let originEvidence: { bytes: string; identity: bigint[] } | undefined;
    const inspectOrigin = async (recorded: boolean) => {
      const current = await recoveryState(f.destinationRoot);
      const files = await recoveryFiles(f.destinationRoot);
      const bytes = await fs.readFile(originFile, "utf8");
      const stat = await fs.lstat(originFile, { bigint: true });
      const evidence = {
        bytes,
        identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs],
      };
      if (originEvidence) expect(evidence).toEqual(originEvidence);
      else originEvidence = evidence;
      const packet = JSON.parse(bytes);
      expect(packet).toMatchObject({
        version: 1,
        capture: {
          id: "recovery-crash-set",
          source: "origin",
          deviceId: f.options.destinationExpected.deviceId,
          epochId: f.options.destinationExpected.epochId,
          hlc: "recovery-crash:0",
          schemaVersion: migrations.at(-1)!.idx,
        },
        invocation: {
          id: "recovery-crash-root",
          kind: "system.compose",
          contractVersion: 3,
          input: {
            args: {},
            body: {
              children: [
                ...catalog.entries.map((entry, index) => ({
                  id: `recovery-crash-child-${index + 1}`,
                  path: [String(index)],
                  kind: "cards.update",
                  input: {
                    args: { namespaceId: "n", cardId: "retained" },
                    body: { content: "kozane-image:/api/images/" + entry.name.split("/").pop() },
                  },
                })),
                {
                  id: "recovery-crash-child-3",
                  path: ["remove"],
                  kind: "cards.remove",
                  input: { args: { namespaceId: "n" }, body: { cardIds: ["retained"] } },
                },
              ],
            },
          },
        },
      });
      const bindings = Object.values(packet.generated) as {
        type: string;
        value: string | number;
      }[];
      expect(
        bindings
          .filter((binding) => binding.type === "child-id")
          .map((binding) => binding.value)
          .sort(),
      ).toEqual(["recovery-crash-child-1", "recovery-crash-child-2", "recovery-crash-child-3"]);
      const clocks = bindings.filter((binding) => binding.type === "clock");
      expect(clocks.length).toBeGreaterThan(0);
      expect(clocks.every((binding) => binding.value === 1700000000)).toBe(true);
      await runRecoveryWorker(
        f.destinationRoot,
        recorded ? "inspect-origin-recorded" : "inspect-origin-absent",
      );
      expect(await recoveryState(f.destinationRoot)).toEqual(current);
      expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
      expect(await fs.readFile(originFile, "utf8")).toBe(bytes);
      const after = await fs.lstat(originFile, { bigint: true });
      expect([after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs]).toEqual(
        evidence.identity,
      );
    };
    let visible: Awaited<ReturnType<typeof recoveryState>> | undefined;
    await runRecoveryWorker(f.destinationRoot, "capture", stop, async () => {
      visible = await recoveryState(f.destinationRoot);
      if (!committed) {
        expect(visible).toEqual(before);
        await runRecoveryWorker(f.destinationRoot, "contending-cleanup");
      }
      if (stop !== "handler-complete") await inspectOrigin(committed);
    });
    expect(await recoveryState(f.destinationRoot)).toEqual(visible);
    if (stop !== "handler-complete") await inspectOrigin(committed);
    await runRecoveryWorker(f.destinationRoot, "verify");
    if (!committed) {
      await runRecoveryWorker(f.destinationRoot, "cleanup");
      expect(await recoveryState(f.destinationRoot)).toEqual(before);
      await runRecoveryWorker(
        f.destinationRoot,
        "capture",
        "before-commit",
        () => inspectOrigin(false),
        undefined,
        true,
      );
    }
    await runRecoveryWorker(f.destinationRoot, "verify");
    await inspectOrigin(true);
    await inspectOrigin(true);
    const finished = await recoveryState(f.destinationRoot);
    if (committed) {
      await writeActivationRequest(f);
      await runRecoveryWorker(
        f.destinationRoot,
        "inspect-active-captured",
        "",
        undefined,
        "recovery-activation-crash-worker.ts",
      );
      expect(await recoveryState(f.destinationRoot)).toEqual(finished);
      const expectations = await prepareRecoveryCli(f);
      const persistentFile = ".kozane/kozane.db";
      expect(await recoveryState(f.destinationRoot, persistentFile)).toEqual(finished);
      const savedFiles = await recoveryFiles(f.destinationRoot);
      let summary: unknown;
      for (let retry = 0; retry < 2; retry++) {
        const result = runRecoveryCommand(
          f.destinationRoot,
          "origin",
          expectations,
          originFile,
          "--json",
        );
        expect(result.status, result.stderr).toBe(0);
        const observed = JSON.parse(result.stdout);
        expect(observed).toMatchObject({
          phase: "active",
          status: "recorded",
          effectSetCount: 2,
          rootId: "recovery-crash-root",
          originEffectSetId: "recovery-crash-set",
          root: { actionCount: 4 },
          selectedEffectSets: [{ id: "recovery-crash-set", ordinal: 1 }],
        });
        expect(result.stdout).not.toContain("kozane-image:");
        if (retry) expect(observed).toEqual(summary);
        summary = observed;
      }
      const conflict = join(f.destinationRoot, "conflicting-origin.json");
      await fs.writeFile(
        conflict,
        JSON.stringify({ ...JSON.parse(originEvidence!.bytes), generated: {} }),
      );
      const refused = runRecoveryCommand(
        f.destinationRoot,
        "origin",
        expectations,
        conflict,
        "--json",
      );
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
      expect(await recoveryState(f.destinationRoot, persistentFile)).toEqual(finished);
      expect(await recoveryState(f.destinationRoot)).toEqual(finished);
      expect(await recoveryFiles(f.destinationRoot)).toEqual(savedFiles);
      expect(await fs.readFile(originFile, "utf8")).toBe(originEvidence!.bytes);
      const saved = await fs.lstat(originFile, { bigint: true });
      expect([saved.dev, saved.ino, saved.size, saved.mtimeNs, saved.ctimeNs]).toEqual(
        originEvidence!.identity,
      );
    }
    expect(finished.definitions).toEqual(before.definitions);
    for (const [table, rows] of Object.entries(before.tables)) {
      if (
        ![
          "card",
          "action",
          "action_effect_set",
          "action_effect",
          "action_execution",
          "local_asset_manifest",
          "recovery_materialization",
          "action_workspace_run_context",
          "sqlite_sequence",
        ].includes(table)
      )
        expect(finished.tables[table]).toEqual(rows);
    }
    expect(finished.tables.card).toEqual(before.tables.card.filter((row) => row.id !== "retained"));
    expect(
      finished.tables.action_workspace_run_context.filter(
        (row) => row.effect_set_id !== "recovery-crash-set",
      ),
    ).toEqual(before.tables.action_workspace_run_context);
    const contextRows = finished.tables.action_workspace_run_context.filter(
      (row) => row.effect_set_id === "recovery-crash-set",
    );
    expect(contextRows).toHaveLength(1);
    const { sha256, ...context } = JSON.parse(String(contextRows[0].descriptor));
    expect(context).toEqual({
      version: 1,
      identity: {
        workspaceId: f.options.destinationExpected.workspaceId,
        deviceId: f.options.destinationExpected.deviceId,
        epochId: f.options.destinationExpected.epochId,
      },
      selection: JSON.parse(String(before.tables.recovery_epoch_activation[0].descriptor))
        .selection,
    });
    expect(sha256).toBe(createHash("sha256").update(JSON.stringify(context)).digest("hex"));
    for (const table of ["action", "action_effect_set", "action_execution", "action_effect"]) {
      const earlier = finished.tables[table].filter((row) =>
        table === "action"
          ? row.root_id !== "recovery-crash-root"
          : table === "action_effect_set"
            ? row.id !== "recovery-crash-set"
            : row.effect_set_id !== "recovery-crash-set",
      );
      expect(earlier).toEqual(before.tables[table]);
    }
    const newActions = finished.tables.action.filter(
      (row) => row.root_id === "recovery-crash-root",
    );
    const head = before.tables.sqlite_sequence.find((row) => row.name === "action")!.seq as bigint;
    expect(newActions).toHaveLength(4);
    expect(newActions.map((row) => row.seq as bigint).sort((a, b) => (a < b ? -1 : 1))).toEqual(
      [1n, 2n, 3n, 4n].map((offset) => head + offset),
    );
    expect(finished.tables.sqlite_sequence).toEqual(
      before.tables.sqlite_sequence.map((row) =>
        row.name === "action" ? { ...row, seq: head + 4n } : row,
      ),
    );
    expect(finished.tables.action_capture_scope).toEqual([]);
    expect(
      finished.tables.action_effect_set.filter((row) => row.id === "recovery-crash-set"),
    ).toMatchObject([{ root_id: "recovery-crash-root", source: "origin", complete: 1n }]);
    expect(finished.tables.recovery_materialization).toEqual([
      ...before.tables.recovery_materialization,
      { position: 1n, root_id: "recovery-crash-root", effect_set_id: "recovery-crash-set" },
    ]);
    const retained = finished.tables.local_asset_manifest.find(
      (row) => row.owner_id === "recovery-crash-set",
    )!;
    expect(retained).toMatchObject({ owner_kind: "effect-set", state: "retained" });
    expect(JSON.parse(String(retained.manifest))).toEqual(catalog);
    expect(
      finished.tables.local_asset_manifest.find((row) => row.owner_id === "recovery-crash-staging"),
    ).toMatchObject({ state: "released", release_reason: "Captured recovery action" });
    expect(
      finished.tables.local_asset_manifest.filter(
        (row) => row.owner_id !== "recovery-crash-staging" && row.owner_id !== "recovery-crash-set",
      ),
    ).toEqual(
      before.tables.local_asset_manifest.filter((row) => row.owner_id !== "recovery-crash-staging"),
    );
    expect((await activateStagedRecoveryEpoch(options)).changed).toBe(false);
    await runRecoveryWorker(f.destinationRoot, "cleanup");
    expect(await recoveryState(f.destinationRoot)).toEqual(finished);
    for (const [index, entry] of images.entries()) {
      const path = join(f.destinationRoot, entry.name);
      const stat = await fs.lstat(path, { bigint: true });
      expect([stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs]).toEqual(identities[index]);
      expect(
        createHash("sha256")
          .update(await fs.readFile(path))
          .digest("hex"),
      ).toBe(entry.sha256);
    }
    for (const entry of catalog.entries)
      expect(await fs.readFile(join(deletionRoot, entry.name.split("/").pop()!), "utf8")).toBe("");
  },
  120_000,
);
it("rolls back canonical history if protected image bytes change after the initial staged load", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const original = artifacts.loadStagedRecoveryBundle,
    path = join(f.destinationRoot, f.catalog.entries[10].name);
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const result = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return result;
  });
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await expect(installStagedRecoveryActionHistory(options)).rejects.toThrow();
  expect(await count(f.destination, "action")).toBe(0);
  expect((await inspectAssetManifest(f.destination, await f.owner())).record.state).toBe(
    "retained",
  );
  await fs.writeFile(path, f.bytes[10]);
  expect((await installStagedRecoveryActionHistory(options)).changed).toBe(true);
}, 120_000);
