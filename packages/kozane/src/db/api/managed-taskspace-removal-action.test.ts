import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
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
  prepareManagedTaskspaceRemovalAction,
  type ManagedTaskspaceRemovalRecording,
} from "../managed-taskspace-removal-action.js";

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
  await db.run(
    sql`INSERT INTO local_file_operation(id,kind,version,taskspace_id,namespace_id,path,path_kind,state,intent,created_at) VALUES('journal','taskspace.directory',1,'target','n','local/original','workspace_relative','pending','retained evidence',9007199254740993)`,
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
  const recording = (): ManagedTaskspaceRemovalRecording => ({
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
  taskspaceId: "target",
  recording: f.recording(),
  before: async (tx: Tx) => {
    expect(
      (await tx.values(sql`SELECT state FROM local_file_operation WHERE id='journal'`))[0][0],
    ).toBe("pending");
    expect(await tx.values(sql`SELECT id FROM taskspace WHERE id='target'`)).toHaveLength(1);
  },
  complete: async (tx: Tx) => {
    expect(await tx.values(sql`SELECT id FROM taskspace WHERE id='target'`)).toHaveLength(0);
    await tx.run(
      sql`UPDATE local_file_operation SET state='confirmed',confirmed_at=123 WHERE id='journal'`,
    );
  },
});
it("publishes shared removal and the local journal together before capture completion", async () => {
  const f = await fixture(),
    before = await f.state(),
    request = options(f),
    complete = request.recording.persistence.complete;
  Object.assign(request.recording.persistence, {
    complete: async (...args: Parameters<typeof complete>) => {
      expect(
        (
          await args[0].values(sql`SELECT state FROM local_file_operation WHERE id='journal'`)
        )[0][0],
      ).toBe("confirmed");
      await complete(...args);
    },
  });
  const { result, group } = await prepareManagedTaskspaceRemovalAction(request)();
  expect(result).toEqual({ ok: true });
  expect(group.invocation).toEqual({
    id: "label-root",
    kind: "taskspaces.remove",
    contractVersion: 3,
    input: { args: { namespaceId: "n", taskspaceId: "target" } },
  });
  expect(group.executions).toHaveLength(1);
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
  expect((await f.state()).rows).toEqual(
    before.rows
      .filter((row) => !(row.table === "taskspace" && row.row.id[1] === "target"))
      .map((row) =>
        row.table === "card" && row.row.taskspace_id[1] === "target"
          ? { ...row, row: { ...row.row, taskspace_id: ["null"] } }
          : row,
      ),
  );
  const after = await f.local();
  for (const table of Object.keys(before.local))
    if (table !== "local_file_operation") expect(after[table]).toEqual(before.local[table]);
  const row = (
    await f.db.values(
      sql`SELECT state,confirmed_at,CAST(created_at AS TEXT),intent FROM local_file_operation WHERE id='journal'`,
    )
  )[0];
  expect([row[0], row[1], row[2], row[3]]).toEqual([
    "confirmed",
    123,
    "9007199254740993",
    "retained evidence",
  ]);
  await f.history!.verify();
  const target = await fixture(true, "destination/kept"),
    local = await target.local();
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
  expect(await target.local()).toEqual(local);
  await target.history!.verify();
});
it.each(["before", "complete", "enter", "leave", "publication", "sql", "commit"])(
  "rolls back %s failure to pending and permits a fresh root",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      request = options(f),
      failure = Error("SQLITE_CONSTRAINT: refused managed removal");
    if (stage === "sql")
      await f.db.run(
        sql`CREATE TRIGGER refuse_remove BEFORE DELETE ON taskspace BEGIN SELECT RAISE(ABORT,'refused'); END`,
      );
    if (stage === "commit") {
      await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    for (const key of ["before", "complete"] as const) {
      const original = request[key];
      request[key] = async (tx) => {
        await original(tx);
        if (stage === key) throw failure;
      };
    }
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
    const execute = prepareManagedTaskspaceRemovalAction(request);
    if (["before", "complete", "enter", "leave", "publication"].includes(stage))
      await expect(execute()).rejects.toBe(failure);
    else await expect(execute()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (stage === "sql") await f.db.run(sql`DROP TRIGGER refuse_remove`);
    await prepareManagedTaskspaceRemovalAction(options(f))();
    await f.history!.verify();
  },
);
it("owns full routing and host callbacks before execution", async () => {
  const f = await fixture(),
    request = options(f),
    execute = prepareManagedTaskspaceRemovalAction(request);
  request.before = vi.fn();
  request.complete = vi.fn();
  request.namespaceId = "other";
  request.taskspaceId = "foreign";
  request.db = (await fixture(false)).db;
  await execute();
  expect(request.before).not.toHaveBeenCalled();
  expect(request.complete).not.toHaveBeenCalled();
  await f.history!.verify();
});
it("requires both local hooks and complete capture hooks before SQL", async () => {
  const f = await fixture(),
    before = await f.state();
  expect(() =>
    prepareManagedTaskspaceRemovalAction({ ...options(f), complete: undefined as never }),
  ).toThrow("before and complete");
  expect(() =>
    prepareManagedTaskspaceRemovalAction({
      ...options(f),
      recording: { ...f.recording(), persistence: {} } as never,
    }),
  ).toThrow("enter, leave and complete");
  expect(await f.state()).toEqual(before);
});
