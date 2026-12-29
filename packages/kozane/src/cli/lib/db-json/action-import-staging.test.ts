import { migrations } from "../../../../../core/src/generated/migrations.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash, webcrypto } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../../test-utils/db.js";
import { failedCommit } from "../../../test-utils/workspace-maintenance-fixture.js";
import { openDb } from "../../../db/client.js";
import { type Tx } from "../../../db/database.js";
import { namespaceTable } from "../../../db/schema.js";
import {
  inspectAssetManifest,
  reserveAssetManifest,
  reserveAssetManifestInTx,
} from "../../../db/api/asset-manifest.js";
import { retainImageManifestInTx } from "../../../lib/server/image-manifest-retention.js";
import * as imageEvidence from "../../../lib/server/image-upload-evidence.js";
import { publishSharedImportImagesInTx } from "../../../lib/server/shared-import-images.js";
import { stageDbJsonSharedActionImport } from "./action-import-staging.js";
import {
  runStagedDbJsonSharedActionImport,
  type SharedImportCaptureFactory,
  type SharedImportImagePublisher,
} from "./action-import-execution.js";
import {
  TABLES,
  EXPORT_KIND,
  EXPORT_VERSION,
  type DbJsonDump,
  type TableRows,
  type TableName,
  type JsonObject,
} from "./format.js";
import {
  createCapturedWorkspace,
  openCapturedWorkspace,
  captureApplicationRows,
} from "../../../test-utils/captured-workspace.js";
import { type DB as CoreDB, type Tx as CaptureTx } from "../../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../../core/src/actions/sql-codec.js";
import {
  createServiceActionRegistry,
  runActionGroup,
  createActionBindings,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext } from "../../../services/context.js";

let root: string;
let db: Awaited<ReturnType<typeof createTestDB>>;
const filename = "00000000-0000-4000-8000-000000000001.svg";
const name = `.kozane/assets/images/${filename}`;
const image = "<svg/>";
const entry = {
  name,
  byteLength: Buffer.byteLength(image),
  sha256: createHash("sha256").update(image).digest("hex"),
};
function row(name: TableName, fields: JsonObject): JsonObject {
  return {
    ...Object.fromEntries(
      TABLES.find((table) => table.name === name)!.columns.map((column) => [column, null]),
    ),
    ...fields,
  };
}
function dump(): DbJsonDump {
  const tables = Object.fromEntries(TABLES.map(({ name }) => [name, []])) as unknown as TableRows;
  tables.namespace.push(row("namespace", { id: "n", name: "Imported", is_default: 1 }));
  tables.partition.push(
    row("partition", { id: "p", namespace_id: "n", name: "Inbox", is_default: 1 }),
  );
  tables.layer.push(
    row("layer", { id: "l", namespace_id: "n", name: "Base", position: 0, is_default: 1 }),
  );
  tables.card.push(
    row("card", {
      id: "c",
      partition_id: "p",
      layer_id: "l",
      content: `kozane-image:/api/images/${filename}`,
      pos_x: 0,
      pos_y: 0,
      z_index: 0,
      created_at: 0,
      updated_at: 0,
    }),
  );
  tables.taskspace_local.push(
    row("taskspace_local", {
      taskspace_id: "local-id",
      path: "source/private",
      path_kind: "workspace_relative",
      last_seen_at: 500,
    }),
  );
  tables.local_asset_manifest.push(
    row("local_asset_manifest", {
      owner_kind: "recovery",
      owner_id: "transported-owner",
      manifest: JSON.stringify({ version: 1, entries: [] }),
      state: "pending",
      created_at: 500,
    }),
  );
  return {
    kind: EXPORT_KIND,
    version: EXPORT_VERSION,
    exportedAt: "2026-01-01T00:00:00.000Z",
    migrations: { applied: null, latest: null },
    tables,
  };
}
function stage(input: unknown = dump(), catalog: unknown = { version: 1, entries: [entry] }) {
  return stageDbJsonSharedActionImport({ db, root, id: "json-import", input, catalog });
}
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-json-import-stage-"));
  db = await createTestDB(join(root, "db.sqlite"));
  await fs.mkdir(join(root, ".kozane/assets/images"), { recursive: true });
  await fs.writeFile(join(root, name), image);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});

it("owns a shared staging plan and reports excluded local rows without retaining their payloads", async () => {
  const source = dump();
  const catalog = { version: 1, entries: [{ ...entry }] };
  const pending = stage(source, catalog);
  source.tables.card[0].content = "Changed";
  source.tables.taskspace_local[0].path = "changed/private";
  catalog.entries[0].sha256 = "0".repeat(64);
  const staged = await pending;
  expect(staged.localPolicy).toBe("preserve-existing");
  expect(Object.keys(staged.sharedCounts)).toHaveLength(12);
  expect(Object.keys(staged.ignoredLocalCounts)).toHaveLength(14);
  expect(staged.sharedCounts.card).toBe(1);
  expect(staged.ignoredLocalCounts.taskspace_local).toBe(1);
  expect(staged.ignoredLocalCounts.local_asset_manifest).toBe(1);
  expect(staged).not.toHaveProperty("localTables");
  expect(JSON.stringify(staged)).not.toMatch(/source\/private|changed\/private|transported-owner/);
  expect(staged.input.body.tables.card[0].content).toContain(filename);
  expect(staged.manifest.entries).toEqual([entry]);
  expect((await inspectAssetManifest(db, staged.owner)).record.state).toBe("retained");
  for (const value of [staged, staged.sharedCounts, staged.ignoredLocalCounts])
    expect(Object.isFrozen(value)).toBe(true);
  expect(await db.select().from(namespaceTable)).toEqual([]);
});

it("keeps the same shared reservation when only transported local data changes", async () => {
  const source = dump();
  const first = await stage(source);
  source.tables.taskspace_local[0].path = "another/private/path";
  source.tables.local_asset_manifest[0].owner_id = "different-transported-owner";
  const next = await stage(source);
  expect(next.owner).toEqual(first.owner);
  expect(next.changed).toBe(false);
});

it.each([7, 8, 9])(
  "stages legacy version %s shared rows while excluding inline taskspace paths",
  async (version) => {
    const source = { ...dump(), version };
    source.tables.taskspace.push(
      row("taskspace", {
        id: "t",
        namespace_id: "n",
        name: "Taskspace",
        created_at: 100,
        updated_at: 100,
        path: "legacy/private",
        path_kind: "workspace_relative",
        last_seen_at: 100,
      }),
    );
    for (const table of TABLES)
      if ("since" in table && table.since > version)
        Reflect.deleteProperty(source.tables, table.name);
    if (version < 9) {
      delete source.tables.card[0].inventory_id;
      delete source.tables.card[0].inventory_slot;
    }
    const original = structuredClone(source);
    const staged = await stage(source);
    expect(staged.ignoredLocalCounts.taskspace_local).toBe(1);
    expect(staged.sharedCounts.taskspace).toBe(1);
    expect(JSON.stringify(staged)).not.toContain("legacy/private");
    expect(staged.input.body.tables.taskspace[0]).not.toHaveProperty("last_seen_at");
    expect(source).toEqual(original);
  },
);

it.each(["format", "reference", "path", "catalog"] as const)(
  "refuses invalid %s before reserving protection",
  async (failure) => {
    const source = dump();
    if (failure === "format") Object.assign(source, { version: 26.5 });
    if (failure === "reference") source.tables.card[0].partition_id = "absent";
    if (failure === "path") source.tables.taskspace_local[0].path = "../outside";
    await expect(
      stage(source, { version: 1, entries: failure === "catalog" ? [] : [entry] }),
    ).rejects.toThrow();
    expect(await db.values(sql`SELECT 1 FROM local_asset_manifest`)).toEqual([]);
  },
);

it("preserves a failed staging reservation across reopen and retries the exact shared input", async () => {
  await fs.rm(join(root, name));
  await expect(stage()).rejects.toThrow("Required image");
  const [owner] = await db.values(sql`SELECT owner_id,state FROM local_asset_manifest`);
  expect(owner[1]).toBe("pending");
  await fs.writeFile(join(root, name), image);
  const reopened = await openDb(`file:${join(root, "db.sqlite")}`);
  try {
    const staged = await stageDbJsonSharedActionImport({
      db: reopened.db,
      root,
      id: "json-import",
      input: dump(),
      catalog: { version: 1, entries: [entry] },
    });
    expect(staged.owner.id).toBe(owner[0]);
    expect(staged.changed).toBe(true);
  } finally {
    reopened.close();
  }
});

// Historical local records are intentionally opaque. Their SQL constraints hold,
// while current import preparation must never decode or replace their payloads.
async function seedLocalState(includeStaging = false) {
  const identity = {
    workspaceId: "w",
    deviceId: "d",
    epochId: "e",
    checkpointId: "c",
    schemaId: "historical",
  };
  let nested: Record<string, unknown> = { version: 1, identity };
  for (let i = 0; i < 5; i++) nested = { version: 1, identity, checkpoint: nested };
  const descriptor = JSON.stringify({
    ...nested,
    binding: { checkpoint: nested, localCheckpoint: { version: 1, identity } },
    assetCheckpoint: {
      version: 1,
      binding: { checkpoint: { version: 1, identity }, localCheckpoint: { version: 1, identity } },
    },
  });
  for (const table of TABLES.filter(({ name }) => name.startsWith("local_recovery_"))) {
    const fields: Record<string, unknown> = {
      workspace_id: "w",
      device_id: "d",
      epoch_id: "e",
      checkpoint_id: "c",
      descriptor,
      local_descriptor: JSON.stringify({ version: 1, identity }),
    };
    await db.run(
      sql`INSERT INTO ${sql.identifier(table.name)} (${sql.join(table.columns.map(sql.identifier), sql`,`)}) VALUES (${sql.join(
        table.columns.map((column) =>
          column === "created_at" ? sql.raw("9007199254740993") : sql`${fields[column]}`,
        ),
        sql`,`,
      )})`,
    );
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('local-id',X'00ff','workspace_relative',9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO local_file_operation VALUES('operation','taskspace.file',1,'local-id','old','local/path','workspace_relative','pending',X'00ff',9007199254740993,NULL,'Keep error',NULL,NULL)`,
  );
  await db.run(
    sql`INSERT INTO local_image_upload VALUES('00000000-0000-4000-8000-000000000003.svg',3,${"a".repeat(64)},'pending',9007199254740993,NULL,NULL,'Keep upload error',NULL,NULL)`,
  );
  await db.run(
    sql`INSERT INTO local_asset_manifest VALUES('recovery','legacy-owner','{"version":1,"entries":[]}','pending',9007199254740993,NULL,NULL,NULL)`,
  );
  const authority = JSON.stringify({
    version: 1,
    runAssetCheckpoint: { version: 1, binding: { localCheckpoint: { identity } } },
    byteLength: 1,
    sha256: "a".repeat(64),
  });
  if (!includeStaging) return;
  await db.run(
    sql`INSERT INTO local_recovery_installation VALUES(1,${authority},9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO shared_recovery_installation VALUES(1,${authority},9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO shared_only_recovery_installation VALUES(1,${authority},${JSON.stringify(identity)},9223372036854775807)`,
  );
}
async function localState(stableOnly = false) {
  const result: Record<string, unknown> = {};
  for (const name of [...localTableNames, ...recoveryDestinationTableNames]) {
    if (stableOnly && ["action_workspace_selection", "action_workspace_run_context"].includes(name))
      continue;
    const columns = (await db.values(sql`SELECT name FROM pragma_table_info(${name})`)).map((row) =>
      String(row[0]),
    );
    const where = name === "local_asset_manifest" ? sql` WHERE owner_id='legacy-owner'` : sql``;
    result[name] = (
      await db.values(
        sql`SELECT ${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(name)}${where}`,
      )
    ).map((row) => row[0]);
  }
  return result;
}

it("refuses application import into incomplete recovery authority while retaining all staging evidence", async () => {
  const f = await executionFixture();
  await seedLocalState(true);
  const before = await localState(),
    shared = await captureApplicationRows(db as unknown as CoreDB);
  await expect(f.run()).rejects.toThrow("Workspace");
  expect(await localState()).toEqual(before);
  expect(await captureApplicationRows(db as unknown as CoreDB)).toEqual(shared);
});

it.each([false, true])(
  "executes the staged shared action while preserving all local tables and destination authority (rollback=%s)",
  async (rollback) => {
    await seedLocalState();
    const before = await localState();
    // Live execution and activation authority must start empty for an application import.
    const emptyAuthority = new Set([
      "action_workspace_enrollment",
      "action_workspace_baseline",
      "action_workspace_transition",
      "action_workspace_boundary",
      "action_workspace_selection",
      "action_workspace_run_context",
      "local_recovery_installation",
      "shared_recovery_installation",
      "shared_only_recovery_installation",
      "recovery_materialization_installation",
      "recovery_write_block",
      "action_capture_scope",
      "kozane_action_capture_context",
      "kozane_action_capture_effect",
      "recovery_epoch_activation",
      "recovery_materialization",
    ]);
    for (const [name, rows] of Object.entries(before)) {
      expect(Array.isArray(rows), name).toBe(true);
      expect(rows, name).toHaveLength(emptyAuthority.has(name) ? 0 : 1);
    }
    await db.insert(namespaceTable).values({ id: "old", name: "Existing", isDefault: true });
    const staged = await stage();
    expect(await localState()).toEqual(before);
    const capture = await createCapturedWorkspace(
      db as unknown as CoreDB,
      staged.manifest,
      async (tx, publication) => {
        if (publication.kind === "effect-set") {
          await publishSharedImportImagesInTx(tx as unknown as Tx, staged, publication);
          if (rollback) throw Error("Refused after image handoff");
        }
      },
    );
    const enrolled = await localState(true);
    const recover = async () => {};
    const registry = createServiceActionRegistry({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    const hooks = capture.hooks("json-import-effect");
    const operation = runActionGroup({
      db,
      registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: { id: staged.id, kind: staged.kind, contractVersion: 1, input: staged.input },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected ID");
        },
        now: () => 123,
      }),
      createContext: (actions, db) => ({ db, actions, value: createServiceContext() }),
      // Bridge only the test fixture's source type to the public package transaction.
      enter: (tx, execution) => hooks.enter(tx as unknown as CaptureTx, execution),
      leave: (tx, id, parentId) => hooks.leave(tx as unknown as CaptureTx, id, parentId),
      complete: (tx, group) => hooks.complete(tx as unknown as CaptureTx, group),
    });
    if (rollback) await expect(operation).rejects.toThrow("Refused after image handoff");
    else await operation;
    expect(await localState(true)).toEqual(enrolled);
    expect((await db.select().from(namespaceTable))[0].id).toBe(rollback ? "old" : "n");
    expect((await inspectAssetManifest(db, staged.owner)).record.state).toBe(
      rollback ? "retained" : "released",
    );
    expect(await capture.runs()).toHaveLength(rollback ? 0 : 1);
    await capture.verify();
  },
);

async function executionFixture(withBeforeImage = false, discover = false, source = dump()) {
  const workspace = join(root, "execution-workspace");
  await fs.mkdir(workspace);
  await fs.rename(join(root, ".kozane"), join(workspace, ".kozane"));
  const previous = { name: name.replace("001.svg", "002.svg"), bytes: "<svg>Before</svg>" };
  await db.insert(namespaceTable).values({
    id: "old",
    name: withBeforeImage
      ? `kozane-image:/api/images/${previous.name.split("/").pop()}`
      : "Existing",
    isDefault: true,
  });
  if (withBeforeImage) await fs.writeFile(join(workspace, previous.name), previous.bytes);
  const staged = await stageDbJsonSharedActionImport({
    db,
    root: workspace,
    id: "json-import",
    input: source,
    catalog: discover ? undefined : { version: 1, entries: [entry] },
  });
  const catalog = {
    version: 1 as const,
    entries: [
      ...staged.manifest.entries,
      ...(withBeforeImage
        ? [
            {
              name: previous.name,
              byteLength: Buffer.byteLength(previous.bytes),
              sha256: createHash("sha256").update(previous.bytes).digest("hex"),
            },
          ]
        : []),
    ],
  };
  const core = db as unknown as CoreDB;
  const history = await createCapturedWorkspace(
    core,
    catalog,
    async (tx, publication) => {
      const owner = { kind: "baseline" as const, id: "runner-baseline" };
      await reserveAssetManifestInTx(tx as unknown as Tx, owner, publication.manifest);
      await retainImageManifestInTx(tx as unknown as Tx, workspace, owner);
    },
    { readAsset: (name) => fs.readFile(join(workspace, name)) },
  );
  const recover = async () => {
    throw Error("File recovery is unavailable in this test");
  };
  const recoveryHandlers = {
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  };
  const now = vi.fn(() => 123);
  const bindings = () =>
    createActionBindings({
      mode: "record",
      allocateId: () => {
        throw Error("Unexpected ID allocation");
      },
      now,
    });
  let callback: SharedImportImagePublisher;
  let transaction: Tx;
  const capture: SharedImportCaptureFactory = async (publish) => {
    callback = publish;
    const opened = await openCapturedWorkspace(core, catalog, async (tx, publication) => {
      if (publication.kind !== "effect-set") throw Error("Unexpected baseline publication");
      transaction = tx as unknown as Tx;
      await publish(transaction, publication);
    });
    const hooks = opened.hooks("executed-import");
    const adapter: Required<CompositionPersistence> = {
      enter: (tx, entry) => hooks.enter(tx as unknown as CaptureTx, entry),
      leave: (tx, id, parentId) => hooks.leave(tx as unknown as CaptureTx, id, parentId),
      complete: (tx, group) => hooks.complete(tx as unknown as CaptureTx, group),
    };
    return adapter;
  };
  const run = (overrides: Partial<Parameters<typeof runStagedDbJsonSharedActionImport>[0]> = {}) =>
    runStagedDbJsonSharedActionImport({
      db,
      staged,
      schemaVersion: migrations.at(-1)!.idx,
      effectSetId: "executed-import",
      recoveryHandlers,
      bindings: bindings(),
      capture,
      ...overrides,
    });
  const ownerColumns = TABLES.find(({ name }) => name === "local_asset_manifest")!.columns;
  const state = async () => ({
    rows: await captureApplicationRows(core),
    local: await localState(),
    owners: (
      await db.values(
        sql`SELECT ${sql.raw(captureRowSql(ownerColumns))} FROM local_asset_manifest ORDER BY owner_kind,owner_id`,
      )
    ).map((row) => row[0]),
    runs: await history.runs(),
    selection: await history.selection(),
    marker: await history.marker(),
  });
  return {
    catalog,
    previous,
    staged,
    history,
    capture,
    run,
    now,
    bindings,
    state,
    callback: () => callback,
    transaction: () => transaction,
  };
}

it("runs a staged JSON import through capture and transfers only its image ownership", async () => {
  await seedLocalState();
  const f = await executionFixture();
  const local = await localState(true);
  const result = await f.run();
  expect(result.invocation).toMatchObject({
    id: f.staged.id,
    kind: "system.import",
    contractVersion: 1,
    input: f.staged.input,
  });
  expect(result.executions).toHaveLength(1);
  expect(f.now).toHaveBeenCalledOnce();
  expect(await localState(true)).toEqual(local);
  expect((await inspectAssetManifest(db, f.staged.owner)).record.state).toBe("released");
  expect(
    (await inspectAssetManifest(db, { kind: "effect-set", id: "executed-import" })).record.state,
  ).toBe("retained");
  expect(await f.history.runs()).toHaveLength(1);
  const before = await f.state();
  await expect(
    f.callback()(f.transaction(), { kind: "effect-set", id: "late", manifest: f.staged.manifest }),
  ).rejects.toThrow("owning completion transaction");
  expect(await f.state()).toEqual(before);
  await f.history.verify();
});

function overlappingDump() {
  const source = dump();
  source.tables.inventory.push(
    row("inventory", {
      id: "i",
      namespace_id: "n",
      name: "Stored",
      pos_x: 0,
      pos_y: 0,
    }),
  );
  Object.assign(source.tables.card[0], { inventory_id: "i", inventory_slot: 0 });
  source.tables.card.push({ ...source.tables.card[0], id: "c2", inventory_slot: 6 });
  source.tables.card[0].content = `${"Wide ".repeat(200)}\n${source.tables.card[0].content}`;
  return source;
}
function compositionBindings(now: () => number) {
  let next = 0;
  return createActionBindings({ mode: "record", allocateId: () => `import-child-${++next}`, now });
}

it.each([false, true])(
  "repairs imported overlaps only when requested (repair=%s)",
  async (repair) => {
    await seedLocalState();
    const f = await executionFixture(true, true, overlappingDump());
    const local = await localState(true);
    const result = await f.run({
      repair: repair ? "inventories" : undefined,
      bindings: compositionBindings(f.now),
    });
    expect(result.executions.map(({ kind }) => kind)).toEqual(
      repair ? ["system.compose", "system.import", "system.repair"] : ["system.import"],
    );
    if (repair) {
      expect(result.invocation).toMatchObject({ id: f.staged.id, kind: "system.compose" });
      expect(result.invocation.input).toMatchObject({
        body: {
          children: [
            { path: ["import"], kind: "system.import", input: f.staged.input },
            {
              path: ["repair"],
              kind: "system.repair",
              input: { args: {}, body: { target: "inventories" } },
            },
          ],
        },
      });
      expect(result.result).toMatchObject({
        moved: [expect.objectContaining({ inventoryId: "i" })],
      });
      expect(result.executions.slice(1).map(({ parentId }) => parentId)).toEqual([
        f.staged.id,
        f.staged.id,
      ]);
    }
    const slots = await db.values(sql`SELECT inventory_slot FROM card ORDER BY id`);
    expect(slots[0][0]).toBe(0);
    if (repair) expect(slots[1][0]).toBeGreaterThan(6);
    else expect(slots[1][0]).toBe(6);
    expect(f.now).toHaveBeenCalledTimes(2);
    expect(await localState(true)).toEqual(local);
    expect((await inspectAssetManifest(db, f.staged.owner)).record.state).toBe("released");
    expect(
      (await inspectAssetManifest(db, { kind: "effect-set", id: "executed-import" })).manifest
        .entries,
    ).toEqual(f.catalog.entries);
    await f.history.verify();
  },
);

it.each(["repair entry", "repair SQL", "publication", "commit"] as const)(
  "rolls back the complete import and repair group after %s and permits a fresh retry",
  async (failure) => {
    const f = await executionFixture(true, true, overlappingDump());
    const before = await f.state();
    const capture: SharedImportCaptureFactory = async (publish) => {
      const hooks = await f.capture(async (tx, publication) => {
        await publish(tx, publication);
        if (failure === "publication") throw Error("Repair publication refused");
      });
      return {
        ...hooks,
        enter: async (tx, entry) => {
          await hooks.enter(tx, entry);
          if (failure === "repair SQL" && entry.kind === "system.repair")
            await tx.run(
              sql`CREATE TRIGGER refuse_import_repair BEFORE UPDATE OF inventory_slot ON card BEGIN SELECT RAISE(ABORT, 'Repair refused'); END`,
            );
          if (failure === "repair entry" && entry.kind === "system.repair")
            throw Error("Repair entry refused");
        },
      };
    };
    const operation = f.run({
      repair: "inventories",
      bindings: compositionBindings(f.now),
      capture,
      ...(failure === "commit"
        ? { db: failedCommit(db as unknown as CoreDB) as unknown as typeof db }
        : {}),
    });
    if (failure === "repair SQL")
      await expect(operation).rejects.toHaveProperty(
        "cause.message",
        expect.stringContaining("Repair refused"),
      );
    else
      await expect(operation).rejects.toThrow(failure === "commit" ? "Commit refused" : undefined);
    expect(await f.state()).toEqual(before);
    expect((await inspectAssetManifest(db, f.staged.owner)).record.state).toBe("retained");
    await f.run({ repair: "inventories", bindings: compositionBindings(f.now) });
    expect(await f.history.runs()).toHaveLength(1);
    await f.history.verify();
  },
);

it("keeps the root protection receipt across import and repair children", async () => {
  const f = await executionFixture();
  const before = await f.state();
  const capture: SharedImportCaptureFactory = async (publish) => {
    const hooks = await f.capture(publish);
    return {
      ...hooks,
      enter: async (tx, entry) => {
        await hooks.enter(tx, entry);
        if (entry.kind === "system.import")
          await tx.run(
            sql`UPDATE local_asset_manifest SET created_at=created_at+1 WHERE owner_id='runner-baseline'`,
          );
      },
    };
  };
  await expect(
    f.run({ repair: "inventories", bindings: compositionBindings(f.now), capture }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.run({ repair: "inventories", bindings: compositionBindings(f.now) });
  await f.history.verify();
});

it("owns the repair choice before capture preparation yields and rejects unknown targets", async () => {
  const f = await executionFixture();
  const before = await f.state();
  await expect(f.run({ repair: "unknown" as "inventories" })).rejects.toThrow(
    "Unsupported shared import repair target",
  );
  expect(await f.state()).toEqual(before);
  let repair: "inventories" | undefined = "inventories";
  const readRepair = vi.fn(() => repair);
  const options = {
    get repair() {
      return readRepair();
    },
    bindings: compositionBindings(f.now),
    capture: async (publish: SharedImportImagePublisher) => {
      repair = undefined;
      return f.capture(publish);
    },
  };
  const result = await f.run(options);
  expect(readRepair).toHaveBeenCalledOnce();
  expect(result.executions.map(({ kind }) => kind)).toEqual([
    "system.compose",
    "system.import",
    "system.repair",
  ]);
  await f.history.verify();
});

it("discovers JSON import images without a supplied catalog and executes with replaced-image retention", async () => {
  const f = await executionFixture(true, true);
  expect(f.staged.manifest.entries).toEqual([entry]);
  await f.run();
  expect(
    (await inspectAssetManifest(db, { kind: "effect-set", id: "executed-import" })).manifest
      .entries,
  ).toEqual(f.catalog.entries);
  expect((await inspectAssetManifest(db, f.staged.owner)).record.state).toBe("released");
  await f.history.verify();
});

it("stages text-only imports without a catalog or managed image directories", async () => {
  await fs.rm(join(root, ".kozane"), { recursive: true });
  const source = dump();
  source.tables.card[0].content = "Text only";
  const staged = await stageDbJsonSharedActionImport({ db, root, id: "text-auto", input: source });
  expect(staged.manifest.entries).toEqual([]);
  expect((await inspectAssetManifest(db, staged.owner)).record.state).toBe("retained");
  await expect(fs.lstat(join(root, ".kozane"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("refuses changed staged bytes before clocks or capture entry and retries with a fresh provider", async () => {
  const f = await executionFixture();
  const before = await f.state();
  await fs.writeFile(join(f.staged.root, name), "Changed bytes");
  await expect(f.run()).rejects.toThrow("Required image");
  expect(f.now).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
  await fs.writeFile(join(f.staged.root, name), image);
  await f.run();
  expect(f.now).toHaveBeenCalledOnce();
});

it("publishes text-only imports with an empty manifest without releasing other pending work", async () => {
  const f = await executionFixture();
  const source = dump();
  source.tables.card[0].content = "Text only";
  const staged = await stageDbJsonSharedActionImport({
    db,
    root: f.staged.root,
    id: "text-only-import",
    input: source,
    catalog: { version: 1, entries: [] },
  });
  const group = await f.run({ staged });
  expect(group.invocation.input).toEqual(staged.input);
  expect((await inspectAssetManifest(db, staged.owner)).record.state).toBe("released");
  expect((await inspectAssetManifest(db, f.staged.owner)).record.state).toBe("retained");
  expect(
    (await inspectAssetManifest(db, { kind: "effect-set", id: "executed-import" })).manifest
      .entries,
  ).toEqual([]);
  await f.history.verify();
});

it.each([false, true])(
  "retains replaced image requirements and refuses their changed bytes (corrupt=%s)",
  async (corrupt) => {
    const f = await executionFixture(true);
    if (corrupt) {
      const before = await f.state();
      await fs.writeFile(join(f.staged.root, f.previous.name), "Changed previous image");
      await expect(f.run()).rejects.toThrow("Required image");
      expect(await f.state()).toEqual(before);
      await fs.writeFile(join(f.staged.root, f.previous.name), f.previous.bytes);
    }
    await f.run();
    const retained = await inspectAssetManifest(db, { kind: "effect-set", id: "executed-import" });
    expect(retained.manifest.entries).toEqual(f.catalog.entries);
    expect(retained.record.state).toBe("retained");
    expect((await inspectAssetManifest(db, f.staged.owner)).record.state).toBe("released");
    await f.history.verify();
  },
);

it.each([
  "missing publication",
  "duplicate publication",
  "wrong transaction",
  "wrong effect set",
  "later failure",
  "commit",
] as const)("rolls back the import and its history after %s", async (failure) => {
  const f = await executionFixture();
  const before = await f.state();
  const capture: SharedImportCaptureFactory = (publish) =>
    f.capture(async (tx, publication) => {
      if (failure === "missing publication") return;
      if (failure === "wrong transaction") {
        await publish(new Proxy(tx, {}), publication).catch(() => {});
        return;
      }
      if (failure === "wrong effect set") {
        await publish(tx, { ...publication, id: "other-effect" }).catch(() => {});
        return;
      }
      await publish(tx, publication);
      if (failure === "duplicate publication") await publish(tx, publication).catch(() => {});
      if (failure === "later failure") throw Error("Capture refused after publication");
    });
  await expect(
    f.run({
      capture,
      ...(failure === "commit"
        ? { db: failedCommit(db as unknown as CoreDB) as unknown as typeof db }
        : {}),
    }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect((await inspectAssetManifest(db, f.staged.owner)).record.state).toBe("retained");
  await f.run();
  expect(await f.history.runs()).toHaveLength(1);
});

it.each([
  "missing hook",
  "early publication",
  "unsupported schema",
  "replay provider",
  "changed policy",
] as const)("refuses %s before handler entry", async (failure) => {
  const f = await executionFixture();
  const before = await f.state();
  type ExecutionOptions = Parameters<typeof runStagedDbJsonSharedActionImport>[0];
  const overrides: { -readonly [K in keyof ExecutionOptions]?: ExecutionOptions[K] } = {};
  if (failure === "missing hook")
    overrides.capture = async (publish) => {
      const hooks = await f.capture(publish);
      Reflect.deleteProperty(hooks, "complete");
      return hooks;
    };
  if (failure === "early publication")
    overrides.capture = async (publish) => {
      await publish(db as unknown as Tx, {
        kind: "effect-set",
        id: "early",
        manifest: f.staged.manifest,
      }).catch(() => {});
      return f.capture(publish);
    };
  if (failure === "unsupported schema") overrides.schemaVersion = 18;
  if (failure === "replay provider")
    overrides.bindings = createActionBindings({ mode: "replay", bindings: {} });
  if (failure === "changed policy") {
    const staged = { ...f.staged };
    Reflect.set(staged, "localPolicy", "replace");
    overrides.staged = staged;
  }
  await expect(f.run(overrides)).rejects.toThrow();
  expect(f.now).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});

it.each(["enter", "after publication"] as const)(
  "preserves every owner's exact protection when capture changes metadata during %s",
  async (phase) => {
    const f = await executionFixture();
    await reserveAssetManifest(
      db,
      { kind: "recovery", id: "other-owner" },
      { version: 1, entries: [] },
    );
    await db.run(
      sql`UPDATE local_asset_manifest SET created_at=9007199254740993 WHERE owner_id='other-owner'`,
    );
    const before = await f.state();
    const alter = (tx: Tx) =>
      tx.run(
        sql`UPDATE local_asset_manifest SET created_at=created_at+1 WHERE owner_id='other-owner'`,
      );
    const capture: SharedImportCaptureFactory = async (publish) => {
      const hooks = await f.capture(async (tx, publication) => {
        await publish(tx, publication);
        if (phase === "after publication") await alter(tx);
      });
      return {
        ...hooks,
        enter: async (tx, entry) => {
          await hooks.enter(tx, entry);
          if (phase === "enter") await alter(tx);
        },
      };
    };
    await expect(f.run({ capture })).rejects.toThrow("Image protection changed");
    expect(await f.state()).toEqual(before);
  },
);

it.each([false, true])(
  "settles an unawaited publication before rolling back capture (throws=%s)",
  async (throws) => {
    const f = await executionFixture();
    const before = await f.state();
    const inspect = imageEvidence.inspectRetainedImage;
    let resolveBlocked!: () => void, release!: () => void, resolveComplete!: () => void;
    const blocked = new Promise<void>((resolve) => {
      resolveBlocked = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const complete = new Promise<void>((resolve) => {
      resolveComplete = resolve;
    });
    let reads = 0;
    vi.spyOn(imageEvidence, "inspectRetainedImage").mockImplementation(async (...args) => {
      if (++reads === 2) {
        resolveBlocked();
        await hold;
      }
      return inspect(...args);
    });
    const cause = new Error("Capture threw while publication was pending");
    const capture: SharedImportCaptureFactory = async (publish) => {
      const hooks = await f.capture(async (tx, publication) => {
        void publish(tx, publication);
        resolveComplete();
        if (throws) throw cause;
      });
      return {
        ...hooks,
        complete: async (tx, group) => {
          await hooks.complete(tx, group);
        },
      };
    };
    let settled = false;
    const operation = f.run({ capture }).finally(() => {
      settled = true;
    });
    void operation.catch(() => {});
    try {
      await blocked;
      await complete;
      expect(settled).toBe(false);
    } finally {
      release();
    }
    if (throws) await expect(operation).rejects.toBe(cause);
    else await expect(operation).rejects.toThrow("Asset manifest owner not found");
    expect(await f.state()).toEqual(before);
    await f.run();
    expect(await f.history.runs()).toHaveLength(1);
  },
);

it("owns staged input and hook references before capture preparation yields", async () => {
  const f = await executionFixture();
  const staged = structuredClone(f.staged);
  const capture: SharedImportCaptureFactory = async (publish) => {
    Object.assign(staged.input.body.tables.card[0], {
      content: "Changed during capture preparation",
    });
    Object.assign(staged.manifest.entries[0], { sha256: "0".repeat(64) });
    const hooks = await f.capture(publish);
    setTimeout(() => {
      Reflect.set(hooks, "complete", async () => {});
    }, 0);
    return hooks;
  };
  const group = await f.run({ staged, capture });
  expect(group.invocation.input).toEqual(f.staged.input);
  expect(await f.history.runs()).toHaveLength(1);
});

it.each(["preparation", "completion"] as const)(
  "refuses workspace replacement during capture %s and preserves the earlier reservation",
  async (phase) => {
    const f = await executionFixture();
    const before = await f.state();
    const replaceRoot = async () => {
      await fs.rename(f.staged.root, join(root, "previous-workspace"));
      await fs.mkdir(join(f.staged.root, ".kozane/assets/images"), { recursive: true });
      await fs.writeFile(join(f.staged.root, name), image);
    };
    const capture: SharedImportCaptureFactory = async (publish) => {
      const hooks = await f.capture(async (tx, publication) => {
        await publish(tx, publication);
        if (phase === "completion") await replaceRoot();
      });
      if (phase === "preparation") await replaceRoot();
      return hooks;
    };
    await expect(f.run({ capture })).rejects.toThrow("workspace root changed");
    expect(await f.state()).toEqual(before);
    await f.run();
    expect(await f.history.runs()).toHaveLength(1);
  },
);
