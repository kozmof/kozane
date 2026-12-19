/** Node host preparation and local replacement, also exercised with the Node WASM adapter. */
import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createTestDB } from "../../../test-utils/db.js";
import {
  captureApplicationRows,
  installCapturePrototype,
} from "../../../test-utils/action-capture.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../../core/src/actions/sql-codec.js";
import { prepareCliReferenceAction } from "../reference-action.js";
import { createServiceContext } from "../../../db/database.js";
import { prepareDbJsonImportAction } from "./import-action.js";
import { prepareDbJsonActionImport } from "./action-import.js";
import {
  TABLES,
  EXPORT_KIND,
  EXPORT_VERSION,
  type DbJsonDump,
  type JsonObject,
  type TableName,
  type TableRows,
} from "./format.js";

afterEach(() => vi.restoreAllMocks());
type MutablePersistence = {
  -readonly [K in keyof Required<CompositionPersistence>]: Required<CompositionPersistence>[K];
};
function dump(): DbJsonDump {
  const tables = Object.fromEntries(TABLES.map(({ name }) => [name, []])) as unknown as TableRows;
  const row = (name: TableName, fields: JsonObject) => {
    const table = TABLES.find((table) => table.name === name)!;
    tables[name].push({
      ...Object.fromEntries(table.columns.map((column) => [column, null])),
      ...fields,
    });
  };
  row("namespace", { id: "n", name: "Imported", is_default: 1 });
  row("partition", { id: "p", namespace_id: "n", name: "General", is_default: 1 });
  row("layer", { id: "l", namespace_id: "n", name: "Base", position: 0, is_default: 1 });
  row("taskspace", {
    id: "t",
    namespace_id: "n",
    name: " Exact ",
    created_at: 0,
    updated_at: 0,
  });
  row("card", {
    id: "c",
    partition_id: "p",
    layer_id: "l",
    taskspace_id: "t",
    content: "Imported text",
    pos_x: 0,
    pos_y: 0,
    z_index: 0,
    created_at: 0,
    updated_at: 0,
  });
  row("taskspace_local", {
    taskspace_id: "t",
    path: "incoming/attached",
    path_kind: "workspace_relative",
    last_seen_at: Number.MAX_SAFE_INTEGER,
  });
  row("local_file_operation", {
    id: "incoming-op",
    kind: "taskspace.claim",
    version: 1,
    taskspace_id: "t",
    namespace_id: "n",
    path: "incoming/attached",
    path_kind: "workspace_relative",
    state: "pending",
    intent: "opaque intent",
    created_at: Number.MAX_SAFE_INTEGER,
  });
  row("local_asset_manifest", {
    owner_kind: "recovery",
    owner_id: "incoming-owner",
    manifest: '{"version":1,"entries":[]}',
    state: "pending",
    created_at: Number.MAX_SAFE_INTEGER,
  });
  return {
    kind: EXPORT_KIND,
    version: EXPORT_VERSION,
    exportedAt: "2026-12-05T00:00:00.000Z",
    migrations: { applied: null, latest: null },
    tables,
  };
}
async function fixture() {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES('old','Original',1)`);
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('old-p','old','General',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('old-l','old','Base',1)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('old-c','old-p','old-l','Retained until commit',9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','original/local','workspace_relative',9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO local_file_operation(id,kind,version,taskspace_id,namespace_id,path,path_kind,state,intent,created_at) VALUES('old-op','taskspace.claim',1,'orphan','old','original/local','workspace_relative','pending','original intent',9007199254740993)`,
  );
  const history = await installCapturePrototype(source);
  const now = vi.fn(() => 123),
    allocate = vi.fn(() => {
      throw Error("Import must not allocate IDs");
    });
  const persistence = (id = "import"): MutablePersistence => {
    const hooks = history.hooks(id);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = () => ({
    id: "import-root",
    bindings: createActionBindings({ mode: "record", now, allocateId: allocate }),
    persistence: persistence(),
  });
  const local = async () => {
    const output: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      const columns = (await db.values(sql.raw(`PRAGMA main.table_info("${table}")`))).map((row) =>
        String(row[1]),
      );
      output[table] = (
        await db.values(
          sql`SELECT ${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(table)}`,
        )
      )
        .map((row) => row[0])
        .sort();
    }
    return output;
  };
  const state = async () => ({
    rows: await captureApplicationRows(source),
    local: await local(),
    runs: await history.runs(),
    marker: await history.marker(),
  });
  return { db, source, history, now, allocate, recording, persistence, local, state };
}

it("commits shared import and local replacement before publication, then replays shared rows only", async () => {
  const f = await fixture(),
    input = dump(),
    recording = f.recording(),
    finish = recording.persistence.complete;
  recording.persistence.complete = async (tx, group) => {
    expect((await tx.values(sql`SELECT path FROM taskspace_local`))[0][0]).toBe(
      "incoming/attached",
    );
    expect(
      (await tx.values(sql`SELECT CAST(created_at AS TEXT) FROM local_file_operation`))[0][0],
    ).toBe(String(Number.MAX_SAFE_INTEGER));
    await finish(tx, group);
  };
  const { group, counts } = await prepareDbJsonImportAction({ input, recording })(f.db);
  expect(counts).toEqual(
    Object.fromEntries(TABLES.map(({ name }) => [name, input.tables[name].length])),
  );
  expect(group.invocation).toEqual({
    id: "import-root",
    kind: "system.import",
    contractVersion: 3,
    input: prepareDbJsonActionImport(input).input,
  });
  expect(group.executions).toHaveLength(1);
  expect(JSON.stringify(group.invocation)).not.toMatch(
    /taskspace_local|local_file_operation|local_asset_manifest|incoming\/attached|opaque intent/,
  );
  expect((await f.db.values(sql`SELECT created_at,updated_at FROM card`))[0]).toMatchObject({
    0: 123,
    1: 123,
  });
  expect((await f.db.values(sql`SELECT created_at,updated_at FROM taskspace`))[0]).toMatchObject({
    0: 0,
    1: 0,
  });
  expect(f.now).toHaveBeenCalledTimes(1);
  expect(f.allocate).not.toHaveBeenCalled();
  await f.history.verify();
  const target = await fixture(),
    local = await target.local(),
    action = prepareCliReferenceAction(createServiceContext());
  await target.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      registry: action.registry,
      schemaVersion: action.schemaVersion,
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value: action.value }),
      ...target.persistence("replay"),
    }),
  );
  expect((await target.state()).rows).toEqual((await f.state()).rows);
  expect(await target.local()).toEqual(local);
  expect(target.now).not.toHaveBeenCalled();
  expect(target.allocate).not.toHaveBeenCalled();
  await target.history.verify();
});

it.each([
  "sql",
  "local-delete",
  "local-insert",
  "enter",
  "leave",
  "publication",
  "commit",
  "clock",
])("rolls back %s failure and allows a fresh prepared import", async (stage) => {
  const f = await fixture(),
    before = await f.state(),
    recording = f.recording();
  if (stage === "sql")
    await f.db.run(
      sql`CREATE TRIGGER refuse_import BEFORE INSERT ON card BEGIN SELECT RAISE(ABORT,'shared refused'); END`,
    );
  if (stage === "local-delete")
    await f.db.run(
      sql`CREATE TRIGGER refuse_import BEFORE DELETE ON taskspace_local BEGIN SELECT RAISE(ABORT,'local delete refused'); END`,
    );
  if (stage === "local-insert")
    await f.db.run(
      sql`CREATE TRIGGER refuse_import BEFORE INSERT ON local_asset_manifest BEGIN SELECT RAISE(ABORT,'local insert refused'); END`,
    );
  if (stage === "commit") {
    await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
    await f.db.run(
      sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
    );
  }
  if (stage === "clock")
    f.now.mockImplementationOnce(() => {
      throw Error("Clock refused");
    });
  for (const key of ["enter", "leave", "complete"] as const) {
    const original = recording.persistence[key];
    Object.assign(recording.persistence, {
      [key]: async (...args: Parameters<typeof original>) => {
        await (original as (...args: unknown[]) => Promise<void>)(...args);
        if (stage === (key === "complete" ? "publication" : key)) throw Error("Capture refused");
        if (stage === "commit" && key === "complete")
          await args[0].run(sql`INSERT INTO deferred_child VALUES('absent')`);
      },
    });
  }
  await expect(prepareDbJsonImportAction({ input: dump(), recording })(f.db)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  if (["sql", "local-delete", "local-insert"].includes(stage))
    await f.db.run(sql`DROP TRIGGER refuse_import`);
  await prepareDbJsonImportAction({ input: dump(), recording: f.recording() })(f.db);
  await f.history.verify();
});

it("owns shared and local rows, permissions and persistence hooks before execution", async () => {
  const f = await fixture(),
    input = dump(),
    recording = f.recording(),
    permission = { allowAbsolutePaths: true };
  Object.assign(input.tables.taskspace_local[0], {
    path: "/incoming/private",
    path_kind: "absolute",
  });
  const execute = prepareDbJsonImportAction({ input, importOptions: permission, recording });
  input.tables.card[0].content = "Caller changed";
  input.tables.taskspace_local[0].path = "/changed";
  permission.allowAbsolutePaths = false;
  recording.id = "changed-root";
  recording.persistence.complete = vi.fn();
  const { group } = await execute(f.db);
  expect(group.invocation.id).toBe("import-root");
  expect((await f.db.values(sql`SELECT content FROM card`))[0][0]).toBe("Imported text");
  expect((await f.db.values(sql`SELECT path FROM taskspace_local`))[0][0]).toBe(
    "/incoming/private",
  );
  expect(recording.persistence.complete).not.toHaveBeenCalled();
  await f.history.verify();
});

it("keeps supplied negative timestamps and updated timestamps without allocating a clock", async () => {
  const f = await fixture(),
    input = dump();
  Object.assign(input.tables.card[0], { created_at: -100, updated_at: 200 });
  await prepareDbJsonImportAction({ input, recording: f.recording() })(f.db);
  expect((await f.db.values(sql`SELECT created_at,updated_at FROM card`))[0]).toMatchObject({
    0: -100,
    1: 200,
  });
  expect(f.now).not.toHaveBeenCalled();
  await f.history.verify();
});

it.each(["timestamps", "references", "paths", "hooks"])(
  "refuses invalid %s during preparation",
  async (fault) => {
    const f = await fixture(),
      before = await f.state(),
      input = dump(),
      recording = f.recording();
    if (fault === "timestamps") delete input.tables.card[0].created_at;
    if (fault === "references") input.tables.card[0].layer_id = "missing";
    if (fault === "paths") input.tables.taskspace_local[0].path = "../outside";
    if (fault === "hooks") recording.persistence.complete = undefined as never;
    expect(() => prepareDbJsonImportAction({ input, recording })).toThrow();
    expect(await f.state()).toEqual(before);
    expect(f.now).not.toHaveBeenCalled();
    expect(f.allocate).not.toHaveBeenCalled();
  },
);

it("records an empty replacement and a repeated no-op without providers", async () => {
  const f = await fixture(),
    input = dump();
  for (const table of TABLES) input.tables[table.name] = [];
  const first = await prepareDbJsonImportAction({ input, recording: f.recording() })(f.db);
  const next = { ...f.recording(), id: "second-root", persistence: f.persistence("second") };
  const second = await prepareDbJsonImportAction({ input, recording: next })(f.db);
  expect(Object.values(first.counts).every((count) => count === 0)).toBe(true);
  expect(second.group.executions).toHaveLength(1);
  expect((await f.state()).rows).toEqual([]);
  expect(f.now).not.toHaveBeenCalled();
  expect(f.allocate).not.toHaveBeenCalled();
  expect(await f.history.runs()).toHaveLength(2);
  await f.history.verify();
});

it("rolls back a later local insert batch together with the shared import", async () => {
  const f = await fixture(),
    before = await f.state(),
    input = dump();
  input.tables.taskspace_local = Array.from({ length: 300 }, (_, index) => ({
    taskspace_id: `orphan-${index}`,
    path: `incoming/${index}`,
    path_kind: "workspace_relative",
    last_seen_at: Number.MAX_SAFE_INTEGER,
  }));
  await f.db.run(
    sql`CREATE TRIGGER refuse_later_local BEFORE INSERT ON taskspace_local WHEN NEW.taskspace_id='orphan-299' BEGIN SELECT RAISE(ABORT,'later batch refused'); END`,
  );
  await expect(
    prepareDbJsonImportAction({ input, recording: f.recording() })(f.db),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.db.run(sql`DROP TRIGGER refuse_later_local`);
  expect(
    (await prepareDbJsonImportAction({ input, recording: f.recording() })(f.db)).counts
      .taskspace_local,
  ).toBe(300);
  expect((await f.db.values(sql`SELECT count(*) FROM taskspace_local`))[0][0]).toBe(300);
  await f.history.verify();
});
