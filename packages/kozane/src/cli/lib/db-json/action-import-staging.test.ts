import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash, webcrypto } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../../test-utils/db.js";
import { openDb } from "../../../db/client.js";
import type { Tx } from "../../../db/database.js";
import { namespaceTable } from "../../../db/schema.js";
import { inspectAssetManifest } from "../../../db/api/asset-manifest.js";
import { publishSharedImportImagesInTx } from "../../../lib/server/shared-import-images.js";
import { stageDbJsonSharedActionImport } from "./action-import-staging.js";
import {
  TABLES,
  EXPORT_KIND,
  EXPORT_VERSION,
  type DbJsonDump,
  type TableRows,
  type TableName,
  type JsonObject,
} from "./format.js";
import { installCapturePrototype } from "../../../test-utils/action-capture.js";
import type { DB as CoreDB, Tx as CaptureTx } from "../../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../../core/src/actions/sql-codec.js";
import {
  createServiceActionRegistryV3,
  runActionGroup,
  createActionBindings,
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

it.each([7, 9])(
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
async function seedLocalState() {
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
async function localState() {
  const result: Record<string, unknown> = {};
  for (const name of [...localTableNames, ...recoveryDestinationTableNames]) {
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

it.each([false, true])(
  "executes the staged shared action while preserving all local tables and destination authority (rollback=%s)",
  async (rollback) => {
    await seedLocalState();
    const before = await localState();
    expect(Object.values(before).every((rows) => Array.isArray(rows) && rows.length === 1)).toBe(
      true,
    );
    await db.insert(namespaceTable).values({ id: "old", name: "Existing", isDefault: true });
    const staged = await stage();
    expect(await localState()).toEqual(before);
    const capture = await installCapturePrototype(
      db as unknown as CoreDB,
      staged.manifest,
      async (tx, publication) => {
        if (publication.kind === "effect-set") {
          await publishSharedImportImagesInTx(tx as unknown as Tx, staged, publication);
          if (rollback) throw Error("Refused after image handoff");
        }
      },
    );
    const recover = async () => {};
    const registry = createServiceActionRegistryV3({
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
      schemaVersion: 39,
      invocation: { id: staged.id, kind: staged.kind, contractVersion: 3, input: staged.input },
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
    expect(await localState()).toEqual(before);
    expect((await db.select().from(namespaceTable))[0].id).toBe(rollback ? "old" : "n");
    expect((await inspectAssetManifest(db, staged.owner)).record.state).toBe(
      rollback ? "retained" : "released",
    );
    expect(await capture.runs()).toHaveLength(rollback ? 0 : 1);
    await capture.verify();
  },
);
