import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext } from "@kozane/core/database";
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
  prepareKeptTaskspaceLabelAction,
  type KeptTaskspaceLabelRecording,
} from "../taskspace-kept-label-action.js";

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
  const recording = (): KeptTaskspaceLabelRecording => ({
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
  body: { name: "  Updated / label  " },
  recording: f.recording(),
});
it.each(["  Updated / label  ", " Draft "])(
  "records label %s and an atomic host reply",
  async (name) => {
    const f = await fixture(),
      before = await f.state(),
      { result, reply, group } = await prepareKeptTaskspaceLabelAction({
        ...options(f),
        body: { name },
      })();
    expect(reply).toEqual({
      id: "target",
      name: name.trim(),
      path: expected.path,
      pathKind: expected.pathKind,
    });
    expect(result).toMatchObject({ id: "target", name: name.trim() });
    expect(group.invocation).toEqual({
      id: "label-root",
      kind: "taskspaces.rename",
      contractVersion: 3,
      input: { args: { namespaceId: "n", taskspaceId: "target" }, body: { name } },
    });
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).toHaveBeenCalledTimes(1);
    expect(group.executions).toHaveLength(1);
    expect((await f.state()).rows).toEqual(
      before.rows.map((row) =>
        row.table === "taskspace" && row.row.id[1] === "target"
          ? {
              ...row,
              row: {
                ...row.row,
                name: ["text", name.trim()],
                updated_at: ["integer", name.trim() === "Draft" ? "1600000001" : String(stamp)],
              },
            }
          : row,
      ),
    );
    expect(await f.local()).toEqual(before.local);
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
    expect(target.now).not.toHaveBeenCalled();
    await target.history!.verify();
  },
);
it.each(["name", "namespaceId", "scopeId", "path", "pathKind"] as const)(
  "refuses a stale %s without label or local changes",
  async (key) => {
    const f = await fixture(),
      before = await f.state();
    await expect(
      prepareKeptTaskspaceLabelAction({
        ...options(f),
        expected: {
          ...expected,
          [key]:
            key === "namespaceId"
              ? "other"
              : key === "pathKind"
                ? "absolute"
                : key === "scopeId"
                  ? null
                  : "changed",
        },
      })(),
    ).rejects.toThrow("changed before shared label update");
    expect(await f.state()).toEqual(before);
  },
);
it("owns raw names, target, routing and database before execution", async () => {
  const f = await fixture(),
    request = options(f),
    target = { ...expected };
  request.expected = target;
  const execute = prepareKeptTaskspaceLabelAction(request);
  request.body.name = "later";
  target.path = "later/path";
  request.taskspaceId = "foreign";
  request.namespaceId = "other";
  request.db = (await fixture(false)).db;
  expect((await execute()).reply.name).toBe("Updated / label");
  await f.history!.verify();
});
it.each(["sql", "attachment", "shared", "enter", "leave", "publication", "commit"])(
  "rolls back %s failure and supports a fresh root",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      request = options(f),
      failure = Error("SQLITE_CONSTRAINT: refused label");
    if (stage === "sql")
      await f.db.run(
        sql`CREATE TRIGGER refuse_label BEFORE UPDATE ON taskspace BEGIN SELECT RAISE(ABORT,'refused'); END`,
      );
    if (stage === "attachment")
      await f.db.run(
        sql`CREATE TRIGGER refuse_label AFTER UPDATE ON taskspace BEGIN UPDATE taskspace_local SET path='changed' WHERE taskspace_id=NEW.id; END`,
      );
    if (stage === "shared")
      await f.db.run(
        sql`CREATE TRIGGER refuse_label AFTER UPDATE ON taskspace WHEN NEW.name<>'tampered' BEGIN UPDATE taskspace SET name='tampered' WHERE id=NEW.id; END`,
      );
    if (stage === "commit") {
      await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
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
    const execute = prepareKeptTaskspaceLabelAction(request);
    if (["enter", "leave", "publication"].includes(stage))
      await expect(execute()).rejects.toBe(failure);
    else await expect(execute()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (["sql", "attachment", "shared"].includes(stage))
      await f.db.run(sql`DROP TRIGGER refuse_label`);
    await prepareKeptTaskspaceLabelAction(options(f))();
    await f.history!.verify();
  },
);
it("retains absent local metadata without attaching a directory", async () => {
  const f = await fixture(false);
  await f.db.run(sql`DELETE FROM taskspace_local WHERE taskspace_id='target'`);
  const { reply } = await prepareKeptTaskspaceLabelAction({
    db: f.db,
    context: value,
    namespaceId: "n",
    taskspaceId: "target",
    body: { name: "Updated" },
    expected: { ...expected, path: null },
  })();
  expect(reply).toEqual({
    id: "target",
    name: "Updated",
    path: null,
    pathKind: "workspace_relative",
  });
  expect(
    await f.db.values(sql`SELECT taskspace_id FROM taskspace_local WHERE taskspace_id='target'`),
  ).toEqual([]);
});
it("renames an unplaced target while retaining local evidence", async () => {
  const f = await fixture(),
    before = await f.local();
  expect(
    (
      await prepareKeptTaskspaceLabelAction({
        ...options(f),
        taskspaceId: "unplaced",
        expected: {
          namespaceId: null,
          scopeId: "scope",
          name: "Unplaced",
          path: null,
          pathKind: "workspace_relative",
        },
      })()
    ).reply.path,
  ).toBeNull();
  expect(await f.local()).toEqual(before);
  await f.history!.verify();
});
it.each([0, 8640000000001])("handles bound clock %s atomically", async (clock) => {
  const f = await fixture(),
    before = await f.state();
  f.now.mockReturnValue(clock);
  const execute = prepareKeptTaskspaceLabelAction(options(f));
  if (clock === 0) {
    expect((await execute()).result.updatedAt).toEqual(new Date(0));
    await f.history!.verify();
  } else {
    await expect(execute()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  }
});
it("rejects accessors without invoking them", async () => {
  const f = await fixture(),
    get = vi.fn(() => "hidden");
  expect(() =>
    prepareKeptTaskspaceLabelAction({
      ...options(f),
      body: Object.defineProperty({}, "name", { enumerable: true, get }),
    }),
  ).toThrow(ValidationError);
  expect(get).not.toHaveBeenCalled();
});
