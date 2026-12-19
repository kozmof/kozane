import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { NAME_MAX, ValidationError, UnavailableError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext, createDatabaseAdapter, withTx } from "@kozane/core/database";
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
import { prepareLayerAction, type LayerActionRecording } from "../layer-actions.js";
import * as service from "../../services/layers.js";

const value = createServiceContext();
const cases = [
  { kind: "layers.create", input: { args: { namespaceId: "n" }, body: { name: "  New  " } } },
  {
    kind: "layers.rename",
    input: { args: { namespaceId: "n", layerId: "draft" }, body: { name: "  Final  " } },
  },
  { kind: "layers.remove", input: { args: { namespaceId: "n", layerId: "draft" } } },
  {
    kind: "layers.reorder",
    input: { args: { namespaceId: "n" }, body: { layerIds: ["notes", "base", "draft"] } },
  },
] as const;
type Case = { kind: (typeof cases)[number]["kind"]; input: unknown };
afterEach(() => vi.restoreAllMocks());
function registry() {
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
}
async function fixture(captured = true, contiguous = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1),('op','other','Other',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('base','n','Base',0,1),('draft','n','Draft',3,0),('notes','n','Notes',4,0),('foreign','other','Other',0,1)`,
  );
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Global')`);
  await db.run(
    sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('area','scope','n',0,0,100,100)`,
  );
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray','n','Tray')`);
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached','n','scope','Attached',9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/retained','absolute',9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,inventory_id,inventory_slot,taskspace_id,created_at,updated_at) VALUES('base-card','p','base','Base',7,NULL,NULL,'attached',9007199254740993,9223372036854775807),('moving-a','p','draft','First',4,NULL,NULL,'attached',9007199254740993,9223372036854775807),('moving-b','p','draft','Stored',2,'tray',0,NULL,9007199254740993,9223372036854775807),('foreign-card','op','foreign','Foreign',7,NULL,NULL,NULL,9007199254740993,9223372036854775807)`,
  );
  await db.run(sql`INSERT INTO scope_rel VALUES('scope','moving-a'),('scope','foreign-card')`);
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair','moving-a'),('pair','base-card')`);
  if (contiguous)
    await db.run(
      sql`UPDATE layer SET position=CASE id WHEN 'draft' THEN 1 WHEN 'notes' THEN 2 ELSE position END`,
    );
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => "created-layer"),
    now = vi.fn(() => {
      throw Error("Layer writes must not allocate clocks");
    });
  const persistence = (run = "layer"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(run);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): LayerActionRecording => ({
    id: "layer-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const options = (test: Case) => ({
    db,
    context: value,
    ...test,
    recording: captured ? recording() : undefined,
  });
  const run = (test: Case) => prepareLayerAction(options(test))();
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
  const timestamps = () =>
    db
      .values(
        sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
      )
      .then((rows) => rows.map((row) => [row[0], row[1], row[2]]));
  const state = async () => ({
    rows: await captureApplicationRows(source),
    local: await local(),
    runs: history ? await history.runs() : [],
    marker: history ? await history.marker() : [],
  });
  return {
    db,
    source,
    history,
    allocate,
    now,
    persistence,
    recording,
    options,
    run,
    local,
    timestamps,
    state,
  };
}
it.each(cases)(
  "records one $kind root and preserves exact retained rows and local authorities",
  async (test) => {
    const f = await fixture(),
      before = await f.state(),
      times = await f.timestamps(),
      { result, group } = await f.run(test),
      after = await f.state();
    expect(group.invocation).toEqual({
      id: "layer-root",
      kind: test.kind,
      contractVersion: 3,
      input: test.input,
    });
    expect(group.executions).toHaveLength(1);
    expect(group.executions[0].kind).toBe(test.kind);
    expect(group.result).toEqual(result);
    expect(after.local).toEqual(before.local);
    expect(await f.timestamps()).toEqual(times);
    expect(f.now).not.toHaveBeenCalled();
    expect(after.rows.filter((row) => row.table !== "layer" && row.table !== "card")).toEqual(
      before.rows.filter((row) => row.table !== "layer" && row.table !== "card"),
    );
    if (test.kind !== "layers.remove")
      expect(after.rows.filter((row) => row.table === "card")).toEqual(
        before.rows.filter((row) => row.table === "card"),
      );
    if (test.kind === "layers.create") {
      expect(result).toEqual({ id: "created-layer", name: "New", position: 5, isDefault: false });
      expect(f.allocate).toHaveBeenCalledTimes(1);
      expect(Object.values(group.generated)).toEqual([
        { type: "entity-id", value: "created-layer" },
      ]);
    } else {
      expect(f.allocate).not.toHaveBeenCalled();
      expect(group.generated).toEqual({});
      if (test.kind === "layers.remove") {
        expect(result).toMatchObject({ ok: true, defaultLayerId: "base" });
        expect(await f.db.values(sql`SELECT id FROM layer WHERE id='draft'`)).toEqual([]);
        const moved = await f.db.values(
          sql`SELECT id,layer_id,inventory_id,inventory_slot,taskspace_id FROM card WHERE id IN ('moving-a','moving-b') ORDER BY id`,
        );
        expect(moved.map((row) => [row[0], row[1], row[2], row[3], row[4]])).toEqual([
          ["moving-a", "base", null, null, "attached"],
          ["moving-b", "base", "tray", 0, null],
        ]);
      } else expect(result).toEqual({ ok: true });
    }
    if (test.kind === "layers.rename")
      expect((await f.db.values(sql`SELECT name FROM layer WHERE id='draft'`))[0][0]).toBe("Final");
    if (test.kind === "layers.reorder")
      expect(
        (await f.db.values(sql`SELECT id FROM layer WHERE namespace_id='n' ORDER BY position`)).map(
          (row) => row[0],
        ),
      ).toEqual(["notes", "base", "draft"]);
    await f.history!.verify();
  },
);
it.each(cases)(
  "replays $kind with full IDs and original bindings without local work",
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
it.each([
  {
    kind: "layers.rename",
    input: { args: { namespaceId: "n", layerId: "draft" }, body: { name: "Draft" } },
  },
  {
    kind: "layers.reorder",
    input: { args: { namespaceId: "n" }, body: { layerIds: ["base", "draft", "notes"] } },
  },
] as const)("retains no-op $kind execution history", async (test) => {
  const f = await fixture(true, true),
    before = await f.state();
  await f.run(test);
  expect((await f.state()).rows).toEqual(before.rows);
  const effects = await f.history!.effects("layer");
  expect(effects.length).toBeGreaterThan(0);
  expect(
    effects.every((effect) => JSON.stringify(effect.before) === JSON.stringify(effect.after)),
  ).toBe(true);
  expect(f.allocate).not.toHaveBeenCalled();
  await f.history!.verify();
});
it.each(cases)(
  "owns $kind routing, nested inputs, context and hooks before invoking the prepared operation",
  async (test) => {
    const f = await fixture(),
      other = await fixture(false),
      otherBefore = await other.state(),
      input = structuredClone(test.input) as {
        args: Record<string, string>;
        body?: { name?: string; layerIds?: string[] };
      },
      recording = f.recording();
    const options = { ...f.options(test), input, recording },
      execute = prepareLayerAction(options);
    Object.assign(options, {
      db: other.db,
      kind: "layers.create",
      context: { ...value, contentMax: 0 },
      recording: undefined,
    });
    input.args.namespaceId = "other";
    if ("layerId" in input.args) input.args.layerId = "foreign";
    if (input.body) {
      if (input.body.layerIds) input.body.layerIds.reverse();
      else input.body.name = "Changed";
    }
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
    expect(await other.state()).toEqual(otherBefore);
    await f.history!.verify();
  },
);
it.each(cases)("uses a UUIDv7 root for ordinary $kind without installing history", async (test) => {
  const f = await fixture(false),
    { group, result } = await f.run(test);
  expect(group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  if (test.kind === "layers.create")
    expect((result as { id: string }).id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
it.each(["enter", "leave", "complete"] as const)(
  "requires a callable %s recording hook before preparation completes",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      options = f.options(cases[0]);
    Object.assign(options.recording!.persistence, { [hook]: undefined });
    expect(() => prepareLayerAction(options)).toThrow(
      "Layer recording requires enter, leave and complete hooks",
    );
    expect(await f.state()).toEqual(before);
    expect(f.allocate).not.toHaveBeenCalled();
  },
);
it.each(cases)("refuses guarded $kind without recording hooks", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    prepareLayerAction({ ...f.options(test), recording: undefined })(),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(cases)("rolls back SQL failure in $kind and retries with fresh bindings", async (test) => {
  const f = await fixture();
  if (test.kind === "layers.create")
    await f.db.run(
      sql`CREATE TRIGGER refuse_layer BEFORE INSERT ON layer BEGIN SELECT RAISE(ABORT,'refused layer'); END`,
    );
  else if (test.kind === "layers.remove")
    await f.db.run(
      sql`CREATE TRIGGER refuse_layer BEFORE DELETE ON layer BEGIN SELECT RAISE(ABORT,'refused layer'); END`,
    );
  else
    await f.db.run(
      sql`CREATE TRIGGER refuse_layer BEFORE UPDATE ON layer BEGIN SELECT RAISE(ABORT,'refused layer'); END`,
    );
  const before = await f.state();
  await expect(f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.db.run(sql`DROP TRIGGER refuse_layer`);
  await f.run(test);
  await f.history!.verify();
});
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
    await expect(prepareLayerAction({ ...f.options(test), recording })()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run(test);
    await f.history!.verify();
  },
);
it.each(
  (["enter", "leave", "complete"] as const).flatMap((hook) =>
    ["validation", "unique", "transient"].map((kind) => ({ hook, kind })),
  ),
)(
  "preserves $hook $kind capture error identity outside domain conflict handling",
  async ({ hook, kind }) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      original = recording.persistence[hook],
      failure =
        kind === "validation"
          ? new ValidationError("Capture refused")
          : kind === "unique"
            ? Object.assign(Error("UNIQUE constraint failed: layer.namespace_id, layer.name"), {
                code: "SQLITE_CONSTRAINT_UNIQUE",
              })
            : Object.assign(Error("Capture database is busy"), { code: "SQLITE_BUSY" });
    Object.assign(recording.persistence, {
      [hook]: async (...args: never[]) => {
        await (original as (...args: never[]) => Promise<void>)(...args);
        throw failure;
      },
    });
    await expect(prepareLayerAction({ ...f.options(cases[0]), recording })()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it("rolls back a failed entity allocation and retries with a fresh provider", async () => {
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
it.each(["handler", "hook"])(
  "retains unavailable boundary errors after %s failure",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording();
    if (stage === "hook")
      Object.assign(recording.persistence, {
        enter: async () => {
          throw undefined;
        },
      });
    let unavailable: UnavailableError | undefined;
    const db = createDatabaseAdapter(Object.create(f.db), {
      write: (operation) =>
        withTx(f.db, async (tx) => {
          try {
            return await operation(tx);
          } catch (cause) {
            unavailable = new UnavailableError("Database connection is unavailable", {
              cause: new AggregateError([cause, Error("Rollback refused")]),
            });
            throw unavailable;
          }
        }),
      read: async () => {
        throw Error("Unexpected read");
      },
    });
    const promise = prepareLayerAction({
      ...f.options(cases[0]),
      db,
      recording,
      input:
        stage === "handler"
          ? { args: { namespaceId: "n" }, body: { name: "Base" } }
          : cases[0].input,
    })();
    await expect(promise).rejects.toBeInstanceOf(UnavailableError);
    await expect(promise).rejects.toBe(unavailable);
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  { kind: "layers.create", input: { args: { namespaceId: "n" }, body: { name: " " } } },
  {
    kind: "layers.create",
    input: { args: { namespaceId: "n" }, body: { name: "x".repeat(NAME_MAX + 1) } },
  },
  { kind: "layers.create", input: { args: { namespaceId: "n" }, body: { name: "Base" } } },
  {
    kind: "layers.rename",
    input: { args: { namespaceId: "n", layerId: "draft" }, body: { name: "Base" } },
  },
  {
    kind: "layers.rename",
    input: { args: { namespaceId: "n", layerId: "foreign" }, body: { name: "Bad" } },
  },
  { kind: "layers.remove", input: { args: { namespaceId: "n", layerId: "base" } } },
  { kind: "layers.remove", input: { args: { namespaceId: "n", layerId: "foreign" } } },
  {
    kind: "layers.reorder",
    input: { args: { namespaceId: "n" }, body: { layerIds: ["base", "draft"] } },
  },
  {
    kind: "layers.reorder",
    input: { args: { namespaceId: "n" }, body: { layerIds: ["base", "base", "draft"] } },
  },
  {
    kind: "layers.reorder",
    input: { args: { namespaceId: "n" }, body: { layerIds: ["base", "draft", "foreign"] } },
  },
] as const)("retains rows and history after refused $kind input %#", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("refuses getter-bearing input and undeclared kinds before action entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    getter = vi.fn(() => "Hidden"),
    input = { args: { namespaceId: "n" }, body: {} };
  Object.defineProperty(input.body, "name", { enumerable: true, get: getter });
  expect(() => prepareLayerAction({ ...f.options(cases[0]), input })).toThrow();
  expect(getter).not.toHaveBeenCalled();
  expect(() =>
    prepareLayerAction({ ...f.options(cases[0]), kind: "system.repair" as never }),
  ).toThrow("Invalid layer action kind");
  expect(await f.state()).toEqual(before);
});
it.each(cases)(
  "routes the application $kind adapter through its captured root and returns the original service result",
  async (test) => {
    const f = await fixture(),
      recording = f.recording();
    const result =
      test.kind === "layers.create"
        ? await service.create(f.db, value, "n", test.input.body, recording)
        : test.kind === "layers.rename"
          ? await service.rename(f.db, value, "n", "draft", test.input.body, recording)
          : test.kind === "layers.remove"
            ? await service.remove(f.db, value, "n", "draft", recording)
            : await service.reorder(f.db, value, "n", test.input.body, recording);
    expect(result).toMatchObject(
      test.kind === "layers.create" ? { id: "created-layer", name: "New" } : { ok: true },
    );
    expect((await f.history!.runs()).length).toBe(1);
    await f.history!.verify();
  },
);
