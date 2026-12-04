import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { NAME_MAX, ValidationError } from "@kozane/core";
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
import { prepareTaskspaceAction, type TaskspaceActionRecording } from "../taskspace-actions.js";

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
  const recording = (): TaskspaceActionRecording => ({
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
import * as service from "../../services/taskspaces.js";
const cases = [
  {
    kind: "taskspaces.create",
    input: { args: { namespaceId: "n" }, body: { name: " New / label ", scopeId: "scope" } },
    clock: true,
    entity: true,
  },
  {
    kind: "taskspaces.rename",
    input: { args: { namespaceId: "n", taskspaceId: "target" }, body: { name: " New / label " } },
    clock: true,
    entity: false,
  },
  {
    kind: "taskspaces.remove",
    input: { args: { namespaceId: "n", taskspaceId: "target" } },
    clock: false,
    entity: false,
  },
] as const;
it.each(cases)(
  "records and replays shared $kind while retaining local authorities",
  async (test) => {
    const f = await fixture(),
      before = await f.state();
    const { result, group } = await prepareTaskspaceAction({
      db: f.db,
      context: value,
      kind: test.kind,
      input: test.input,
      recording: f.recording(),
    })();
    expect(group.invocation).toEqual({
      id: "label-root",
      kind: test.kind,
      contractVersion: 3,
      input: test.input,
    });
    expect(group.executions).toHaveLength(1);
    expect(f.now).toHaveBeenCalledTimes(test.clock ? 1 : 0);
    expect(f.allocate).toHaveBeenCalledTimes(test.entity ? 1 : 0);
    const after = await f.state();
    expect(after.local).toEqual(before.local);
    if (test.kind === "taskspaces.create") {
      expect(result).toEqual({
        id: "new-taskspace",
        namespaceId: "n",
        scopeId: "scope",
        name: "New / label",
        createdAt: new Date(stamp * 1000),
        updatedAt: new Date(stamp * 1000),
      });
      expect(
        after.rows.filter(
          (row) => !(row.table === "taskspace" && row.row.id[1] === "new-taskspace"),
        ),
      ).toEqual(before.rows);
      expect(
        after.rows.find((row) => row.table === "taskspace" && row.row.id[1] === "new-taskspace")!
          .row,
      ).toMatchObject({
        created_at: ["integer", String(stamp)],
        updated_at: ["integer", String(stamp)],
      });
    } else if (test.kind === "taskspaces.rename") {
      expect(result).toMatchObject({
        id: "target",
        name: "New / label",
        updatedAt: new Date(stamp * 1000),
      });
      expect(after.rows).toEqual(
        before.rows.map((row) =>
          row.table === "taskspace" && row.row.id[1] === "target"
            ? {
                ...row,
                row: {
                  ...row.row,
                  name: ["text", "New / label"],
                  updated_at: ["integer", String(stamp)],
                },
              }
            : row,
        ),
      );
    } else {
      expect(result).toEqual({ ok: true });
      expect(after.rows).toEqual(
        before.rows
          .filter((row) => !(row.table === "taskspace" && row.row.id[1] === "target"))
          .map((row) =>
            row.table === "card" && row.row.taskspace_id[1] === "target"
              ? { ...row, row: { ...row.row, taskspace_id: ["null"] } }
              : row,
          ),
      );
    }
    const target = await fixture(true, "destination/kept"),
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
    expect((await target.state()).rows).toEqual(after.rows);
    expect(await target.local()).toEqual(targetLocal);
    expect(target.allocate).not.toHaveBeenCalled();
    expect(target.now).not.toHaveBeenCalled();
    await f.history!.verify();
    await target.history!.verify();
  },
);
it.each(cases)("records the outer $kind service", async (test) => {
  const f = await fixture(),
    recording = f.recording();
  const result =
    test.kind === "taskspaces.create"
      ? await service.create(f.db, value, "n", test.input.body, recording)
      : test.kind === "taskspaces.rename"
        ? await service.rename(f.db, value, "n", "target", test.input.body, recording)
        : await service.remove(f.db, value, "n", "target", recording);
  expect(result).toBeDefined();
  const runs = await f.history!.runs();
  expect(runs).toHaveLength(1);
  expect(JSON.parse(runs[0].invocation!)).toMatchObject({ kind: test.kind, input: test.input });
  await f.history!.verify();
});
it.each(
  cases.flatMap((test) =>
    ["sql", "enter", "leave", "publication", "commit"].map((stage) => ({ ...test, stage })),
  ),
)("rolls back $kind after $stage and permits a fresh attempt", async (test) => {
  const f = await fixture(),
    before = await f.state(),
    recording = f.recording(),
    failure = Error("SQLITE_CONSTRAINT: refused taskspace");
  if (test.stage === "sql")
    await f.db.run(
      sql.raw(
        `CREATE TRIGGER refuse_taskspace BEFORE ${test.kind === "taskspaces.create" ? "INSERT" : test.kind === "taskspaces.rename" ? "UPDATE" : "DELETE"} ON taskspace BEGIN SELECT RAISE(ABORT,'refused'); END`,
      ),
    );
  if (test.stage === "commit") {
    await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
    await f.db.run(
      sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
    );
  }
  for (const key of ["enter", "leave", "complete"] as const) {
    const original = recording.persistence[key];
    Object.assign(recording.persistence, {
      [key]: async (...args: Parameters<typeof original>) => {
        await (original as (...args: unknown[]) => Promise<void>)(...args);
        if (test.stage === (key === "complete" ? "publication" : key)) throw failure;
        if (test.stage === "commit" && key === "complete")
          await args[0].run(sql`INSERT INTO deferred_child VALUES('absent')`);
      },
    });
  }
  const options = { db: f.db, context: value, kind: test.kind, input: test.input };
  if (["enter", "leave", "publication"].includes(test.stage))
    await expect(prepareTaskspaceAction({ ...options, recording })()).rejects.toBe(failure);
  else await expect(prepareTaskspaceAction({ ...options, recording })()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  if (test.stage === "sql") await f.db.run(sql`DROP TRIGGER refuse_taskspace`);
  await prepareTaskspaceAction({ ...options, recording: f.recording() })();
  await f.history!.verify();
});
it.each(["taskspaces.rename", "taskspaces.remove"] as const)(
  "allows an unplaced taskspace through %s without attaching paths",
  async (kind) => {
    const f = await fixture(),
      before = await f.local();
    await prepareTaskspaceAction({
      db: f.db,
      context: value,
      kind,
      input: {
        args: { namespaceId: "n", taskspaceId: "unplaced" },
        ...(kind === "taskspaces.rename" ? { body: { name: "Unplaced edited" } } : {}),
      },
      recording: f.recording(),
    })();
    expect(await f.local()).toEqual(before);
    await f.history!.verify();
  },
);
it.each(cases)("owns the original request before $kind entry", async (test) => {
  const f = await fixture(),
    input = structuredClone(test.input) as {
      args: { namespaceId: string };
      body?: { name: string };
    },
    options = { db: f.db, context: value, kind: test.kind, input, recording: f.recording() };
  const execute = prepareTaskspaceAction(options);
  input.args.namespaceId = "missing";
  if (input.body) input.body.name = "Changed";
  options.kind = "taskspaces.invalid" as never;
  options.db = (await fixture(false)).db;
  await execute();
  await f.history!.verify();
});
it.each(cases)("rejects a missing namespace for $kind atomically", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    prepareTaskspaceAction({
      db: f.db,
      context: value,
      kind: test.kind,
      input: { ...test.input, args: { ...test.input.args, namespaceId: "missing" } },
      recording: f.recording(),
    })(),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(["taskspaces.rename", "taskspaces.remove"] as const)(
  "rejects foreign ownership for %s",
  async (kind) => {
    const f = await fixture(),
      before = await f.state();
    await expect(
      prepareTaskspaceAction({
        db: f.db,
        context: value,
        kind,
        input: {
          args: { namespaceId: "n", taskspaceId: "foreign" },
          ...(kind === "taskspaces.rename" ? { body: { name: "Edited" } } : {}),
        },
        recording: f.recording(),
      })(),
    ).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  },
);
it.each([0, 8640000000001])("handles taskspace clock %s without partial work", async (clock) => {
  const f = await fixture(),
    before = await f.state();
  f.now.mockReturnValue(clock);
  const execute = prepareTaskspaceAction({
    db: f.db,
    context: value,
    kind: "taskspaces.create",
    input: cases[0].input,
    recording: f.recording(),
  });
  if (clock === 0) {
    await execute();
    expect(
      (
        await f.db.values(sql`SELECT created_at,updated_at FROM taskspace WHERE id='new-taskspace'`)
      )[0][0],
    ).toBe(0);
    await f.history!.verify();
  } else {
    await expect(execute()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  }
});
it("rejects input accessors and incomplete recording before action entry", async () => {
  const f = await fixture(),
    getter = vi.fn(() => "Hidden"),
    input = { args: { namespaceId: "n" }, body: { scopeId: "scope" } };
  Object.defineProperty(input.body, "name", { enumerable: true, get: getter });
  expect(() =>
    prepareTaskspaceAction({ db: f.db, context: value, kind: "taskspaces.create", input }),
  ).toThrow(ValidationError);
  expect(getter).not.toHaveBeenCalled();
  expect(() =>
    prepareTaskspaceAction({
      db: f.db,
      context: value,
      kind: "taskspaces.create",
      input: cases[0].input,
      recording: { ...f.recording(), persistence: {} } as never,
    }),
  ).toThrow("enter, leave and complete");
});
it.each([
  { name: " ", scopeId: "scope" },
  { name: "x".repeat(NAME_MAX + 1), scopeId: "scope" },
  { name: "Draft", scopeId: "missing" },
  { name: "Draft", scopeId: "scope", path: "remote/attachment" },
])("rejects invalid creation input $name before publishing", async (body) => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    prepareTaskspaceAction({
      db: f.db,
      context: value,
      kind: "taskspaces.create",
      input: { args: { namespaceId: "n" }, body },
      recording: f.recording(),
    })(),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("records unchanged text without changing its stored timestamp", async () => {
  const f = await fixture(),
    before = await f.state(),
    { group } = await prepareTaskspaceAction({
      db: f.db,
      context: value,
      kind: "taskspaces.rename",
      input: { args: { namespaceId: "n", taskspaceId: "target" }, body: { name: " Draft " } },
      recording: f.recording(),
    })();
  expect((await f.state()).rows).toEqual(before.rows);
  expect(f.now).toHaveBeenCalledTimes(1);
  expect(group.executions).toHaveLength(1);
  await f.history!.verify();
});
it("uses ordinary in-memory groups for the complete database-only lifecycle", async () => {
  const f = await fixture(false),
    before = await f.local(),
    created = await service.create(f.db, value, "n", { name: "New", scopeId: "scope" });
  expect(created.id).toMatch(/^[0-9a-f-]{14}7/);
  expect(created.createdAt).toEqual(created.updatedAt);
  expect(await service.rename(f.db, value, "n", created.id, { name: "Edited" })).toMatchObject({
    id: created.id,
    name: "Edited",
  });
  expect(await service.remove(f.db, value, "n", created.id)).toEqual({ ok: true });
  expect(await f.local()).toEqual(before);
});
it("rejects filesystem kinds through the shared taskspace helper", async () => {
  const f = await fixture(),
    before = await f.state();
  expect(() =>
    prepareTaskspaceAction({
      db: f.db,
      context: value,
      kind: "taskspaces.createFile" as never,
      input: {},
    }),
  ).toThrow("Invalid taskspace action kind");
  expect(await f.state()).toEqual(before);
});
