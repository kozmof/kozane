import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV7,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  createServiceActionRegistryV6,
  composeActionsV6,
  composeActionsV7,
  withActionReplayTransaction,
  runActionGroup,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
  type Tx,
} from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../test-utils/db.js";
import { captureApplicationRows } from "../../test-utils/action-tables.js";
import { captureHistoryWriterState } from "../../test-utils/action-history-writer.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import type { DB as SourceDB } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { prepareExactTaskspaceCreationAction } from "../taskspace-exact-creation-action.js";

const value = createServiceContext(),
  stamp = 1700000000;
afterEach(() => vi.restoreAllMocks());
const registry = () => {
  const recover = async () => {
    throw Error("Unexpected filesystem recovery");
  };
  return createServiceActionRegistryV7({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
};
async function fixture(captured = true, path = "local/original") {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','General',1),('op','other','General',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1),('ol','other','Base',1)`,
  );
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Scope')`);
  await db.run(
    sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame','scope','n',0,0,100,100)`,
  );
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('target','n','scope','Draft',1600000000,1600000001),('foreign','other','scope','Foreign',9007199254740993,9223372036854775807),('unplaced',NULL,'scope','Unplaced',1600000000,1600000001),('unattached','n',NULL,'Unattached',1600000000,1600000001)`,
  );
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray','n','Tray')`);
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,taskspace_id,inventory_id,inventory_slot,created_at,updated_at) VALUES('card','p','l','Card','target','tray',0,9007199254740993,9223372036854775807),('foreign-card','op','ol','Foreign card','foreign',NULL,NULL,9007199254740993,9223372036854775807)`,
  );
  await db.run(sql`INSERT INTO scope_rel VALUES('scope','card')`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('target',${path},'workspace_relative',9007199254740993),('foreign','local/foreign','absolute',9223372036854775807),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const now = vi.isMockFunction(Date.now) ? vi.mocked(Date.now) : vi.spyOn(Date, "now");
  now.mockReturnValue(stamp * 1000);
  const persistence = (id = "replay") => history!.persistence(id);
  const local = async () => {
    const output: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      // Capture advances materialization. Full rollback snapshots still include these records.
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
  return { db, source, history, now, persistence, local, state };
}

const options = (f: Awaited<ReturnType<typeof fixture>>) => ({
  db: f.db,
  context: value,
  namespaceId: "n",
  body: { name: " New ", scopeId: "scope" },
  complete: async (
    tx: Tx,
    shared: {
      readonly id: string;
      readonly name: string;
      readonly createdAt: Date;
      readonly updatedAt: Date;
    },
  ) => {
    expect(Object.isFrozen(shared)).toBe(true);
    expect(shared.name).toBe(" New ");
    await tx.run(
      sql`INSERT INTO local_file_operation(id,kind,version,taskspace_id,namespace_id,path,path_kind,state,intent,created_at) VALUES('creation-journal','taskspace.claim',1,${shared.id},'n','local/new','workspace_relative','pending','owned evidence',9007199254740993)`,
    );
  },
});
it("publishes a bound shared identity with its local intent before capture completion", async () => {
  const f = await fixture(),
    before = await f.state(),
    request = options(f);
  f.history!.publication.run = async (tx) => {
    expect(
      (
        await tx.values(sql`SELECT state FROM local_file_operation WHERE id='creation-journal'`)
      )[0][0],
    ).toBe("pending");
  };
  const { result, group } = await prepareExactTaskspaceCreationAction(request)();
  expect(result).toEqual({
    id: result.id,
    namespaceId: "n",
    scopeId: "scope",
    name: " New ",
    createdAt: new Date(stamp * 1000),
    updatedAt: new Date(stamp * 1000),
  });
  expect(group.invocation).toEqual({
    id: group.invocation.id,
    kind: "taskspaces.createExact",
    contractVersion: 7,
    input: { args: { namespaceId: "n" }, body: { name: " New ", scopeId: "scope" } },
  });
  expect(group.executions).toHaveLength(1);
  expect(Object.values(group.generated)).toEqual(
    expect.arrayContaining([
      { type: "entity-id", value: result.id },
      { type: "clock", value: stamp },
    ]),
  );
  expect(Object.values(group.generated)).toHaveLength(2);
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  expect(
    (await f.state()).rows.filter(
      (row) => !(row.table === "taskspace" && row.row.id[1] === result.id),
    ),
  ).toEqual(before.rows);
  const local = await f.local();
  for (const table of Object.keys(local))
    if (table !== "local_file_operation") expect(local[table]).toEqual(before.local[table]);
  expect(
    (
      await f.db.values(
        sql`SELECT CAST(created_at AS TEXT) FROM local_file_operation WHERE id='creation-journal'`,
      )
    )[0][0],
  ).toBe("9007199254740993");
  await f.history!.verify();
  const target = await fixture(),
    targetLocal = await target.local();
  await target.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  target.now.mockClear();
  await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect((await target.state()).rows).toEqual((await f.state()).rows);
  expect(await target.local()).toEqual(targetLocal);
  expect(target.now).not.toHaveBeenCalled();
  await target.history!.verify();
});
it.each(["local", "enter", "leave", "publication", "sql", "commit"] as const)(
  "rolls back %s failure and permits a fresh creation attempt",
  async (stage) => {
    const f = await fixture(),
      request = options(f),
      failure = Error("SQLITE_CONSTRAINT: refused creation");
    if (stage === "sql")
      f.history!.after.leave = async (tx) => {
        await tx.run(sql`SELECT missing_column FROM taskspace`);
      };
    const local = request.complete;
    request.complete = async (...args) => {
      await local(...args);
      if (stage === "local") throw failure;
    };
    if (stage === "enter" || stage === "leave")
      f.history!.after[stage] = async () => {
        throw failure;
      };
    if (stage === "publication")
      f.history!.publication.run = async () => {
        throw failure;
      };
    if (stage === "commit") {
      request.db = createDatabaseAdapter(Object.create(f.db), {
        read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
        write: (operation) =>
          withTx(f.db, async (tx) => {
            await operation(tx);
            throw failure;
          }),
      });
      bindCapturedServiceFixture(request.db);
    }
    const before = await f.state();
    const execute = prepareExactTaskspaceCreationAction(request);
    if (["local", "enter", "leave", "publication"].includes(stage))
      await expect(execute()).rejects.toBe(failure);
    else await expect(execute()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.after.leave = undefined;
    f.history!.publication.run = undefined;
    await prepareExactTaskspaceCreationAction(options(f))();
    await f.history!.verify();
  },
);
it.each(["allocation", "clock"] as const)(
  "rolls back a portable %s provider failure before a successful managed retry",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Error("Provider refused");
    await expect(
      runActionGroup({
        db: f.db,
        registry: registry(),
        schemaVersion: migrations.at(-1)!.idx,
        invocation: {
          id: "portable-create",
          kind: "taskspaces.createExact",
          contractVersion: 7,
          input: { args: { namespaceId: "n" }, body: { name: " New ", scopeId: "scope" } },
        },
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => {
            if (stage === "allocation") throw failure;
            return "portable-created";
          },
          now: () => {
            throw failure;
          },
        }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence("portable-create-set"),
      }),
    ).rejects.toThrow("Provider refused");
    expect(await f.state()).toEqual(before);
    await prepareExactTaskspaceCreationAction(options(f))();
    await f.history!.verify();
  },
);
it("owns input, routing and the local hook before execution", async () => {
  const f = await fixture(),
    request = options(f),
    execute = prepareExactTaskspaceCreationAction(request);
  request.body.name = "Changed";
  request.body.scopeId = "missing";
  request.complete = vi.fn();
  request.namespaceId = "other";
  request.db = (await fixture(false)).db;
  expect((await execute()).result.name).toBe(" New ");
  expect(request.complete).not.toHaveBeenCalled();
  await f.history!.verify();
});
it("copies result dates before passing them to the host callback", async () => {
  const f = await fixture(),
    request = options(f),
    complete = request.complete;
  request.complete = async (tx, shared) => {
    await complete(tx, shared);
    shared.createdAt.setTime(0);
    shared.updatedAt.setTime(0);
  };
  const { result } = await prepareExactTaskspaceCreationAction(request)();
  expect(result.createdAt).toEqual(new Date(stamp * 1000));
  expect(result.updatedAt).toEqual(new Date(stamp * 1000));
});
it.each([0, 8640000000001])(
  "handles shared clock %s without partial local intent",
  async (clock) => {
    const f = await fixture(),
      before = await f.state();
    f.now.mockReturnValue(clock * 1000);
    const execute = prepareExactTaskspaceCreationAction(options(f));
    if (clock === 0) {
      expect((await execute()).result.createdAt).toEqual(new Date(0));
      await f.history!.verify();
    } else {
      await expect(execute()).rejects.toThrow();
      expect(await f.state()).toEqual(before);
    }
  },
);
it("refuses accessors and incomplete local hooks before SQL", async () => {
  const f = await fixture(),
    get = vi.fn(() => "Hidden");
  expect(() =>
    prepareExactTaskspaceCreationAction({
      ...options(f),
      body: Object.defineProperty({ scopeId: "scope" }, "name", { enumerable: true, get }),
    }),
  ).toThrow(ValidationError);
  expect(get).not.toHaveBeenCalled();
  expect(() =>
    prepareExactTaskspaceCreationAction({ ...options(f), complete: undefined as never }),
  ).toThrow("completion hook");
});

it("refuses exact creation without a host before publishing shared identity or local intent", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(prepareExactTaskspaceCreationAction(options(f))()).rejects.toThrow(
    "Managed service writes require an enrolled action host",
  );
  expect(await f.state()).toEqual(before);
});

it.each(["", "   ", " Exact name ", "a/b label"])(
  "preserves exact scope-free name %j",
  async (name) => {
    const f = await fixture(),
      local = await f.local();
    const { result } = await prepareExactTaskspaceCreationAction({
      ...options(f),
      body: { name, scopeId: null },
      complete: async () => {},
    })();
    expect(result.name).toBe(name);
    expect(result.scopeId).toBeNull();
    expect(await f.local()).toEqual(local);
    await f.history!.verify();
  },
);
it.each([
  { name: "x", scopeId: "missing" },
  { name: 7, scopeId: null },
  { name: "x" },
  { name: "x", scopeId: null, path: "remote" },
  { name: "x".repeat(256), scopeId: null },
])("refuses malformed exact creation without changing state", async (body) => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    prepareExactTaskspaceCreationAction({ ...options(f), body, complete: async () => {} })(),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("keeps versions 3 through 6 closed to exact creation", async () => {
  const recover = async () => {},
    handlers = {
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    };
  for (const create of [
    createServiceActionRegistryV3,
    createServiceActionRegistryV4,
    createServiceActionRegistryV5,
    createServiceActionRegistryV6,
  ])
    expect(() => create(handlers).assertSyncable("taskspaces.createExact" as never)).toThrow(
      "Unknown action kind",
    );
  const f = await fixture(),
    before = await f.state(),
    allocate = vi.fn(() => "unexpected-identity"),
    clock = vi.fn(() => 0);
  await expect(
    composeActionsV6({
      db: f.db,
      id: "old-compose",
      registry: createServiceActionRegistryV6(handlers),
      schemaVersion: migrations.at(-1)!.idx,
      bindings: createActionBindings({
        mode: "record",
        allocateId: allocate,
        now: clock,
      }),
      value,
      readers: {},
      ...f.persistence("old-compose-set"),
      operation: async (actions) => {
        await actions.dispatch(
          ["exact"],
          "taskspaces.createExact" as never,
          { args: { namespaceId: "n" }, body: { name: "Exact", scopeId: null } } as never,
        );
      },
    }),
  ).rejects.toThrow("Unknown action kind");
  expect(allocate).not.toHaveBeenCalled();
  expect(clock).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("records and replays exact creation nested under version 7 composition", async () => {
  const f = await fixture(),
    target = await fixture(),
    id = "nested-compose";
  const group = await composeActionsV7({
    db: f.db,
    id,
    registry: registry(),
    schemaVersion: migrations.at(-1)!.idx,
    bindings: createActionBindings({
      mode: "record",
      allocateId: (() => {
        const ids = ["exact-child", "nested-exact"];
        return () => ids.shift()!;
      })(),
      now: () => 0,
    }),
    value,
    readers: {},
    ...f.persistence("nested-set"),
    operation: async (actions) => {
      await actions.dispatch(["exact"], "taskspaces.createExact", {
        args: { namespaceId: "n" },
        body: { name: " Nested ", scopeId: null },
      });
    },
  });
  expect(group.invocation.contractVersion).toBe(7);
  expect(group.executions).toHaveLength(2);
  const local = await target.local();
  await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect((await target.state()).rows).toEqual((await f.state()).rows);
  expect(await target.local()).toEqual(local);
  await f.history!.verify();
  await target.history!.verify();
});
it.each([{ taskspaceId: "n" }, { namespaceId: "n", path: "local" }])(
  "requires the closed namespace envelope and schema 39",
  async (args) => {
    const f = await fixture(),
      before = await f.state(),
      r = registry();
    expect(r.supportsSchema(39)).toBe(true);
    expect(r.supportsSchema(38)).toBe(false);
    expect(r.supportsSchema(40)).toBe(true);
    for (let schemaVersion = 41; schemaVersion <= 47; schemaVersion++)
      expect(r.supportsSchema(schemaVersion)).toBe(true);
    expect(r.supportsSchema(migrations.at(-1)!.idx)).toBe(true);
    expect(r.supportsSchema(migrations.at(-1)!.idx + 1)).toBe(false);
    await expect(
      runActionGroup({
        db: f.db,
        registry: r,
        schemaVersion: migrations.at(-1)!.idx,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => {
            throw Error("Unexpected identity");
          },
          now: () => {
            throw Error("Unexpected clock");
          },
        }),
        invocation: {
          id: "invalid-envelope",
          kind: "taskspaces.createExact",
          contractVersion: 7,
          input: { args, body: { name: "Exact", scopeId: null } },
        },
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence(),
      }),
    ).rejects.toThrow("routing arguments");
    expect(await f.state()).toEqual(before);
  },
);
