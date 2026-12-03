import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { BATCH_MAX, ValidationError } from "@kozane/core";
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
import { prepareGlueAction, type GlueActionRecording } from "../glue-actions.js";
import * as service from "../../services/glues.js";

const value = createServiceContext();
const cases = [
  { kind: "glues.create", input: { args: { namespaceId: "n" }, body: { cardIds: ["c", "a"] } } },
  { kind: "glues.remove", input: { args: { namespaceId: "n" }, body: { cardIds: ["c", "a"] } } },
] as const;
type Case = { kind: (typeof cases)[number]["kind"]; input: unknown };
afterEach(() => vi.restoreAllMocks());
function registry() {
  const recover = async () => {
    throw Error("Unexpected file recovery");
  };
  return createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
}
async function fixture(captured = true) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1),('op','other','Other',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('layer','n','Base',0,1),('foreign-layer','other','Other',0,1)`,
  );
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Global')`);
  await db.run(
    sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('area','scope','n',0,0,100,100)`,
  );
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached','n','scope','Attached',9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/retained','absolute',9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO inventory(id,namespace_id,name,pos_x,pos_y) VALUES('tray','n','Tools',100,200)`,
  );
  for (const [index, id] of [
    "a",
    "b",
    "c",
    "d",
    "e",
    "free",
    "stored",
    "foreign-a",
    "foreign-b",
  ].entries()) {
    const foreign = id.startsWith("foreign");
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,width,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at) VALUES(${id},${foreign ? "op" : "p"},${foreign ? "foreign-layer" : "layer"},'Card',${index < 3 ? 180 + index * 10 : null},${index},${id === "stored" ? "tray" : null},${id === "stored" ? 0 : null},${id === "a" ? "attached" : null},${50 + index},${60 + index},9007199254740993,9223372036854775807)`,
    );
  }
  await db.run(sql`INSERT INTO scope_rel VALUES('scope','a'),('scope','foreign-a')`);
  await db.run(sql`INSERT INTO glue VALUES('pair'),('triple'),('foreign')`);
  await db.run(
    sql`INSERT INTO glue_rel VALUES('pair','a'),('pair','b'),('triple','c'),('triple','d'),('triple','e'),('foreign','foreign-a'),('foreign','foreign-b')`,
  );
  await db.run(sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES('warp','n',1,2)`);
  const history = captured ? await installCapturePrototype(source) : undefined,
    allocate = vi.fn(() => "created-glue"),
    now = vi.fn(() => {
      throw Error("Glue writes must not allocate clocks");
    });
  const persistence = (run = "glue"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(run);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): GlueActionRecording => ({
    id: "glue-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const options = (test: Case) => ({
    db,
    context: value,
    ...test,
    recording: captured ? recording() : undefined,
  });
  const run = (test: Case) => prepareGlueAction(options(test))();
  const local = async () => {
    const result: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      const columns = (await db.values(sql.raw(`PRAGMA main.table_info("${table}")`))).map((row) =>
        String(row[1]),
      );
      result[table] = (
        await db.values(
          sql`SELECT ${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(table)}`,
        )
      )
        .map((row) => row[0])
        .sort();
    }
    return result;
  };
  const state = async () => ({
    rows: await captureApplicationRows(source),
    local: await local(),
    runs: history ? await history.runs() : [],
    marker: history ? await history.marker() : [],
  });
  return { db, source, history, allocate, now, persistence, recording, options, run, local, state };
}
it.each(cases)(
  "records one $kind root and preserves exact card fields, surviving groups and local authorities",
  async (test) => {
    const f = await fixture(),
      before = await f.state(),
      { group, result } = await f.run(test),
      after = await f.state();
    expect(group.invocation).toEqual({
      id: "glue-root",
      kind: test.kind,
      contractVersion: 3,
      input: test.input,
    });
    expect(group.executions).toHaveLength(1);
    expect(group.result).toEqual(result);
    expect(after.local).toEqual(before.local);
    expect(f.now).not.toHaveBeenCalled();
    const retained = before.rows.filter(
      (row) =>
        !(row.table === "glue" && row.row.id[1] === "pair") &&
        !(row.table === "glue_rel" && ["a", "b", "c"].includes(String(row.row.card_id[1]))),
    );
    if (test.kind === "glues.create") {
      expect(result).toEqual({ glueId: "created-glue", clearedCardIds: ["b"] });
      expect(Object.values(group.generated)).toEqual([
        { type: "entity-id", value: "created-glue" },
      ]);
      expect(f.allocate).toHaveBeenCalledTimes(1);
      expect(
        after.rows.filter(
          (row) =>
            !(row.table === "glue" && row.row.id[1] === "created-glue") &&
            !(row.table === "glue_rel" && row.row.glue_id[1] === "created-glue"),
        ),
      ).toEqual(retained);
      expect(
        (
          await f.db.values(
            sql`SELECT card_id FROM glue_rel WHERE glue_id='created-glue' ORDER BY card_id`,
          )
        ).map((row) => row[0]),
      ).toEqual(["a", "c"]);
    } else {
      expect(result).toMatchObject({ ok: true });
      expect(new Set((result as { clearedCardIds: string[] }).clearedCardIds)).toEqual(
        new Set(["c", "a", "b"]),
      );
      expect(after.rows).toEqual(retained);
      expect(group.generated).toEqual({});
      expect(f.allocate).not.toHaveBeenCalled();
    }
    expect(after.rows.filter((row) => row.table === "card")).toEqual(
      before.rows.filter((row) => row.table === "card"),
    );
    await f.history!.verify();
  },
);
it.each(cases)(
  "replays $kind with full IDs and original creation bindings while preserving local evidence",
  async (test) => {
    const origin = await fixture(),
      { group } = await origin.run(test),
      target = await fixture(),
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
    expect((await target.state()).rows).toEqual((await origin.state()).rows);
    expect(await target.local()).toEqual(local);
    expect(target.allocate).not.toHaveBeenCalled();
    expect(target.now).not.toHaveBeenCalled();
    await target.history!.verify();
  },
);
it.each(cases)(
  "owns $kind card order, routing, context and capture hooks before execution",
  async (test) => {
    const f = await fixture(),
      other = await fixture(false),
      beforeOther = await other.state(),
      recording = f.recording(),
      input: {
        args: { namespaceId: string };
        body: { cardIds: string[] };
      } = { args: { ...test.input.args }, body: { cardIds: [...test.input.body.cardIds] } },
      context = { ...value },
      options = { ...f.options(test), context, input, recording },
      execute = prepareGlueAction(options);
    Object.assign(options, { db: other.db, kind: "glues.create", recording: undefined });
    context.contentMax = 0;
    input.args.namespaceId = "other";
    input.body.cardIds.reverse();
    input.body.cardIds[0] = "foreign-a";
    Object.assign(recording.persistence, {
      enter: async () => {
        throw Error("Changed enter");
      },
      complete: async () => {
        throw Error("Changed complete");
      },
    });
    const { group } = await execute();
    expect(group.invocation.input).toEqual(test.input);
    expect(group.invocation.kind).toBe(test.kind);
    expect(await other.state()).toEqual(beforeOther);
    await f.history!.verify();
  },
);
it("reads caller-controlled kind and routing once", async () => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    options = f.options(cases[0]),
    db = vi.fn().mockReturnValueOnce(f.db).mockReturnValue(other.db),
    kind = vi.fn().mockReturnValueOnce("glues.create").mockReturnValue("glues.remove"),
    input = vi.fn().mockReturnValueOnce(cases[0].input).mockReturnValue(cases[1].input);
  Object.defineProperties(options, { db: { get: db }, kind: { get: kind }, input: { get: input } });
  const { group } = await prepareGlueAction(options)();
  expect(group.invocation.kind).toBe("glues.create");
  for (const read of [db, kind, input]) expect(read).toHaveBeenCalledTimes(1);
  expect(await other.state()).toEqual(beforeOther);
  await f.history!.verify();
});
it.each(cases)(
  "uses UUIDv7 identity for ordinary $kind without installing history",
  async (test) => {
    const f = await fixture(false),
      { group, result } = await f.run(test);
    expect(group.invocation.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    if (test.kind === "glues.create")
      expect((result as { glueId: string }).glueId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
      [],
    );
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "requires complete recording before entry (%s)",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      options = f.options(cases[0]);
    Object.assign(options.recording!.persistence, { [hook]: undefined });
    expect(() => prepareGlueAction(options)).toThrow(
      "Glue recording requires enter, leave and complete hooks",
    );
    expect(await f.state()).toEqual(before);
    expect(f.allocate).not.toHaveBeenCalled();
  },
);
it.each(cases)("refuses guarded $kind without capture hooks", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(prepareGlueAction({ ...f.options(test), recording: undefined })()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(["group", "membership", "orphan"])(
  "rolls back %s SQL failure and retries with fresh bindings",
  async (stage) => {
    const f = await fixture();
    if (stage === "group")
      await f.db.run(
        sql`CREATE TRIGGER refuse_glue BEFORE INSERT ON glue BEGIN SELECT RAISE(ABORT,'refused group'); END`,
      );
    else if (stage === "membership")
      await f.db.run(
        sql`CREATE TRIGGER refuse_glue BEFORE INSERT ON glue_rel WHEN NEW.card_id='a' BEGIN SELECT RAISE(ABORT,'refused membership'); END`,
      );
    else
      await f.db.run(
        sql`CREATE TRIGGER refuse_glue BEFORE DELETE ON glue WHEN OLD.id='pair' BEGIN SELECT RAISE(ABORT,'refused orphan cleanup'); END`,
      );
    const test = stage === "orphan" ? cases[1] : cases[0],
      before = await f.state();
    await expect(f.run(test)).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.db.run(sql`DROP TRIGGER refuse_glue`);
    await f.run(test);
    await f.history!.verify();
  },
);
it.each(cases.flatMap((test) => ["publication", "commit"].map((stage) => ({ test, stage }))))(
  "rolls back $stage failure in $test.kind including local work and retries",
  async ({ test, stage }) => {
    const f = await fixture(),
      recording = f.recording(),
      complete = recording.persistence.complete;
    if (stage === "commit") {
      await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    Object.assign(recording.persistence, {
      complete: async (...args: Parameters<typeof complete>) => {
        await complete(...args);
        await args[0].run(sql`UPDATE taskspace_local SET path='changed'`);
        if (stage === "publication") throw Error("Publication refused");
        await args[0].run(sql`INSERT INTO deferred_child VALUES('missing')`);
      },
    });
    const before = await f.state();
    await expect(prepareGlueAction({ ...f.options(test), recording })()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run(test);
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors without name-conflict wording",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      original = recording.persistence[hook],
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    Object.assign(recording.persistence, {
      [hook]: async (...args: never[]) => {
        await (original as (...args: never[]) => Promise<void>)(...args);
        throw failure;
      },
    });
    await expect(
      prepareGlueAction({
        ...f.options(cases[0]),
        recording,
        input: { args: { namespaceId: "n" }, body: { cardIds: ["c", "a"], name: "Ignored" } },
      })(),
    ).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it("records no-effect removal of an ungrouped card", async () => {
  const f = await fixture(),
    before = await f.state(),
    { group, result } = await f.run({
      kind: "glues.remove",
      input: { args: { namespaceId: "n" }, body: { cardIds: ["free"] } },
    });
  expect(result).toEqual({ ok: true, clearedCardIds: ["free"] });
  expect(group.executions).toHaveLength(1);
  expect((await f.state()).rows).toEqual(before.rows);
  expect(await f.history!.effects("glue")).toEqual([]);
  expect(f.allocate).not.toHaveBeenCalled();
  await f.history!.verify();
});
it("replaces a whole selected group with a new bound identity", async () => {
  const f = await fixture(),
    before = await f.state(),
    { result } = await f.run({
      kind: "glues.create",
      input: { args: { namespaceId: "n" }, body: { cardIds: ["b", "a"] } },
    });
  expect(result).toEqual({ glueId: "created-glue", clearedCardIds: [] });
  expect(await f.db.values(sql`SELECT id FROM glue WHERE id='pair'`)).toEqual([]);
  expect(
    (
      await f.db.values(
        sql`SELECT card_id FROM glue_rel WHERE glue_id='created-glue' ORDER BY card_id`,
      )
    ).map((row) => row[0]),
  ).toEqual(["a", "b"]);
  expect((await f.state()).rows.filter((row) => row.table === "card")).toEqual(
    before.rows.filter((row) => row.table === "card"),
  );
  await f.history!.verify();
});
it("permits removal for a stored ungrouped card while leaving its storage untouched", async () => {
  const f = await fixture(),
    before = await f.state(),
    { result } = await f.run({
      kind: "glues.remove",
      input: { args: { namespaceId: "n" }, body: { cardIds: ["stored"] } },
    });
  expect(result).toEqual({ ok: true, clearedCardIds: ["stored"] });
  expect((await f.state()).rows).toEqual(before.rows);
  await f.history!.verify();
});
it("rolls back failed identity allocation after earlier group removals and retries", async () => {
  const f = await fixture(),
    before = await f.state(),
    failure = Error("Allocation refused");
  f.allocate.mockImplementationOnce(() => {
    throw failure;
  });
  await expect(f.run(cases[0])).rejects.toBe(failure);
  expect(await f.state()).toEqual(before);
  await f.run(cases[0]);
  await f.history!.verify();
});
it.each([
  { kind: "glues.create", input: { args: { namespaceId: "n" }, body: { cardIds: [] } } },
  { kind: "glues.create", input: { args: { namespaceId: "n" }, body: { cardIds: ["a"] } } },
  { kind: "glues.create", input: { args: { namespaceId: "n" }, body: { cardIds: ["a", "a"] } } },
  {
    kind: "glues.create",
    input: { args: { namespaceId: "n" }, body: { cardIds: ["a", "missing"] } },
  },
  {
    kind: "glues.create",
    input: { args: { namespaceId: "n" }, body: { cardIds: ["a", "foreign-a"] } },
  },
  {
    kind: "glues.create",
    input: { args: { namespaceId: "n" }, body: { cardIds: ["a", "stored"] } },
  },
  { kind: "glues.remove", input: { args: { namespaceId: "n" }, body: { cardIds: [] } } },
  { kind: "glues.remove", input: { args: { namespaceId: "n" }, body: { cardIds: ["a", "a"] } } },
  { kind: "glues.remove", input: { args: { namespaceId: "n" }, body: { cardIds: ["foreign-a"] } } },
  { kind: "glues.remove", input: { args: { namespaceId: "n" }, body: { cardIds: ["missing"] } } },
  ...(["glues.create", "glues.remove"] as const).map((kind) => ({
    kind,
    input: {
      args: { namespaceId: "n" },
      body: { cardIds: Array.from({ length: BATCH_MAX + 1 }, (_, index) => `card-${index}`) },
    },
  })),
] as const)("retains rows and history after refused $kind input %#", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("rejects accessor-bearing arrays and other resource kinds before action entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    getter = vi.fn(() => "a"),
    cardIds = ["c", "a"];
  Object.defineProperty(cardIds, "0", { get: getter, enumerable: true });
  expect(() =>
    prepareGlueAction({
      ...f.options(cases[0]),
      input: { args: { namespaceId: "n" }, body: { cardIds } },
    }),
  ).toThrow(ValidationError);
  expect(getter).not.toHaveBeenCalled();
  expect(() =>
    prepareGlueAction({ ...f.options(cases[0]), kind: "cards.create" as never }),
  ).toThrow("Invalid glue action kind");
  expect(await f.state()).toEqual(before);
});
it.each(cases)(
  "routes the application $kind adapter through captured execution and returns the existing reply",
  async (test) => {
    const f = await fixture(),
      recording = f.recording(),
      result =
        test.kind === "glues.create"
          ? await service.create(f.db, value, "n", test.input.body, recording)
          : await service.remove(f.db, value, "n", test.input.body, recording);
    expect(result).toMatchObject(
      test.kind === "glues.create"
        ? { glueId: "created-glue", clearedCardIds: ["b"] }
        : { ok: true },
    );
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  },
);
