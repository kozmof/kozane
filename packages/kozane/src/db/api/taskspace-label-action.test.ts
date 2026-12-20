import { afterEach, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { NAME_MAX, ValidationError } from "@kozane/core";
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
import { taskspaceTable, taskspaceLocalTable } from "../schema.js";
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
import { prepareTaskspaceLabelAction } from "../taskspace-label-action.js";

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
  const readReply = vi.fn(async (tx: Tx, shared: Readonly<{ id: string; name: string }>) => {
    expect(Object.isFrozen(shared)).toBe(true);
    const row = await tx
      .select({
        id: taskspaceTable.id,
        path: taskspaceLocalTable.path,
        pathKind: sql<string>`coalesce(${taskspaceLocalTable.pathKind}, 'workspace_relative')`,
      })
      .from(taskspaceTable)
      .leftJoin(taskspaceLocalTable, eq(taskspaceLocalTable.taskspaceId, taskspaceTable.id))
      .where(eq(taskspaceTable.id, shared.id))
      .get();
    if (!row) throw Error("Reply taskspace is missing");
    return { id: shared.id, name: shared.name, path: row.path, pathKind: row.pathKind };
  });
  const options = () => ({
    db,
    namespaceId: "n",
    taskspaceId: "target",
    body: { name: "  New / label  " },
    context: value,
    readReply,
  });
  const run = (overrides: Partial<ReturnType<typeof options>> = {}) =>
    prepareTaskspaceLabelAction({ ...options(), ...overrides })();
  const local = async () => {
    const output: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      // Production capture advances its durable materialization authority.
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
  return {
    db,
    source,
    history,
    now,
    persistence,
    readReply,
    options,
    run,
    state,
  };
}
it("records full IDs and original label input with one bound clock and an atomic attachment reply", async () => {
  const f = await fixture(),
    before = await f.state(),
    result = await f.run();
  expect(result.group.invocation).toEqual({
    id: result.group.invocation.id,
    kind: "taskspaces.rename",
    contractVersion: 3,
    input: { args: { namespaceId: "n", taskspaceId: "target" }, body: { name: "  New / label  " } },
  });
  expect(result.group.executions).toHaveLength(1);
  expect(result.group.executions[0]).toMatchObject({
    kind: "taskspaces.rename",
    parentId: null,
    executionOrd: 0,
  });
  expect(Object.values(result.group.generated)).toEqual([{ type: "clock", value: stamp }]);
  expect(result.reply).toEqual({
    id: "target",
    name: "New / label",
    path: "local/original",
    pathKind: "workspace_relative",
  });
  const after = await f.state();
  expect(after.local).toEqual(before.local);
  expect(after.rows).toEqual(
    before.rows.map((entry) =>
      entry.table === "taskspace" && entry.row.id[1] === "target"
        ? {
            ...entry,
            row: {
              ...entry.row,
              name: ["text", "New / label"],
              updated_at: ["integer", String(stamp)],
            },
          }
        : entry,
    ),
  );
  expect(f.readReply).toHaveBeenCalledOnce();
  await f.history!.verify();
});
it("retains exact timestamps for an unchanged normalized label while recording its clock", async () => {
  const f = await fixture(),
    before = await f.state(),
    result = await f.run({ body: { name: " Draft " } });
  expect(result.reply.name).toBe("Draft");
  const after = await f.state();
  expect(after.rows).toEqual(before.rows);
  expect(after.local).toEqual(before.local);
  expect(Object.values(result.group.generated)).toEqual([{ type: "clock", value: stamp }]);
  await f.history!.verify();
});
it("accepts a recorded Unix epoch clock for taskspace labels", async () => {
  const f = await fixture();
  f.now.mockReturnValue(0);
  const result = await f.run();
  expect(Object.values(result.group.generated)).toEqual([{ type: "clock", value: 0 }]);
  expect(
    (await f.state()).rows.find((row) => row.table === "taskspace" && row.row.id[1] === "target")!
      .row.updated_at,
  ).toEqual(["integer", "0"]);
  await f.history!.verify();
});
it("permits unplaced taskspaces on an existing namespace", async () => {
  const f = await fixture(),
    before = await f.state();
  const result = await f.run({ namespaceId: "other", taskspaceId: "unplaced" });
  expect(result.reply).toEqual({
    id: "unplaced",
    name: "New / label",
    path: null,
    pathKind: "workspace_relative",
  });
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
it("assembles a reply without creating local metadata for unattached taskspaces", async () => {
  const f = await fixture(),
    before = await f.state(),
    result = await f.run({ taskspaceId: "unattached" });
  expect(result.reply.path).toBeNull();
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
it.each([
  { name: "" },
  { name: "  " },
  { name: "x".repeat(NAME_MAX + 1) },
  { name: "New", path: "changed" },
  { name: "New", lastSeenAt: 123 },
  {},
])("refuses invalid body %# without reading a reply or publishing history", async (body) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ body: body as { name: string } })).rejects.toBeInstanceOf(ValidationError);
  expect(await f.state()).toEqual(before);
  expect(f.readReply).not.toHaveBeenCalled();
});
it.each([
  { namespaceId: "missing", taskspaceId: "target", message: "Namespace" },
  { namespaceId: "n", taskspaceId: "missing", message: "Taskspace" },
  { namespaceId: "n", taskspaceId: "foreign", message: "Taskspace" },
])("enforces visibility for $namespaceId/$taskspaceId", async ({ message, ...routing }) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run(routing)).rejects.toThrow(message);
  expect(await f.state()).toEqual(before);
  expect(f.readReply).not.toHaveBeenCalled();
});
it("owns routing, input and reply callbacks before its prepared operation waits", async () => {
  const f = await fixture(),
    other = await fixture(false),
    otherBefore = await other.state(),
    options = f.options();
  const execute = prepareTaskspaceLabelAction(options);
  options.body.name = "Changed";
  Object.assign(options, {
    db: other.db,
    namespaceId: "missing",
    taskspaceId: "missing",
    context: { ...value, contentMax: 0 },
    readReply: async () => {
      throw Error("Changed reader");
    },
  });
  const result = await execute();
  expect(result.reply.name).toBe("New / label");
  expect(await other.state()).toEqual(otherBefore);
  await f.history!.verify();
});
it("uses a UUIDv7 root and persists history through its bound host", async () => {
  const f = await fixture(),
    result = await f.run();
  expect(result.group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(result.reply.name).toBe("New / label");
  expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
  expect(await f.history!.marker()).toEqual([]);
  await f.history!.verify();
});
it("refuses label writes on an unbound adapter without changing shared or local rows", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(f.run()).rejects.toThrow("Taskspace label writes require an enrolled action host");
  expect(await f.state()).toEqual(before);
  expect(f.readReply).not.toHaveBeenCalled();
});
it("does not read removed recording options or let them select capture", async () => {
  const f = await fixture(),
    options = f.options();
  const getter = vi.fn(() => {
    throw Error("Removed recording option was read");
  });
  Object.defineProperty(options, "recording", { enumerable: true, get: getter });
  const result = await prepareTaskspaceLabelAction(options)();
  expect(getter).not.toHaveBeenCalled();
  expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it("requires a reply reader before action entry", async () => {
  const f = await fixture(),
    before = await f.state();
  expect(() =>
    prepareTaskspaceLabelAction({ ...f.options(), readReply: undefined as never }),
  ).toThrow("Taskspace labels require a reply reader");
  expect(await f.state()).toEqual(before);
});
it.each(["sql", "reply", "publication", "commit"])(
  "rolls back %s failure and retries with a fresh prepared operation",
  async (stage) => {
    const f = await fixture(),
      options = f.options();
    if (stage === "sql")
      await f.db.run(
        sql`CREATE TRIGGER refuse_label AFTER UPDATE ON taskspace BEGIN SELECT RAISE(ABORT,'refused label'); END`,
      );
    if (stage === "reply")
      options.readReply = vi.fn(async () => {
        throw Error("Reply read refused");
      });
    if (stage === "publication")
      f.history!.publication.run = async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed' WHERE taskspace_id='target'`);
        throw Error("Publication refused");
      };
    if (stage === "commit") {
      options.db = createDatabaseAdapter(Object.create(f.db), {
        read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
        write: (operation) =>
          withTx(f.db, async (tx) => {
            await operation(tx);
            throw Error("Commit refused");
          }),
      });
      await bindCapturedServiceFixture(options.db).initialize();
    }
    const before = await f.state();
    await expect(prepareTaskspaceLabelAction(options)()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (stage === "sql") await f.db.run(sql`DROP TRIGGER refuse_label`);
    f.history!.publication.run = undefined;
    await f.run();
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves host capture %s ValidationError identity",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = new ValidationError("Capture refused");
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(f.run()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each([false, true])(
  "preserves reply read errors (validation=%s) and rolls back local SQL",
  async (validation) => {
    const f = await fixture(),
      before = await f.state(),
      failure = validation ? new ValidationError("Reply refused") : Error("Reply refused");
    await expect(
      f.run({
        readReply: vi.fn(async (tx: Tx) => {
          await tx.run(sql`UPDATE taskspace_local SET path='changed' WHERE taskspace_id='target'`);
          throw failure;
        }),
      }),
    ).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
    await f.run();
    await f.history!.verify();
  },
);
it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER])(
  "refuses invalid clock %s before reply publication",
  async (clock) => {
    const f = await fixture(),
      before = await f.state();
    f.now.mockReturnValue(clock * 1000);
    await expect(async () => f.run()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    expect(f.readReply).not.toHaveBeenCalled();
    f.now.mockReturnValue(stamp * 1000);
    await f.run();
    await f.history!.verify();
  },
);
it("reads the committed reply inside the action transaction before capture publication", async () => {
  const f = await fixture(),
    events: string[] = [],
    options = f.options();
  options.readReply = vi.fn(async (db, shared) => {
    events.push("reply");
    expect(
      (
        await db.values(sql`SELECT name,CAST(updated_at AS TEXT) FROM taskspace WHERE id='target'`)
      )[0][1],
    ).toBe(String(stamp));
    return f.readReply(db, shared);
  });
  f.history!.publication.run = async () => {
    events.push("publish");
    expect(events).toEqual(["reply", "publish"]);
  };
  await prepareTaskspaceLabelAction(options)();
  expect(events).toEqual(["reply", "publish"]);
  await f.history!.verify();
});
it("replays the shared label with its clock while leaving destination local metadata and reply callbacks untouched", async () => {
  const origin = await fixture(),
    original = await origin.run(),
    destination = await fixture(true, "local/destination"),
    before = await destination.state();
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  destination.now.mockClear();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  const after = await destination.state();
  expect(after.rows).toEqual((await origin.state()).rows);
  expect(after.local).toEqual(before.local);
  expect(destination.readReply).not.toHaveBeenCalled();
  expect(destination.now).not.toHaveBeenCalled();
  await destination.history!.verify();
});
