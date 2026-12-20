import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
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
import { prepareTaskspaceRemovalAction } from "../taskspace-removal-action.js";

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
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const now = vi.isMockFunction(Date.now) ? vi.mocked(Date.now) : vi.spyOn(Date, "now");
  now.mockReturnValue(stamp * 1000);
  const persistence = (id = "replay") => history!.persistence(id);
  const local = async () => {
    const output: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      // Successful capture advances materialization. Full rollback snapshots still include it.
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

const expected = {
  namespaceId: "n",
  scopeId: "scope",
  name: "Draft",
  path: "local/original",
  pathKind: "workspace_relative" as const,
};
const options = (f: Awaited<ReturnType<typeof fixture>>) => ({
  db: f.db,
  context: value,
  namespaceId: "n",
  taskspaceId: "target",
  expected,
});
it("records full routing and clears card links while retaining exact local authorities", async () => {
  const f = await fixture(),
    before = await f.state(),
    { result, group } = await prepareTaskspaceRemovalAction(options(f))();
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
  expect(await f.local()).toEqual(before.local);
  await f.history!.verify();
  const target = await fixture(true, "remote/kept"),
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
it.each(["name", "namespaceId", "scopeId", "path", "pathKind"] as const)(
  "refuses a changed %s before shared removal",
  async (key) => {
    const f = await fixture(),
      before = await f.state(),
      target = {
        ...expected,
        [key]:
          key === "namespaceId"
            ? "other"
            : key === "pathKind"
              ? "absolute"
              : key === "scopeId"
                ? null
                : "changed",
      };
    await expect(
      prepareTaskspaceRemovalAction({ ...options(f), expected: target })(),
    ).rejects.toThrow("changed before shared removal");
    expect(await f.state()).toEqual(before);
  },
);
it("owns expected local values and routing before execution", async () => {
  const f = await fixture(),
    target = { ...expected },
    request = options(f);
  request.expected = target;
  const execute = prepareTaskspaceRemovalAction(request);
  target.path = "later";
  request.namespaceId = "other";
  request.taskspaceId = "foreign";
  request.db = (await fixture(false)).db;
  await execute();
  await f.history!.verify();
});
it.each(["sql", "attachment", "resurrection", "publication", "commit"])(
  "rolls back %s failure and permits a fresh attempt",
  async (stage) => {
    const f = await fixture(),
      request = options(f),
      failure = Error("SQLITE_CONSTRAINT: publication failed");
    if (stage === "sql")
      await f.db.run(
        sql`CREATE TRIGGER refuse_remove BEFORE DELETE ON taskspace BEGIN SELECT RAISE(ABORT,'refused'); END`,
      );
    if (stage === "attachment")
      await f.db.run(
        sql`CREATE TRIGGER refuse_remove AFTER DELETE ON taskspace BEGIN UPDATE taskspace_local SET path='changed' WHERE taskspace_id=OLD.id; END`,
      );
    if (stage === "resurrection")
      await f.db.run(
        sql`CREATE TRIGGER refuse_remove AFTER DELETE ON taskspace BEGIN INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES(OLD.id,OLD.namespace_id,OLD.scope_id,OLD.name,OLD.created_at,OLD.updated_at); END`,
      );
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
    const execute = prepareTaskspaceRemovalAction(request);
    if (stage === "publication") await expect(execute()).rejects.toBe(failure);
    else await expect(execute()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (["sql", "attachment", "resurrection"].includes(stage))
      await f.db.run(sql`DROP TRIGGER refuse_remove`);
    f.history!.publication.run = undefined;
    await prepareTaskspaceRemovalAction(options(f))();
    await f.history!.verify();
  },
);
it("retains absent local metadata without creating a row", async () => {
  const f = await fixture();
  await f.db.run(sql`DELETE FROM taskspace_local WHERE taskspace_id='target'`);
  await prepareTaskspaceRemovalAction({
    db: f.db,
    context: value,
    namespaceId: "n",
    taskspaceId: "target",
    expected: { ...expected, path: null },
  })();
  expect(
    await f.db.values(sql`SELECT taskspace_id FROM taskspace_local WHERE taskspace_id='target'`),
  ).toEqual([]);
});
it("supports an unplaced shared target without changing its local observation", async () => {
  const f = await fixture(),
    before = await f.local();
  await prepareTaskspaceRemovalAction({
    ...options(f),
    taskspaceId: "unplaced",
    expected: {
      namespaceId: null,
      scopeId: "scope",
      name: "Unplaced",
      path: null,
      pathKind: "workspace_relative",
    },
  })();
  expect(await f.local()).toEqual(before);
  await f.history!.verify();
});
it("rejects accessors in the expected host target before action entry", async () => {
  const f = await fixture(),
    get = vi.fn(() => "hidden");
  expect(() =>
    prepareTaskspaceRemovalAction({
      ...options(f),
      expected: Object.defineProperty({ ...expected }, "path", { enumerable: true, get }),
    }),
  ).toThrow(ValidationError);
  expect(get).not.toHaveBeenCalled();
});
it("refuses an incomplete host target before opening an action", async () => {
  const f = await fixture();
  expect(() => prepareTaskspaceRemovalAction({ ...options(f), expected: {} as never })).toThrow(
    "Invalid taskspace removal target",
  );
});

it("refuses removal on an unbound adapter without changing data", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(prepareTaskspaceRemovalAction(options(f))()).rejects.toThrow(
    "Managed service writes require an enrolled action host",
  );
  expect(await f.state()).toEqual(before);
});
