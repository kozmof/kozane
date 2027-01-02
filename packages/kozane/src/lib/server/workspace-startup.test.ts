import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import { readActionWorkspaceEnrollment } from "@kozane/core/actions";
import { readActionWorkspaceMaterialization } from "@kozane/core/recovery";
import { migrations } from "@kozane/core/migrations";
import { migrationHistoryTableSql } from "../../../../core/src/migrations/history-sql.js";
import { openDb, resetDb, type OpenedDb } from "../../db/client.js";
import { migrateNodeDatabase } from "../../db/tx.js";
import { createServiceContext, withMigration, withTx } from "../../db/database.js";
import { _resetWorkspaceRootForTest } from "../../db/internal/config.js";
import { fileDbUrl } from "../db-url.js";
import { create as createNamespace } from "../../services/namespaces.js";
import { removeOne as removeCard, update as updateCard } from "../../services/cards.js";
import {
  imageDirectory,
  storeImage,
  collectUnusedImages,
  retryImageDeletions,
} from "./image-assets.js";
import { UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL } from "../../test-utils/legacy-migrations.js";
import {
  openServiceDb,
  getServiceDb,
  resumeServiceWorkspaceEnrollment,
} from "./service-database.js";
import { assertNoWorkspaceLinks } from "./workspace-links.js";
import { ensureManagedWorkspaceEnrollment } from "./workspace-startup.js";
import * as recovery from "./workspace-recovery.js";
import { recoveryTestTimeouts } from "../../test-utils/recovery-test-timeouts.js";

vi.setConfig(recoveryTestTimeouts);
const roots: string[] = [];
const connections = new Set<OpenedDb>();
const context = createServiceContext();
const rows = async (db: OpenedDb["db"], query: ReturnType<typeof sql>) =>
  (await db.values(query)).map((row) => Array.from(row));
const keys = (value: NonNullable<Awaited<ReturnType<typeof readActionWorkspaceEnrollment>>>) => ({
  workspaceId: value.workspaceId,
  deviceId: value.deviceId,
  epochId: value.epochId,
});
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetDb();
  _resetWorkspaceRootForTest();
  for (const opened of connections) opened.close();
  connections.clear();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
async function fixture(managed = true, migrate = true) {
  const root = await fs.mkdtemp(join(tmpdir(), "kozane-mandatory-workspace-"));
  roots.push(root);
  await fs.mkdir(join(root, ".kozane"));
  await fs.writeFile(join(root, ".kozane", "config.json"), JSON.stringify({ name: "Startup" }));
  const path = managed ? join(root, ".kozane", "kozane.db") : join(root, "custom.sqlite");
  const raw = await openDb(fileDbUrl(path));
  connections.add(raw);
  if (migrate) await migrateNodeDatabase(raw.db, { migrationsFolder: resolve("drizzle") });
  return { root, path, raw, db: raw.db, url: fileDbUrl(path) };
}
async function connect(url: string, root?: string) {
  const opened = await openServiceDb(url, root);
  connections.add(opened);
  return opened;
}

it("enrolls populated workspaces before opening, keeps stable identity and stamps ordinary service writes", async () => {
  const f = await fixture();
  await f.db.run(sql`INSERT INTO namespace VALUES('seeded','Existing data',0)`);
  const first = await connect(f.url);
  const identity = await readActionWorkspaceEnrollment(first.db);
  expect(identity).not.toBeNull();
  expect(
    (
      await readActionWorkspaceMaterialization(first.db, keys(identity!))
    ).baseline.projection.tables.find((t) => t.name === "namespace")?.rows,
  ).toHaveLength(1);
  await expect(f.db.run(sql`UPDATE namespace SET name='Raw'`)).rejects.toMatchObject({
    cause: expect.objectContaining({ message: expect.stringContaining("stamped capture") }),
  });
  await createNamespace(first.db, context, { name: "Recorded" });
  expect(await rows(first.db, sql`SELECT kind FROM action`)).toEqual([["namespaces.create"]]);
  const second = await connect(f.url);
  expect(await readActionWorkspaceEnrollment(second.db)).toEqual(identity);
  expect(await rows(second.db, sql`SELECT state FROM action_workspace_transition`)).toEqual([
    ["completed"],
  ]);
});

it.each([19, 48])(
  "upgrades unenrolled schema %i without changing shared rows and records across fresh connections",
  async (version) => {
    const f = await fixture(true, false);
    await withMigration(f.db, async (handle) => {
      await handle.run(sql.raw(migrationHistoryTableSql));
      return migrations
        .filter((migration) => migration.idx <= version)
        .flatMap((migration) => [
          ...migration.statements.map((statement) => ({ sql: statement, args: [] })),
          {
            sql: "INSERT INTO __drizzle_migrations(hash,created_at) VALUES(?,?)",
            args: [migration.hash, migration.when],
          },
        ]);
    });
    await f.db.run(sql`INSERT INTO namespace VALUES('old','Existing workspace',0)`);
    await f.db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','old','Inbox',1)`,
    );
    await f.db.run(
      sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','old','Base',1)`,
    );
    await f.db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('old-card','p','l','Unchanged',9007199254740993,-9223372036854775808)`,
    );
    const before = await rows(
      f.db,
      sql`SELECT id,content,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`,
    );
    await migrateNodeDatabase(f.db, { migrationsFolder: resolve("drizzle") });
    expect(
      await rows(
        f.db,
        sql`SELECT id,content,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`,
      ),
    ).toEqual(before);
    const schema = await rows(f.db, sql`SELECT name,sql FROM sqlite_schema ORDER BY name`);
    const first = await connect(f.url);
    await createNamespace(first.db, context, { name: "First connection" });
    first.close();
    connections.delete(first);
    const second = await connect(f.url);
    await createNamespace(second.db, context, { name: "Reopened connection" });
    expect(await rows(second.db, sql`SELECT schema_ver FROM action ORDER BY seq`)).toEqual([
      [49],
      [49],
    ]);
    expect(
      await rows(second.db, sql`SELECT count(*) FROM action_effect_set WHERE complete=1`),
    ).toEqual([[2]]);
    expect(await rows(second.db, sql`SELECT * FROM kozane_action_capture_context`)).toEqual([]);
    expect(await rows(second.db, sql`SELECT * FROM kozane_action_capture_effect`)).toEqual([]);
    expect(await rows(second.db, sql`SELECT name,sql FROM sqlite_schema ORDER BY name`)).toEqual(
      schema,
    );
    expect(await rows(second.db, sql`SELECT name FROM sqlite_temp_schema`)).toEqual([]);
  },
);

it("keeps baseline image protection after the last live reference disappears", async () => {
  const f = await fixture();
  const url = await storeImage(f.root, f.db, "baseline.svg", Buffer.from("<svg/>"));
  await f.db.run(sql`INSERT INTO namespace VALUES('seeded',${"kozane-image:" + url},0)`);
  const opened = await connect(f.url);
  const identity = await readActionWorkspaceEnrollment(opened.db);
  const selection = await readActionWorkspaceMaterialization(opened.db, keys(identity!));
  expect(
    selection.baseline.projection.tables.find((t) => t.name === "namespace")?.rows,
  ).toHaveLength(1);
  expect(
    await rows(opened.db, sql`SELECT state FROM local_asset_manifest WHERE owner_kind='baseline'`),
  ).toEqual([["retained"]]);
  // The ordinary rename is captured and its before-image also retains this image.
  const { rename } = await import("../../services/namespaces.js");
  await rename(opened.db, context, "seeded", { name: "No longer live" });
  await collectUnusedImages(f.root, opened.db, Date.now() + 86400000 * 100);
  expect(await fs.readFile(join(imageDirectory(f.root), url.split("/").at(-1)!), "utf8")).toBe(
    "<svg/>",
  );
});

it("keeps interrupted initialization blocked across reopen until an explicit resume verifies the original hashes", async () => {
  const f = await fixture();
  const url = await storeImage(f.root, f.db, "baseline.svg", Buffer.from("<svg/>"));
  const path = join(imageDirectory(f.root), url.split("/").at(-1)!);
  await f.db.run(sql`INSERT INTO namespace VALUES('seeded',${"kozane-image:" + url},0)`);
  const initialize = recovery.initializeManagedActionWorkspace;
  vi.spyOn(recovery, "initializeManagedActionWorkspace").mockImplementationOnce(async (options) => {
    await fs.writeFile(path, "Changed after reservation");
    return initialize(options);
  });
  await expect(connect(f.url)).rejects.toThrow("initialization is pending");
  const before = await rows(f.db, sql`SELECT request,source FROM action_workspace_transition`);
  const reopened = await connect(f.url);
  await expect(createNamespace(reopened.db, context, { name: "Blocked" })).rejects.toThrow(
    "blocked by a transition",
  );
  await expect(f.db.run(sql`UPDATE namespace SET name='Raw'`)).rejects.toThrow();
  await expect(ensureManagedWorkspaceEnrollment(reopened.db, true)).rejects.toThrow(
    "initialization is pending",
  );
  expect(await rows(f.db, sql`SELECT request,source FROM action_workspace_transition`)).toEqual(
    before,
  );
  expect(await fs.readFile(path, "utf8")).toBe("Changed after reservation");
  await fs.writeFile(path, "<svg/>");
  await ensureManagedWorkspaceEnrollment(reopened.db, true);
  expect(await readActionWorkspaceEnrollment(reopened.db)).not.toBeNull();
  expect(await rows(f.db, sql`SELECT state FROM action_workspace_transition`)).toEqual([
    ["completed"],
  ]);
});

it("waits for another process to finish enrolling before it refuses a write", async () => {
  const f = await fixture();
  const initialize = recovery.initializeManagedActionWorkspace;
  let finish!: () => void;
  const held = new Promise<void>((resolve) => (finish = resolve));
  let staged!: () => void;
  const reserved = new Promise<void>((resolve) => (staged = resolve));
  vi.spyOn(recovery, "initializeManagedActionWorkspace").mockImplementationOnce(async (options) => {
    staged();
    await held;
    return initialize(options);
  });
  const server = connect(f.url);
  await reserved;
  const command = await connect(f.url);
  const write = createNamespace(command.db, context, { name: "Waited" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  finish();
  await server;
  await write;
  expect(await rows(f.db, sql`SELECT name FROM namespace`)).toEqual([["Waited"]]);
});

it("names the recovery command and waits only once for an interrupted enrollment", async () => {
  const f = await fixture();
  vi.spyOn(recovery, "initializeManagedActionWorkspace").mockRejectedValueOnce(
    Error("Interrupted"),
  );
  await expect(connect(f.url)).rejects.toThrow("initialization is pending");
  const { db } = await connect(f.url);
  const write = () => createNamespace(db, context, { name: "Blocked" });
  await expect(write()).rejects.toMatchObject({
    message: expect.stringContaining("run 'kozane db migrate' to resume it"),
  });
  const started = performance.now();
  await expect(write()).rejects.toThrow("kozane db migrate");
  expect(performance.now() - started).toBeLessThan(2_000);
  await resumeServiceWorkspaceEnrollment(f.url, f.root);
  await write();
  expect(await rows(f.db, sql`SELECT name FROM namespace`)).toEqual([["Blocked"]]);
});

it("refuses service startup before migrations instead of allowing uncaptured writes", async () => {
  const f = await fixture(true, false);
  await expect(connect(f.url)).rejects.toThrow("requires current migrations");
  expect(await rows(f.db, sql`SELECT name FROM sqlite_schema WHERE type='table'`)).toEqual([]);
});

it("refuses a symlinked managed database before reserving workspace authority", async () => {
  const f = await fixture();
  // Move a self-contained database, rather than separating its live WAL from its main file.
  await f.db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
  f.raw.close();
  connections.delete(f.raw);
  const foreign = join(f.root, "foreign.sqlite");
  await fs.rename(f.path, foreign);
  const other = await openDb(fileDbUrl(foreign));
  connections.add(other);
  await fs.symlink(foreign, f.path);
  await expect(connect(f.url)).rejects.toThrow(`${f.path} is a symlink to ${foreign}`);
  expect(await rows(other.db, sql`SELECT 1 FROM action_workspace_enrollment`)).toEqual([]);
  expect(await rows(other.db, sql`SELECT 1 FROM action_workspace_transition`)).toEqual([]);
});

it("enrolls the configured custom database while binding assets to the actual workspace", async () => {
  const f = await fixture(false);
  const opened = await connect(f.url, f.root);
  await createNamespace(opened.db, context, { name: "Custom" });
  expect(await readActionWorkspaceEnrollment(opened.db)).not.toBeNull();
  expect(await rows(opened.db, sql`SELECT kind FROM action`)).toEqual([["namespaces.create"]]);
});

it("enrolls the server's cached database and captures its ordinary services", async () => {
  const f = await fixture();
  vi.stubEnv("KOZANE_WORKSPACE_ROOT", f.root);
  vi.stubEnv("DATABASE_URL", f.url);
  _resetWorkspaceRootForTest();
  const db = await getServiceDb();
  expect(await readActionWorkspaceEnrollment(db)).not.toBeNull();
  expect(await getServiceDb()).toBe(db);
  await createNamespace(db, context, { name: "Server" });
  expect(await rows(db, sql`SELECT kind FROM action`)).toEqual([["namespaces.create"]]);
});

it("explicitly resumes custom database initialization against its original workspace binding", async () => {
  const f = await fixture(false);
  vi.spyOn(recovery, "initializeManagedActionWorkspace").mockRejectedValueOnce(
    Error("Interrupted"),
  );
  await expect(connect(f.url, f.root)).rejects.toThrow("initialization is pending");
  const pending = await rows(f.db, sql`SELECT request,source FROM action_workspace_transition`);
  const reopened = await connect(f.url, f.root);
  await expect(createNamespace(reopened.db, context, { name: "Blocked" })).rejects.toThrow(
    "blocked by a transition",
  );
  expect(await rows(f.db, sql`SELECT request,source FROM action_workspace_transition`)).toEqual(
    pending,
  );
  await resumeServiceWorkspaceEnrollment(f.url, f.root);
  const ready = await connect(f.url, f.root);
  await createNamespace(ready.db, context, { name: "Resumed" });
  expect(await rows(f.db, sql`SELECT request,source FROM action_workspace_transition`)).toEqual(
    pending,
  );
  expect(await rows(f.db, sql`SELECT state FROM action_workspace_transition`)).toEqual([
    ["completed"],
  ]);
  expect(await rows(f.db, sql`SELECT kind FROM action`)).toEqual([["namespaces.create"]]);
});

it("refuses an unreleased enrolled epoch on opening and explicit migration while preserving its ledger", async () => {
  const f = await fixture();
  const legacy = migrations.find((migration) => migration.idx === 47)!;
  await withMigration(f.db, async () => [
    ...UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL.map((sql) => ({ sql, args: [] })),
    { sql: "DELETE FROM __drizzle_migrations WHERE created_at>=?", args: [legacy.when] },
    ...legacy.statements.map((sql) => ({ sql, args: [] })),
    {
      sql: "INSERT INTO __drizzle_migrations(hash,created_at) VALUES(?,?)",
      args: [legacy.hash, legacy.when],
    },
  ]);
  const identity = { workspaceId: "legacy-workspace", deviceId: "device", epochId: "old-epoch" };
  await f.db.run(
    sql`INSERT INTO action_workspace_enrollment VALUES(1,${JSON.stringify({
      version: 1,
      ...identity,
      schemaId: legacy.id,
      rowEncodingVersion: 1,
      baselineSha256: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
    })},47)`,
  );
  await withTx(f.db, async (tx) => {
    await tx.run(
      sql`INSERT INTO action_capture_scope VALUES(1,'legacy-root','legacy-root','legacy-set','device','old-epoch',47,'handler')`,
    );
    await tx.run(sql`INSERT INTO namespace VALUES('legacy','Legacy workspace',0)`);
    await tx.run(
      sql`INSERT INTO action(id,root_id,parent_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES('legacy-root','legacy-root',NULL,'legacy',1,'{}','{}','1','device','old-epoch',47)`,
    );
    await tx.run(sql`INSERT INTO action_effect_set VALUES('legacy-set','legacy-root','origin',0)`);
    await tx.run(
      sql`INSERT INTO action_execution VALUES('legacy-set','legacy-root',NULL,'legacy',1,0,'{}','{}')`,
    );
    await tx.run(
      sql`INSERT INTO action_effect VALUES('legacy-set','legacy-root','legacy-root',0,'namespace','I','{"id":["text","legacy"]}',NULL,'{"id":["text","legacy"],"name":["text","Legacy workspace"],"is_default":["integer","0"]}')`,
    );
    await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id='legacy-set'`);
    await tx.run(sql`DELETE FROM action_capture_scope`);
  });
  const before = await rows(f.db, sql`SELECT * FROM action ORDER BY seq`);
  await migrateNodeDatabase(f.db, { migrationsFolder: resolve("drizzle") });
  const authority = await rows(f.db, sql`SELECT * FROM action_workspace_enrollment`);
  await expect(connect(f.url)).rejects.toThrow("Unsupported workspace source epoch schema");
  await expect(ensureManagedWorkspaceEnrollment(f.db, true)).rejects.toThrow(
    "Unsupported workspace source epoch schema",
  );
  expect(await rows(f.db, sql`SELECT * FROM action ORDER BY seq`)).toEqual(before);
  expect(await rows(f.db, sql`SELECT * FROM action_workspace_enrollment`)).toEqual(authority);
  expect(await rows(f.db, sql`SELECT * FROM action_workspace_transition`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT name FROM namespace WHERE id='legacy'`)).toEqual([
    ["Legacy workspace"],
  ]);
});

it("captures an explicit memory session while keeping persistent rows and image files intact", async () => {
  const f = await fixture();
  vi.stubEnv("KOZANE_WORKSPACE_ROOT", f.root);
  vi.stubEnv("DATABASE_URL", ":memory:");
  vi.stubEnv("KOZANE_MEMORY_MODE", "1");
  _resetWorkspaceRootForTest();
  const db = await getServiceDb();
  await createNamespace(db, context, { name: "Memory" });
  expect(await rows(db, sql`SELECT kind FROM action`)).toEqual([["namespaces.create"]]);
  expect(await readActionWorkspaceEnrollment(f.db)).toBeNull();
  expect(await rows(f.db, sql`SELECT id FROM namespace`)).toEqual([]);
  const images = imageDirectory(f.root);
  const filename = "00000000-0000-4000-8000-000000000001.svg";
  await fs.mkdir(join(images, ".pending-delete"), { recursive: true });
  await fs.writeFile(join(images, filename), "Persistent image bytes");
  await fs.writeFile(join(images, ".pending-delete", filename), "");
  await retryImageDeletions(f.root, db);
  await collectUnusedImages(f.root, db, Date.now() + 86400000 * 100);
  expect(await fs.readFile(join(images, filename), "utf8")).toBe("Persistent image bytes");
  expect(await fs.readFile(join(images, ".pending-delete", filename), "utf8")).toBe("");
});

it("opens a workspace whose card outlived its image, then lets the card be edited and deleted", async () => {
  const f = await fixture();
  const filename = "00000000-0000-4000-8000-000000000001.svg";
  await f.db.run(sql`INSERT INTO namespace VALUES('n','Main',1)`);
  await f.db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)`,
  );
  await f.db.run(sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)`);
  for (const id of ["edited", "deleted"])
    await f.db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES(${id},'p','l',${"kozane-image:/api/images/" + filename},1,1)`,
    );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const opened = await connect(f.url);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(filename));
  await updateCard(opened.db, context, "n", "edited", { content: "Text" });
  await removeCard(opened.db, context, "n", "deleted");
  expect(await rows(opened.db, sql`SELECT id,content FROM card`)).toEqual([["edited", "Text"]]);
  warn.mockClear();
  await connect(f.url);
  expect(warn).not.toHaveBeenCalled();
});

it.each(["kozane.db", ".kozane"])(
  "refuses a symlinked %s before migrating, and names the repair",
  async (linked) => {
    const f = await fixture(true, false);
    f.raw.close();
    connections.delete(f.raw);
    const path = linked === ".kozane" ? join(f.root, ".kozane") : f.path;
    const target = join(f.root, "elsewhere");
    await fs.rename(path, target);
    await fs.symlink(target, path);
    const database = linked === ".kozane" ? join(target, "kozane.db") : target;
    const before = await fs.readFile(database);
    expect(() => assertNoWorkspaceLinks(f.url)).toThrow(`${path} is a symlink to ${target}`);
    expect(await fs.readFile(database)).toEqual(before);
  },
);
