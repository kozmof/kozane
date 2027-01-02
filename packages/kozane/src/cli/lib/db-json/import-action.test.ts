/** Portable shared imports exercise production capture and preserve destination-local rows. */
import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  runActionGroup,
  withActionReplayTransaction,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
  type DB,
} from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../../test-utils/db.js";
import { captureApplicationRows } from "../../../test-utils/action-tables.js";
import { captureHistoryWriterState } from "../../../test-utils/action-history-writer.js";
import { bindCapturedServiceFixture } from "../../../test-utils/service-action-capture.js";
import type { DB as SourceDB } from "../../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../../core/src/actions/sql-codec.js";
import { prepareCliReferenceAction, runHostedCliAction } from "../reference-action.js";
import { prepareDbJsonActionImport } from "./action-import.js";
import { parseDump } from "./parse.js";
import type { ImportDbJsonOptions } from "./import.js";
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
const value = createServiceContext();
function commitRefusal(db: Awaited<ReturnType<typeof createTestDB>>) {
  return createDatabaseAdapter(Object.create(db), {
    read: (operation) => withReadTx(db, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(db, async (tx) => {
        await operation(tx);
        throw Error("Commit refused");
      }),
  });
}
async function expectSqlRefusal(attempt: Promise<unknown>, message: string) {
  const failure = await attempt.then(
      () => undefined,
      (cause: unknown) => cause,
    ),
    messages: string[] = [],
    seen = new Set<unknown>();
  for (let cause = failure; cause instanceof Error && !seen.has(cause); ) {
    seen.add(cause);
    messages.push(cause.message);
    cause = "cause" in cause ? cause.cause : undefined;
  }
  expect(messages.join("\n")).toContain(message);
}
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
async function fixture(captured = true) {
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
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id: string) => history!.persistence(id);
  const registry = () => prepareCliReferenceAction(value).registry;
  const prepare = (
    input: unknown = dump(),
    options: ImportDbJsonOptions = {},
    connection: DB = db,
  ) => {
    const permission = { allowAbsolutePaths: options.allowAbsolutePaths === true };
    const prepared = prepareDbJsonActionImport(parseDump(input), permission),
      runtime = prepareCliReferenceAction(value);
    return async () => ({
      prepared,
      group: await runHostedCliAction(connection, runtime, (hooks) =>
        runActionGroup({
          db: connection,
          ...runtime,
          ...hooks,
          invocation: {
            id: runtime.id,
            kind: "system.import",
            contractVersion: 1,
            input: prepared.input,
          },
          createContext: (actions, db) => ({ actions, db, value: runtime.value }),
        }),
      ),
    });
  };
  const run = (input: unknown = dump(), connection: DB = db) => prepare(input, {}, connection)();
  const portable = (bindings: ReturnType<typeof createActionBindings>) =>
    runActionGroup({
      db,
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: "portable-import",
        kind: "system.import",
        contractVersion: 1,
        input: prepareDbJsonActionImport(dump()).input,
      },
      bindings,
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence("portable-import"),
    });
  const local = async () => {
    const output: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      if (["action_workspace_run_context", "action_workspace_selection"].includes(table)) continue;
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
    writer: await captureHistoryWriterState(source),
    marker: history ? await history.marker() : [],
  });
  return { db, source, history, registry, persistence, prepare, run, portable, local, state };
}

it("captures shared import while preserving destination-local rows and replays shared rows only", async () => {
  const f = await fixture(),
    input = dump(),
    before = await f.state(),
    { group, prepared } = await f.run(input);
  expect(prepared.counts).toEqual(
    Object.fromEntries(TABLES.map(({ name }) => [name, input.tables[name].length])),
  );
  expect(group.invocation).toEqual({
    id: group.invocation.id,
    kind: "system.import",
    contractVersion: 1,
    input: prepareDbJsonActionImport(input).input,
  });
  expect(group.executions).toHaveLength(1);
  expect(JSON.stringify(group.invocation)).not.toMatch(
    /taskspace_local|local_file_operation|local_asset_manifest|incoming\/attached|opaque intent/,
  );
  expect((await f.state()).local).toEqual(before.local);
  const clock = Object.values(group.generated).find((binding) => binding.type === "clock")!.value;
  expect((await f.db.values(sql`SELECT created_at,updated_at FROM card`))[0]).toMatchObject({
    0: clock,
    1: clock,
  });
  expect((await f.db.values(sql`SELECT created_at,updated_at FROM taskspace`))[0]).toMatchObject({
    0: 0,
    1: 0,
  });
  expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
    prepared.input,
  );
  await f.history!.verify();
  const target = await fixture(),
    local = await target.local();
  await target.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      registry: target.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect((await target.state()).rows).toEqual((await f.state()).rows);
  expect(await target.local()).toEqual(local);
  await target.history!.verify();
});
it.each(["sql", "enter", "leave", "publication", "commit"] as const)(
  "rolls back %s refusal and allows a fresh prepared import",
  async (stage) => {
    const f = await fixture();
    let connection: DB = f.db;
    if (stage === "sql")
      f.history!.after.enter = async (tx) => {
        await tx.run(
          sql`CREATE TRIGGER refuse_import BEFORE INSERT ON card BEGIN SELECT RAISE(ABORT,'Shared import refused'); END`,
        );
      };
    if (stage === "enter")
      f.history!.after.enter = async () => {
        throw Error("Capture refused");
      };
    if (stage === "leave")
      f.history!.after.leave = async () => {
        throw Error("Capture refused");
      };
    if (stage === "publication")
      f.history!.publication.run = async () => {
        throw Error("Capture refused");
      };
    if (stage === "commit") {
      connection = commitRefusal(f.db);
      bindCapturedServiceFixture(connection);
    }
    const before = await f.state(),
      attempt = f.run(dump(), connection);
    if (stage === "sql") await expectSqlRefusal(attempt, "Shared import refused");
    else
      await expect(attempt).rejects.toThrow(
        stage === "commit" ? "Commit refused" : "Capture refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.after.leave = undefined;
    f.history!.publication.run = undefined;
    await f.run();
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
it("owns shared rows and path permissions while keeping incoming local rows outside execution", async () => {
  const f = await fixture(),
    before = await f.local(),
    input = dump(),
    permission = { allowAbsolutePaths: true };
  Object.assign(input.tables.taskspace_local[0], {
    path: "/incoming/private",
    path_kind: "absolute",
  });
  const execute = f.prepare(input, permission);
  input.tables.card[0].content = "Caller changed";
  input.tables.taskspace_local[0].path = "/changed";
  permission.allowAbsolutePaths = false;
  const { group, prepared } = await execute();
  expect((await f.db.values(sql`SELECT content FROM card`))[0][0]).toBe("Imported text");
  expect(prepared.localTables.find((table) => table.name === "taskspace_local")!.rows[0].path).toBe(
    "/incoming/private",
  );
  expect(await f.local()).toEqual(before);
  expect(group.invocation.id).toMatch(/^[0-9a-f-]{14}7/);
  await f.history!.verify();
});
it("keeps negative and updated timestamps without allocating a clock", async () => {
  const f = await fixture(),
    input = dump();
  Object.assign(input.tables.card[0], { created_at: -100, updated_at: 200 });
  const { group } = await f.run(input);
  expect((await f.db.values(sql`SELECT created_at,updated_at FROM card`))[0]).toMatchObject({
    0: -100,
    1: 200,
  });
  expect(Object.values(group.generated)).toEqual([]);
  await f.history!.verify();
});
it.each(["timestamps", "references", "paths"] as const)(
  "refuses invalid %s during preparation",
  async (fault) => {
    const f = await fixture(),
      before = await f.state(),
      input = dump();
    if (fault === "timestamps") delete input.tables.card[0].created_at;
    if (fault === "references") input.tables.card[0].layer_id = "missing";
    if (fault === "paths") input.tables.taskspace_local[0].path = "../outside";
    expect(() => f.prepare(input)).toThrow();
    expect(await f.state()).toEqual(before);
  },
);
it("records empty and repeated imports without generated bindings or local replacement", async () => {
  const f = await fixture(),
    input = dump(),
    local = await f.local();
  for (const table of TABLES) input.tables[table.name] = [];
  const first = await f.run(input),
    second = await f.run(input);
  expect(Object.values(first.prepared.counts).every((count) => count === 0)).toBe(true);
  expect(Object.values(first.group.generated)).toEqual([]);
  expect(Object.values(second.group.generated)).toEqual([]);
  expect((await f.state()).rows).toEqual([]);
  expect(await f.local()).toEqual(local);
  expect(f.history!.groups).toHaveLength(2);
  await f.history!.verify();
});
it("ignores large incoming local batches while preserving their parsed conversion counts", async () => {
  const f = await fixture(),
    input = dump(),
    before = await f.local();
  input.tables.taskspace_local = Array.from({ length: 300 }, (_, index) => ({
    taskspace_id: `orphan-${index}`,
    path: `incoming/${index}`,
    path_kind: "workspace_relative",
    last_seen_at: Number.MAX_SAFE_INTEGER,
  }));
  const { prepared } = await f.run(input);
  expect(prepared.counts.taskspace_local).toBe(300);
  expect(await f.local()).toEqual(before);
  await f.history!.verify();
});
it("rolls back a refused clock at the explicit portable boundary and retries", async () => {
  const f = await fixture(),
    before = await f.state(),
    failure = Error("Clock refused");
  await expect(
    f.portable(
      createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected ID");
        },
        now: () => {
          throw failure;
        },
      }),
    ),
  ).rejects.toBe(failure);
  expect(await f.state()).toEqual(before);
  await f.run();
  await f.history!.verify();
});
for (const shape of ["validation", "SQL-shaped"] as const) {
  it.each(["enter", "leave", "complete"] as const)(
    `preserves ${shape} %s capture errors during shared import`,
    async (stage) => {
      const f = await fixture(),
        before = await f.state(),
        failure =
          shape === "validation"
            ? new ValidationError("Capture refused")
            : Object.assign(Error("Capture unique refusal"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
      if (stage === "enter")
        f.history!.after.enter = async () => {
          throw failure;
        };
      else if (stage === "leave")
        f.history!.after.leave = async () => {
          throw failure;
        };
      else
        f.history!.after.complete = async () => {
          throw failure;
        };
      await expect(f.run()).rejects.toBe(failure);
      expect(await f.state()).toEqual(before);
    },
  );
}
it("refuses a portable import without a host before shared changes", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(f.run()).rejects.toThrow("Managed CLI writes require an enrolled action host");
  expect(await f.state()).toEqual(before);
});
