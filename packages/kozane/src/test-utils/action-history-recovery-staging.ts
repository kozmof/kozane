import { beforeEach, afterEach, afterAll, onTestFinished, expect, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import type { AssetManifest } from "@kozane/core";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createClient } from "@libsql/client";
import { sql } from "drizzle-orm";
import {
  rememberActionHistoryCheckpoint,
  rememberSharedRecoveryActionArchiveCheckpoint,
  rememberSharedRecoveryRunArchiveCheckpoint,
  rememberRecoveryAssetCheckpoint,
  rememberRunArchiveAssetCheckpoint,
  inspectRecoveryStagingDestination,
} from "@kozane/core/recovery";
import { migrations } from "@kozane/core/migrations";
import { createTestWorkspace } from "./workspace.js";
import { createTestDB } from "./db.js";
import { openDb } from "../db/client.js";
import { fileDbUrl } from "../lib/db-url.js";
import {
  createRecoveryValidationFactory,
  recoveryTestTimeouts,
} from "./recovery-validation-database.js";
import { actionHistoryBundleFixture } from "./action-history-bundle.js";
import { archiveImageNames } from "./action-history-archive-images.js";
import { reserveAssetManifest } from "../db/api/asset-manifest.js";
import { saveRegisteredActionHistoryRecoveryBundle } from "../lib/server/action-history-recovery-bundle.js";
import { registeredRecoveryDestinationImageOwner } from "../lib/server/recovery-image-installation.js";

vi.mock("../lib/server/recovery-bundle-installation.js", async (original) => ({
  ...(await original<typeof import("../lib/server/recovery-bundle-installation.js")>()),
}));
vi.mock("../lib/server/staged-recovery-bundle.js", async (original) => ({
  ...(await original<typeof import("../lib/server/staged-recovery-bundle.js")>()),
}));
vi.mock("../lib/server/recovery-payload-files.js", async (original) => ({
  ...(await original<typeof import("../lib/server/recovery-payload-files.js")>()),
}));
vi.setConfig(recoveryTestTimeouts);
export let root: string;
export const openValidationDatabase = createRecoveryValidationFactory();
export const validationDatabases: Awaited<ReturnType<typeof openValidationDatabase>>[] = [];
export async function validationDatabase() {
  const opened = await openValidationDatabase();
  validationDatabases.push(opened);
  return opened.db;
}
let templateRoot: string | undefined;
let sourceTemplate: ReturnType<typeof prepareSourceTemplate> | undefined;
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  // Publish the common source once through production. Cases copy its bytes into
  // independent files and still run their own staging, validation and activation.
  await (sourceTemplate ??= prepareSourceTemplate());
  root = createTestWorkspace("kozane-canonical-recovery-staging-");
}, 120_000);
afterEach(async () => {
  // A timed-out setup hook can still be publishing the source. Drain it before closing clients.
  await sourceTemplate?.catch(() => {});
  for (const opened of validationDatabases.splice(0)) opened.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(async () => {
  if (templateRoot) await fs.rm(templateRoot, { recursive: true, force: true });
});
async function prepareSource(catalog: AssetManifest) {
  const source = await actionHistoryBundleFixture({ catalog });
  return {
    captured: source.captured,
    sources: source.sources,
    catalog: source.catalog,
    assets: source.assets,
    contents: source.contents,
    bundle: source.bundle,
  };
}
async function prepareSourceTemplate() {
  templateRoot = await fs.mkdtemp(join(tmpdir(), "kozane-recovery-source-template-"));
  const sourceRoot = join(templateRoot, "source"),
    destinationRoot = join(templateRoot, "destination");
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
    source = await prepareSource(catalog),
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
  const unpublished = join(templateRoot, "unpublished");
  await fs.mkdir(unpublished);
  await fs.cp(join(sourceRoot, ".kozane"), join(unpublished, ".kozane"), { recursive: true });
  await db.run(sql`VACUUM INTO ${join(unpublished, "catalog.sqlite")}`);
  const options = sourceOptions(source, sourceRoot, db, destinationRoot, destination, "complete");
  await saveRegisteredActionHistoryRecoveryBundle({
    ...options,
    input: source.bundle.index,
    contents: source.contents,
  });
  const published = join(templateRoot, "published");
  await fs.mkdir(published);
  await fs.cp(join(sourceRoot, ".kozane"), join(published, ".kozane"), { recursive: true });
  await db.run(sql`VACUUM INTO ${join(published, "catalog.sqlite")}`);
  // Publication can allocate many native validation handles. None belong to a case.
  for (const opened of validationDatabases.splice(0)) opened.close();
  await globalThis.gc?.({ type: "major", execution: "async" });
  return { source, catalog, bytes, prior, unpublished, published };
}
function sourceOptions(
  source: Awaited<ReturnType<typeof prepareSource>>,
  sourceRoot: string,
  db: Awaited<ReturnType<typeof createTestDB>>,
  destinationRoot: string,
  destination: typeof db,
  mode: "complete" | "shared-only",
) {
  const cp = source.sources.checkpoints;
  return {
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
    createValidationDatabase: validationDatabase,
  };
}
export async function fixture(
  mode: "complete" | "shared-only" = "complete",
  publish = true,
  directory = root,
) {
  const template = await sourceTemplate!,
    { source, catalog, prior } = structuredClone({
      source: template.source,
      catalog: template.catalog,
      prior: template.prior,
    }),
    bytes = template.bytes.map((bytes) => Buffer.from(bytes)),
    sourceRoot = join(directory, "source"),
    destinationRoot = join(directory, "destination");
  await fs.mkdir(directory, { recursive: true });
  await fs.cp(publish ? template.published : template.unpublished, sourceRoot, { recursive: true });
  await fs.mkdir(destinationRoot);
  const opened = await openDb(fileDbUrl(join(sourceRoot, "catalog.sqlite")));
  onTestFinished(opened.close);
  const db = opened.db,
    destination = await createTestDB(join(destinationRoot, "destination.sqlite")),
    validate = vi.fn(validationDatabase),
    options = {
      ...sourceOptions(source, sourceRoot, db, destinationRoot, destination, mode),
      createValidationDatabase: validate,
    },
    cp = source.sources.checkpoints;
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
export async function count(db: Awaited<ReturnType<typeof createTestDB>>, table: string) {
  return (await db.values(sql`SELECT count(*) FROM ${sql.identifier(table)}`))[0][0];
}
export async function writeActivationRequest(f: Awaited<ReturnType<typeof fixture>>) {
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
export function recoveryCliEntry() {
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  return process.env.KOZANE_CLI_TEST_BUILT === "1"
    ? [resolve("packages/kozane/dist/cli/index.js")]
    : ["--import", loader, resolve("packages/kozane/src/cli/index.ts")];
}
export function runRecoveryCommand(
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
export function runRecoveryCli(destinationRoot: string, expectations: string, ...flags: string[]) {
  return runRecoveryCommand(destinationRoot, "inspect", expectations, ...flags);
}
export async function prepareRecoveryCli(f: Awaited<ReturnType<typeof fixture>>) {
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
export function recoveryOriginRequest(f: Awaited<ReturnType<typeof fixture>>) {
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
export async function interruptRecoveryCli(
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
export async function runRecoveryWorker(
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
export async function recoveryState(destinationRoot: string, databaseFile = "destination.sqlite") {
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
export async function recoveryFiles(destinationRoot: string, exclude: readonly string[] = []) {
  const result: Record<string, unknown> = {};
  const visit = async (directory: string) => {
    for (const entry of await fs.readdir(join(destinationRoot, directory), {
      withFileTypes: true,
    })) {
      const relative = join(directory, entry.name);
      if (entry.isDirectory()) await visit(relative);
      else if (!exclude.includes(relative)) {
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
