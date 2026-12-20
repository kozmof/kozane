import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  withActionReplayTransaction,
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
import { prepareManagedTaskspaceRemovalAction } from "../managed-taskspace-removal-action.js";

const value = createServiceContext();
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
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "replay") => history!.persistence(id);
  const local = async () => {
    const output: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      // Capture advances materialization. Full rollback snapshots retain these rows.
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
  return { db, source, history, persistence, local, state };
}

const options = (f: Awaited<ReturnType<typeof fixture>>) => ({
  db: f.db,
  context: value,
  namespaceId: "n",
  taskspaceId: "target",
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
    request = options(f);
  f.history!.publication.run = async (tx) => {
    expect(
      (await tx.values(sql`SELECT state FROM local_file_operation WHERE id='journal'`))[0][0],
    ).toBe("confirmed");
  };
  const { result, group } = await prepareManagedTaskspaceRemovalAction(request)();
  expect(result).toEqual({ ok: true });
  expect(group.invocation).toEqual({
    id: group.invocation.id,
    kind: "taskspaces.remove",
    contractVersion: 3,
    input: { args: { namespaceId: "n", taskspaceId: "target" } },
  });
  expect(group.executions).toHaveLength(1);
  expect(group.generated).toEqual({});
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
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
      f.history!.after.leave = async (tx) => {
        await tx.run(sql`SELECT missing_column FROM taskspace`);
      };
    for (const key of ["before", "complete"] as const) {
      const original = request[key];
      request[key] = async (tx) => {
        await original(tx);
        if (stage === key) throw failure;
      };
    }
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
    const execute = prepareManagedTaskspaceRemovalAction(request);
    if (["before", "complete", "enter", "leave", "publication"].includes(stage))
      await expect(execute()).rejects.toBe(failure);
    else await expect(execute()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.after.leave = undefined;
    f.history!.publication.run = undefined;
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
it("requires both local hooks before SQL", async () => {
  const f = await fixture(),
    before = await f.state();
  expect(() =>
    prepareManagedTaskspaceRemovalAction({ ...options(f), complete: undefined as never }),
  ).toThrow("before and complete");
  expect(() =>
    prepareManagedTaskspaceRemovalAction({ ...options(f), before: undefined as never }),
  ).toThrow("before and complete");
  expect(await f.state()).toEqual(before);
});

it("refuses managed removal without a host before changing shared identity or local evidence", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(prepareManagedTaskspaceRemovalAction(options(f))()).rejects.toThrow(
    "Managed service writes require an enrolled action host",
  );
  expect(await f.state()).toEqual(before);
});

it("ignores the removed recording option and uses host capture", async () => {
  const f = await fixture(),
    request = options(f),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  Object.defineProperty(request, "recording", { get: getter });
  const { group } = await prepareManagedTaskspaceRemovalAction(request)();
  expect(getter).not.toHaveBeenCalled();
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
