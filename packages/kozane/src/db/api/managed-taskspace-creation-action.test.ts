import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext, type Tx } from "@kozane/core/database";
import { createTestDB } from "../../test-utils/db.js";
import {
  captureApplicationRows,
  installCapturePrototype,
} from "../../test-utils/action-capture.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import {
  prepareManagedTaskspaceCreationAction,
  type ManagedTaskspaceCreationRecording,
} from "../managed-taskspace-creation-action.js";

const value = createServiceContext(),
  stamp = 1700000000;
afterEach(() => vi.restoreAllMocks());
const registry = () => {
  const recover = async () => {
    throw Error("Unexpected filesystem recovery");
  };
  return createServiceActionRegistryV3({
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
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => "new-taskspace"),
    now = vi.fn(() => stamp);
  const persistence = (runId = "label"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): ManagedTaskspaceCreationRecording => ({
    id: "label-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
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
    runs: history ? await history.runs() : [],
    marker: history ? await history.marker() : [],
  });
  return { db, source, history, allocate, now, persistence, recording, local, state };
}

const options = (f: Awaited<ReturnType<typeof fixture>>) => ({
  db: f.db,
  context: value,
  namespaceId: "n",
  body: { name: " New ", scopeId: "scope" },
  recording: f.recording(),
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
    expect(shared.name).toBe("New");
    await tx.run(
      sql`INSERT INTO local_file_operation(id,kind,version,taskspace_id,namespace_id,path,path_kind,state,intent,created_at) VALUES('creation-journal','taskspace.claim',1,${shared.id},'n','local/new','workspace_relative','pending','owned evidence',9007199254740993)`,
    );
  },
});
it("publishes a bound shared identity with its local intent before capture completion", async () => {
  const f = await fixture(),
    before = await f.state(),
    request = options(f),
    complete = request.recording.persistence.complete;
  Object.assign(request.recording.persistence, {
    complete: async (...args: Parameters<typeof complete>) => {
      expect(
        (
          await args[0].values(
            sql`SELECT state FROM local_file_operation WHERE id='creation-journal'`,
          )
        )[0][0],
      ).toBe("pending");
      await complete(...args);
    },
  });
  const { result, group } = await prepareManagedTaskspaceCreationAction(request)();
  expect(result).toEqual({
    id: "new-taskspace",
    namespaceId: "n",
    scopeId: "scope",
    name: "New",
    createdAt: new Date(stamp * 1000),
    updatedAt: new Date(stamp * 1000),
  });
  expect(group.invocation).toEqual({
    id: "label-root",
    kind: "taskspaces.create",
    contractVersion: 3,
    input: { args: { namespaceId: "n" }, body: { name: " New ", scopeId: "scope" } },
  });
  expect(group.executions).toHaveLength(1);
  expect(f.allocate).toHaveBeenCalledTimes(1);
  expect(f.now).toHaveBeenCalledTimes(1);
  expect(
    (await f.state()).rows.filter(
      (row) => !(row.table === "taskspace" && row.row.id[1] === "new-taskspace"),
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
  await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: 39,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect((await target.state()).rows).toEqual((await f.state()).rows);
  expect(await target.local()).toEqual(targetLocal);
  expect(target.allocate).not.toHaveBeenCalled();
  expect(target.now).not.toHaveBeenCalled();
  await target.history!.verify();
});
it.each(["local", "enter", "leave", "publication", "sql", "commit", "allocation", "clock"])(
  "rolls back %s failure and permits a fresh creation attempt",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      request = options(f),
      failure = Error("SQLITE_CONSTRAINT: refused creation");
    if (stage === "allocation")
      f.allocate.mockImplementationOnce(() => {
        throw failure;
      });
    if (stage === "clock")
      f.now.mockImplementationOnce(() => {
        throw failure;
      });
    if (stage === "sql")
      await f.db.run(
        sql`CREATE TRIGGER refuse_create BEFORE INSERT ON taskspace BEGIN SELECT RAISE(ABORT,'refused'); END`,
      );
    if (stage === "commit") {
      await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    const local = request.complete;
    request.complete = async (...args) => {
      await local(...args);
      if (stage === "local") throw failure;
    };
    const hooks = request.recording.persistence;
    for (const key of ["enter", "leave", "complete"] as const) {
      const original = hooks[key];
      Object.assign(hooks, {
        [key]: async (...args: Parameters<typeof original>) => {
          await (original as (...args: unknown[]) => Promise<void>)(...args);
          if (stage === (key === "complete" ? "publication" : key)) throw failure;
          if (stage === "commit" && key === "complete")
            await args[0].run(sql`INSERT INTO deferred_child VALUES('absent')`);
        },
      });
    }
    const execute = prepareManagedTaskspaceCreationAction(request);
    if (["local", "enter", "leave", "publication"].includes(stage))
      await expect(execute()).rejects.toBe(failure);
    else await expect(execute()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (stage === "sql") await f.db.run(sql`DROP TRIGGER refuse_create`);
    await prepareManagedTaskspaceCreationAction(options(f))();
    await f.history!.verify();
  },
);
it("owns input, routing and the local hook before execution", async () => {
  const f = await fixture(),
    request = options(f),
    execute = prepareManagedTaskspaceCreationAction(request);
  request.body.name = "Changed";
  request.body.scopeId = "missing";
  request.complete = vi.fn();
  request.namespaceId = "other";
  request.db = (await fixture(false)).db;
  expect((await execute()).result.name).toBe("New");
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
  const { result } = await prepareManagedTaskspaceCreationAction(request)();
  expect(result.createdAt).toEqual(new Date(stamp * 1000));
  expect(result.updatedAt).toEqual(new Date(stamp * 1000));
});
it.each([0, 8640000000001])(
  "handles shared clock %s without partial local intent",
  async (clock) => {
    const f = await fixture(),
      before = await f.state();
    f.now.mockReturnValue(clock);
    const execute = prepareManagedTaskspaceCreationAction(options(f));
    if (clock === 0) {
      expect((await execute()).result.createdAt).toEqual(new Date(0));
      await f.history!.verify();
    } else {
      await expect(execute()).rejects.toThrow();
      expect(await f.state()).toEqual(before);
    }
  },
);
it("refuses accessors and incomplete hooks before SQL", async () => {
  const f = await fixture(),
    get = vi.fn(() => "Hidden");
  expect(() =>
    prepareManagedTaskspaceCreationAction({
      ...options(f),
      body: Object.defineProperty({ scopeId: "scope" }, "name", { enumerable: true, get }),
    }),
  ).toThrow(ValidationError);
  expect(get).not.toHaveBeenCalled();
  expect(() =>
    prepareManagedTaskspaceCreationAction({ ...options(f), complete: undefined as never }),
  ).toThrow("completion hook");
  expect(() =>
    prepareManagedTaskspaceCreationAction({
      ...options(f),
      recording: { ...f.recording(), persistence: {} } as never,
    }),
  ).toThrow("enter, leave and complete");
});
