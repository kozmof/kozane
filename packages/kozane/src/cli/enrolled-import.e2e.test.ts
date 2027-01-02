import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { sql, type SQL } from "drizzle-orm";
import { enrollEmptyActionWorkspace } from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DB,
  type DatabaseHandle,
} from "../db/database.js";
import type { OpenedDb } from "../db/client.js";
import { openDb as openRawDb } from "../db/client.js";
import { namespaces } from "@kozane/core/services";
import { migrateNodeDatabase } from "../db/tx.js";
import { serviceWorkspaceFile, rememberServiceWorkspaceFile } from "../db/service-action-host.js";
import { openServiceFixtureDb as openServiceDb } from "../test-utils/service-database.js";
import { bindEnrolledServiceActions } from "../lib/server/enrolled-service-actions.js";
import { fileDbUrl } from "../lib/db-url.js";
import { storeImage, imageDirectory } from "../lib/server/image-assets.js";
import * as handoff from "../lib/server/shared-import-images.js";
import * as retention from "../lib/server/image-manifest-retention.js";
import * as repairActions from "../../../core/src/actions/repair.js";
import type { DB as SourceDB } from "../../../core/src/database.js";
import { captureHistoryWriterState } from "../test-utils/action-history-writer.js";
import { importFixtureDbJson } from "../test-utils/db-json-conversion.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../core/src/actions/local-tables.js";
import { defaultConfig } from "./lib/config.js";
import { seedNamespaceWithActions } from "./lib/namespace-seed-action.js";
import { createCardWithActions } from "./lib/card-create-action.js";
import { importDbJson, importDbJsonWithResult } from "./lib/db-json/import.js";
import { prepareManagedDbJsonImport } from "./lib/db-json/managed-import.js";
import {
  TABLES,
  EXPORT_KIND,
  EXPORT_VERSION,
  type DbJsonDump,
  type TableRows,
} from "./lib/db-json/format.js";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const context = createServiceContext();
const roots: string[] = [],
  connections: OpenedDb[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const opened of connections.splice(0)) opened.close();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
const rows = async (db: DB, query: SQL) => (await db.values(query)).map((row) => Array.from(row));
const state = (db: DB) => captureHistoryWriterState(db as unknown as SourceDB);
const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
async function fixture(enrolled = true) {
  const root = await fs.mkdtemp(join(tmpdir(), "kozane-enrolled-import-"));
  roots.push(root);
  await fs.mkdir(join(root, ".kozane"));
  await fs.writeFile(join(root, ".kozane", "config.json"), JSON.stringify(defaultConfig("Import")));
  const url = fileDbUrl(join(root, ".kozane", "kozane.db"));
  const opened = await openServiceDb(url);
  connections.push(opened);
  await migrateNodeDatabase(opened.db, { migrationsFolder: resolve("drizzle") });
  const db = opened.db;
  if (enrolled)
    await enrollEmptyActionWorkspace(db, {
      workspaceId: "workspace",
      deviceId: "device",
      epochId: "epoch",
    });
  if (enrolled) await seedNamespaceWithActions({ db, name: "main" });
  else {
    const namespace = await namespaces.create(db, context, { name: "main" });
    await namespaces.setDefault(db, context, namespace.id);
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','destination/private','workspace_relative',9007199254740993)`,
  );
  await db.run(
    sql`INSERT INTO local_file_operation(id,kind,version,taskspace_id,namespace_id,path,path_kind,state,intent,created_at) VALUES('destination-op','taskspace.claim',1,'orphan','absent','destination/private','workspace_relative','pending','opaque intent',9223372036854775807)`,
  );
  return { root, url, db };
}
function dump(content = "Imported") {
  const tables = Object.fromEntries(TABLES.map(({ name }) => [name, []])) as unknown as TableRows;
  const add = (name: keyof TableRows, values: Record<string, string | number | null>) => {
    const table = TABLES.find((table) => table.name === name)!;
    tables[name].push({
      ...Object.fromEntries(table.columns.map((column) => [column, null])),
      ...values,
    });
  };
  add("namespace", { id: "n", name: "Incoming", is_default: 1 });
  add("partition", { id: "p", namespace_id: "n", name: "General", is_default: 1 });
  add("layer", { id: "l", namespace_id: "n", name: "Base", position: 0, is_default: 1 });
  add("inventory", { id: "i", namespace_id: "n", name: "Box", pos_x: 0, pos_y: 0 });
  for (const [id, text, slot] of [
    ["first", "word ".repeat(40), 0],
    ["second", content, 6],
  ] as const)
    add("card", {
      id,
      partition_id: "p",
      layer_id: "l",
      content: text,
      pos_x: 0,
      pos_y: 0,
      z_index: 0,
      inventory_id: "i",
      inventory_slot: slot,
      created_at: 100,
      updated_at: 200,
    });
  add("taskspace_local", {
    taskspace_id: "incoming-only",
    path: "source/private",
    path_kind: "workspace_relative",
    last_seen_at: 300,
  });
  add("local_asset_manifest", {
    owner_kind: "recovery",
    owner_id: "incoming-only",
    manifest: '{"version":1,"entries":[]}',
    state: "pending",
    created_at: 300,
  });
  return {
    kind: EXPORT_KIND,
    version: EXPORT_VERSION,
    exportedAt: "2026-12-16T00:00:00Z",
    migrations: { applied: null, latest: null },
    tables,
  } satisfies DbJsonDump;
}
async function unchanged(db: DB, before: Awaited<ReturnType<typeof state>>, failed = false) {
  const after = await state(db);
  for (const [name, value] of Object.entries(before)) {
    if (name === "local_asset_manifest") continue;
    if (!failed && ["action_workspace_selection", "action_workspace_run_context"].includes(name)) {
      expect(after[name], name).toEqual(expect.arrayContaining(value as unknown[]));
      continue;
    }
    if (failed || [...localTableNames, ...recoveryDestinationTableNames].includes(name))
      expect(after[name], name).toEqual(value);
  }
}
async function rootHistory(db: DB) {
  return rows(db, sql`SELECT id,kind FROM action WHERE parent_id IS NULL ORDER BY seq`);
}
async function incomingImage(f: Awaited<ReturnType<typeof fixture>>) {
  const url = await storeImage(f.root, f.db, "incoming.svg", bytes);
  const filename = String(
    (
      await f.db.values(sql`SELECT filename FROM local_image_upload ORDER BY rowid DESC LIMIT 1`)
    )[0][0],
  );
  return {
    content: `kozane-image:${url}`,
    path: join(imageDirectory(f.root), filename),
    name: `.kozane/assets/images/${filename}`,
  };
}

it("captures import and repair together, preserves destination local authority and hands off staged images", async () => {
  const f = await fixture();
  const previous = await incomingImage(f);
  await createCardWithActions({ db: f.db, context, content: previous.content });
  const image = await incomingImage(f);
  const before = await state(f.db);
  const result = await importDbJsonWithResult(f.url, dump(image.content), {
    repair: "inventories",
  });
  expect(result.localPolicy).toBe("preserve-existing");
  expect(result.counts.card).toBe(2);
  expect(result.counts.taskspace_local).toBe(0);
  expect(result.ignoredLocalCounts.taskspace_local).toBe(1);
  expect(result.repair!.moved.map((entry) => entry.cardId)).toEqual(["second"]);
  const [id, kind] = (await rootHistory(f.db)).at(-1)!;
  expect(kind).toBe("system.compose");
  expect(await rows(f.db, sql`SELECT kind FROM action WHERE root_id=${id} ORDER BY seq`)).toEqual([
    ["system.compose"],
    ["system.import"],
    ["system.repair"],
  ]);
  expect(await rows(f.db, sql`SELECT created_at,updated_at FROM card`)).toEqual([
    [100, 200],
    [100, 200],
  ]);
  expect(
    await rows(f.db, sql`SELECT state FROM local_asset_manifest WHERE owner_kind='pending-work'`),
  ).toEqual([["released"]]);
  const manifest = JSON.parse(
    String(
      (
        await f.db.values(
          sql`SELECT manifest FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${id}`,
        )
      )[0][0],
    ),
  );
  expect(manifest.entries.map((entry: { name: string }) => entry.name)).toEqual(
    [previous.name, image.name].sort(),
  );
  expect(await rows(f.db, sql`SELECT state FROM local_image_upload`)).toEqual([
    ["completed"],
    ["completed"],
  ]);
  // Upload completion is the deliberate local handoff in this import.
  const withoutUpload = { ...before };
  delete withoutUpload.local_image_upload;
  await unchanged(f.db, withoutUpload);
  expect((await state(f.db)).local_asset_manifest).toEqual(
    expect.arrayContaining(before.local_asset_manifest as unknown[]),
  );
  expect(await fs.readFile(previous.path)).toEqual(bytes);
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
});

it("records a standalone import without implicit repair through the existing counts API", async () => {
  const f = await fixture();
  const counts = await importDbJson(f.url, dump());
  expect(counts.card).toBe(2);
  expect((await rootHistory(f.db)).at(-1)![1]).toBe("system.import");
  expect(await rows(f.db, sql`SELECT inventory_slot FROM card WHERE id='second'`)).toEqual([[6]]);
});

it("preserves destination-local authority and ignores removed recording options", async () => {
  const f = await fixture(),
    before = await state(f.db),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  const options = { repair: "inventories" as const };
  Object.defineProperty(options, "recording", { get: getter });
  const result = await prepareManagedDbJsonImport(dump(), options)(f.db);
  expect(getter).not.toHaveBeenCalled();
  expect(result.localPolicy).toBe("preserve-existing");
  expect(result.ignoredLocalCounts.taskspace_local).toBe(1);
  expect((await state(f.db)).taskspace_local).toEqual(before.taskspace_local);
  expect((await state(f.db)).local_asset_manifest).toEqual(
    expect.arrayContaining(before.local_asset_manifest as unknown[]),
  );
});

it("refuses conversion-only fixture setup on managed workspace connections", async () => {
  const f = await fixture(),
    before = await state(f.db);
  await expect(importFixtureDbJson(f.url, dump())).rejects.toThrow(
    "Conversion fixtures require an unbound database",
  );
  expect(await state(f.db)).toEqual(before);
});

it("owns shared input, local exclusions and repair options before staging yields", async () => {
  const f = await fixture();
  const source = dump(),
    options: { repair?: "inventories" } = { repair: "inventories" };
  const execute = prepareManagedDbJsonImport(source, options);
  const pending = execute(f.db);
  source.tables.card[1].content = "Changed later";
  source.tables.taskspace_local[0].path = "changed/private";
  delete options.repair;
  const result = await pending;
  expect(await rows(f.db, sql`SELECT content FROM card WHERE id='second'`)).toEqual([["Imported"]]);
  expect(result.repair!.moved.map((entry) => entry.cardId)).toEqual(["second"]);
  expect(await rows(f.db, sql`SELECT path FROM taskspace_local`)).toEqual([
    ["destination/private"],
  ]);
});

it("rolls back imported rows and history when repair fails and preserves committed staging for retry", async () => {
  const f = await fixture();
  const before = await state(f.db),
    failure = Error("Repair refused");
  const repair = vi.spyOn(repairActions, "runRequestedRepairInTx").mockRejectedValueOnce(failure);
  await expect(importDbJsonWithResult(f.url, dump(), { repair: "inventories" })).rejects.toBe(
    failure,
  );
  await unchanged(f.db, before, true);
  expect(
    await rows(f.db, sql`SELECT state FROM local_asset_manifest WHERE owner_kind='pending-work'`),
  ).toEqual([["retained"]]);
  repair.mockRestore();
  await importDbJsonWithResult(f.url, dump(), { repair: "inventories" });
  expect(
    await rows(
      f.db,
      sql`SELECT state FROM local_asset_manifest WHERE owner_kind='pending-work' ORDER BY rowid`,
    ),
  ).toEqual([["retained"], ["released"]]);
});

it("rolls back image handoff and upload completion if publication fails after releasing the stage", async () => {
  const f = await fixture(),
    image = await incomingImage(f);
  const before = await state(f.db),
    publish = handoff.publishSharedImportImagesInTx,
    failure = Error("Publication refused");
  vi.spyOn(handoff, "publishSharedImportImagesInTx").mockImplementationOnce(async (...args) => {
    await publish(...args);
    throw failure;
  });
  await expect(
    importDbJsonWithResult(f.url, dump(image.content), { repair: "inventories" }),
  ).rejects.toBe(failure);
  await unchanged(f.db, before, true);
  expect(
    await rows(f.db, sql`SELECT state FROM local_asset_manifest WHERE owner_kind='pending-work'`),
  ).toEqual([["retained"]]);
  expect(await fs.readFile(image.path)).toEqual(bytes);
});

it("rolls back a rejected root commit while retaining staging committed before execution", async () => {
  const f = await fixture(),
    before = await state(f.db);
  const count = Number((await f.db.values(sql`SELECT count(*) FROM action_effect_set`))[0][0]);
  const failure = Error("Import commit refused");
  const proxy = createDatabaseAdapter(new Proxy(f.db, {}) as unknown as DatabaseHandle, {
    read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(f.db, async (tx) => {
        const result = await operation(tx as unknown as DatabaseHandle);
        if (Number((await tx.values(sql`SELECT count(*) FROM action_effect_set`))[0][0]) > count)
          throw failure;
        return result;
      }),
  });
  const file = serviceWorkspaceFile(f.db)!;
  rememberServiceWorkspaceFile(proxy, file);
  bindEnrolledServiceActions(proxy, file);
  await expect(prepareManagedDbJsonImport(dump(), { repair: "inventories" })(proxy)).rejects.toBe(
    failure,
  );
  await unchanged(f.db, before, true);
  expect(
    await rows(f.db, sql`SELECT state FROM local_asset_manifest WHERE owner_kind='pending-work'`),
  ).toEqual([["retained"]]);
});

it("refuses absent incoming images before shared replacement", async () => {
  const f = await fixture(),
    image = await incomingImage(f);
  await fs.unlink(image.path);
  const before = await state(f.db);
  await expect(importDbJsonWithResult(f.url, dump(image.content))).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
});

it("refuses changed incoming bytes after staging while retaining its original protection", async () => {
  const f = await fixture(),
    image = await incomingImage(f),
    before = await state(f.db);
  const verify = retention.verifyRetainedImageManifestInTx;
  vi.spyOn(retention, "verifyRetainedImageManifestInTx").mockImplementationOnce(async (...args) => {
    const result = await verify(...args);
    await fs.writeFile(image.path, "Changed evidence");
    return result;
  });
  await expect(importDbJsonWithResult(f.url, dump(image.content))).rejects.toThrow();
  await unchanged(f.db, before, true);
  expect(await fs.readFile(image.path, "utf8")).toBe("Changed evidence");
  expect(
    await rows(f.db, sql`SELECT state FROM local_asset_manifest WHERE owner_kind='pending-work'`),
  ).toEqual([["retained"]]);
  await fs.writeFile(image.path, bytes);
  await importDbJsonWithResult(f.url, dump(image.content));
});

it("checks opened workspace identity again after staging before executing shared writes", async () => {
  const f = await fixture(),
    before = await state(f.db),
    stage = handoff.stageSharedImportImages;
  vi.spyOn(handoff, "stageSharedImportImages").mockImplementationOnce(async (...args) => {
    const result = await stage(...args);
    await fs.rename(join(f.root, ".kozane"), join(f.root, "retained-managed"));
    await fs.mkdir(join(f.root, ".kozane"));
    return result;
  });
  await expect(prepareManagedDbJsonImport(dump())(f.db)).rejects.toThrow();
  expect(await fs.readdir(join(f.root, ".kozane"))).toEqual([]);
  await fs.rmdir(join(f.root, ".kozane"));
  await fs.rename(join(f.root, "retained-managed"), join(f.root, ".kozane"));
  await unchanged(f.db, before, true);
  expect(
    await rows(f.db, sql`SELECT state FROM local_asset_manifest WHERE owner_kind='pending-work'`),
  ).toEqual([["retained"]]);
});

it("refuses an unenrolled bound import before staging or replacing shared and local rows", async () => {
  const f = await fixture(false);
  const before = await state(f.db);
  const files = await fs.readdir(join(f.root, ".kozane"));
  await expect(prepareManagedDbJsonImport(dump())(f.db)).rejects.toThrow(
    "Managed service writes require workspace enrollment",
  );
  expect(await state(f.db)).toEqual(before);
  expect(await fs.readdir(join(f.root, ".kozane"))).toEqual(files);
});

it("refuses managed import on a raw connection without a host instead of replacing local rows", async () => {
  const f = await fixture(false);
  const raw = await openRawDb(f.url);
  connections.push(raw);
  const before = await state(f.db);
  await expect(prepareManagedDbJsonImport(dump())(raw.db)).rejects.toThrow(
    "Managed imports require an enrolled workspace action host",
  );
  expect(await state(f.db)).toEqual(before);
});

it("enrolls a previously unstamped managed destination before importing and preserves its local evidence", async () => {
  const f = await fixture(false);
  const result = await importDbJsonWithResult(f.url, dump(), { repair: "inventories" });
  expect(result.localPolicy).toBe("preserve-existing");
  expect(result.counts.taskspace_local).toBe(0);
  expect(result.ignoredLocalCounts.taskspace_local).toBe(1);
  expect(result.repair).toBeDefined();
  expect(await rows(f.db, sql`SELECT path FROM taskspace_local`)).toEqual([
    ["destination/private"],
  ]);
  expect(await rows(f.db, sql`SELECT id FROM local_file_operation`)).toEqual([["destination-op"]]);
  expect(await rows(f.db, sql`SELECT schema_ver FROM action_workspace_enrollment`)).toEqual([
    [migrations.at(-1)!.idx],
  ]);
  expect((await rootHistory(f.db)).map((row) => row[1])).toEqual(["system.compose"]);
  await expect(f.db.run(sql`UPDATE namespace SET name='Uncaptured'`)).rejects.toThrow();
});

it("imports and repairs from a fresh CLI process and reports preserved local rows", async () => {
  const f = await fixture();
  const path = join(f.root, "incoming.json");
  await fs.writeFile(path, JSON.stringify(dump()));
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      loader,
      resolve("packages/kozane/src/cli/index.ts"),
      "db",
      "import",
      path,
      "--force",
    ],
    { cwd: f.root, encoding: "utf8", timeout: 20_000, env: { ...process.env, NO_COLOR: "1" } },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("taskspace_local: preserved (1 incoming row ignored)");
  expect(result.stdout).toContain("Inventories repaired:");
  expect((await rootHistory(f.db)).at(-1)![1]).toBe("system.compose");
});

function withAttachment(path: string, path_kind: "workspace_relative" | "absolute") {
  const source = dump();
  const columns = TABLES.find(({ name }) => name === "taskspace")!.columns;
  source.tables.taskspace.push({
    ...Object.fromEntries(columns.map((column) => [column, null])),
    id: "t",
    namespace_id: "n",
    name: "Notes",
    created_at: 100,
    updated_at: 200,
  });
  source.tables.taskspace_local.push({ taskspace_id: "t", path, path_kind, last_seen_at: 300 });
  return source;
}
const attachments = (db: DB) =>
  rows(db, sql`SELECT path,path_kind,last_seen_at FROM taskspace_local WHERE taskspace_id='t'`);

it("attaches imported taskspaces to the directories in the same file, and keeps a later local choice", async () => {
  const f = await fixture();
  const source = withAttachment("taskspaces/notes", "workspace_relative");
  const first = await importDbJsonWithResult(f.url, source);
  expect(first.attachedTaskspaces).toBe(1);
  expect(first.ignoredLocalCounts.taskspace_local).toBe(1);
  expect(await attachments(f.db)).toEqual([["taskspaces/notes", "workspace_relative", 300]]);
  await f.db.run(sql`UPDATE taskspace_local SET path='moved' WHERE taskspace_id='t'`);
  const second = await importDbJsonWithResult(f.url, source);
  expect(second.attachedTaskspaces).toBe(0);
  expect(await attachments(f.db)).toEqual([["moved", "workspace_relative", 300]]);
});

it("does not attach two taskspaces to one directory", async () => {
  const f = await fixture();
  const result = await importDbJsonWithResult(
    f.url,
    withAttachment("destination/private", "workspace_relative"),
  );
  expect(result.attachedTaskspaces).toBe(0);
  expect(await attachments(f.db)).toEqual([]);
});

it("asks for permission only for absolute directories that an import would attach", async () => {
  const f = await fixture();
  const unused = dump();
  unused.tables.taskspace_local[0].path = "/somewhere";
  unused.tables.taskspace_local[0].path_kind = "absolute";
  await importDbJsonWithResult(f.url, unused);
  const used = withAttachment("/somewhere", "absolute");
  await expect(importDbJsonWithResult(f.url, used)).rejects.toThrow("--allow-absolute-paths");
  const result = await importDbJsonWithResult(f.url, used, { allowAbsolutePaths: true });
  expect(result.attachedTaskspaces).toBe(1);
});

it("imports a card whose image file no longer exists and reports it", async () => {
  const f = await fixture();
  const filename = "00000000-0000-4000-8000-00000000dead.svg";
  const result = await importDbJsonWithResult(f.url, dump(`kozane-image:/api/images/${filename}`));
  expect(result.counts.card).toBe(2);
  expect(JSON.stringify(result.missingImages)).toContain(filename);
});

it("imports more cards than one ordinary edit may hold, and stays editable afterwards", async () => {
  const f = await fixture();
  const source = dump();
  const template = { ...source.tables.card[0], inventory_id: null, inventory_slot: null };
  for (let n = 0; n < 9_000; n++) source.tables.card.push({ ...template, id: `card-${n}` });
  await importDbJsonWithResult(f.url, source);
  const reopened = await openServiceDb(f.url);
  connections.push(reopened);
  await createCardWithActions({ db: reopened.db, context, content: "After the import" });
  expect(await rows(reopened.db, sql`SELECT count(*) FROM card`)).toEqual([[9_003]]);
}, 120_000);
