import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  withActionReplayTransaction,
  runActionGroup,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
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
import { prepareWarpAction } from "../warp-actions.js";
import * as service from "../../services/warps.js";

const value = createServiceContext({ canvasWidth: 12000, canvasHeight: 9000 });
const cases = [
  {
    kind: "warps.create",
    input: { args: { namespaceId: "n" }, body: { posX: 12345.6, posY: -40.6 } },
  },
  {
    kind: "warps.update",
    input: { args: { namespaceId: "n", warpId: "warp" }, body: { posX: 9000.4, posY: 7000.6 } },
  },
  { kind: "warps.remove", input: { args: { namespaceId: "n", warpId: "warp" } } },
] as const;
type Case = { kind: (typeof cases)[number]["kind"]; input: unknown };
afterEach(() => vi.restoreAllMocks());
async function expectSqlRefusal(attempt: Promise<unknown>, message: string) {
  const failure = await attempt.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  expect(failure).toBeInstanceOf(Error);
  const messages: string[] = [];
  const seen = new Set<unknown>();
  for (let cause = failure; cause instanceof Error && !seen.has(cause); ) {
    seen.add(cause);
    messages.push(cause.message);
    cause = "cause" in cause ? cause.cause : undefined;
  }
  expect(messages.join("\n")).toContain(message);
  return failure as Error;
}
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
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray','n','Tray')`);
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached','n','scope','Attached',9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/retained','absolute',9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at) VALUES('card','p','layer','Stored',4,'tray',0,'attached',30,40,9007199254740993,9223372036854775807),('foreign-card','op','foreign-layer','Foreign',7,NULL,NULL,NULL,70,80,9007199254740993,9223372036854775807)`,
  );
  await db.run(sql`INSERT INTO scope_rel VALUES('scope','card'),('scope','foreign-card')`);
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair','card'),('pair','foreign-card')`);
  await db.run(
    sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES('warp','n',240,480),('retained','n',1,2),('foreign','other',100,200)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "warp-replay") => history!.persistence(id);
  const options = (test: Case) => ({
    db,
    context: value,
    ...test,
  });
  const run = (test: Case) => prepareWarpAction(options(test))();
  const local = async () => {
    const result: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      // Capture advances materialization. Full rollback snapshots retain these rows.
      if (["action_workspace_run_context", "action_workspace_selection"].includes(table)) continue;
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
    writer: await captureHistoryWriterState(source),
    marker: history ? await history.marker() : [],
  });
  return { db, source, history, persistence, options, run, local, state };
}
it.each(cases)(
  "records one $kind root with original positions and preserves every other shared and local value",
  async (test) => {
    const f = await fixture(),
      before = await f.state(),
      { group, result } = await f.run(test),
      after = await f.state();
    expect(group.invocation).toEqual({
      id: group.invocation.id,
      kind: test.kind,
      contractVersion: 3,
      input: test.input,
    });
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    expect(group.executions).toHaveLength(1);
    expect(group.result).toEqual(result);
    expect(after.local).toEqual(before.local);
    expect(after.rows.filter((row) => row.table !== "warp")).toEqual(
      before.rows.filter((row) => row.table !== "warp"),
    );
    if (test.kind === "warps.create") {
      const created = result as { id: string };
      expect(created.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(result).toEqual({ id: created.id, namespaceId: "n", posX: 12000, posY: 0 });
      expect(Object.values(group.generated)).toEqual([{ type: "entity-id", value: created.id }]);
      expect(
        after.rows.filter((row) => !(row.table === "warp" && row.row.id[1] === created.id)),
      ).toEqual(before.rows);
    } else if (test.kind === "warps.update") {
      expect(result).toEqual({ id: "warp", namespaceId: "n", posX: 9000, posY: 7001 });
      expect(after.rows).toEqual(
        before.rows.map((row) =>
          row.table === "warp" && row.row.id[1] === "warp"
            ? {
                ...row,
                row: { ...row.row, pos_x: ["integer", "9000"], pos_y: ["integer", "7001"] },
              }
            : row,
        ),
      );
    } else {
      expect(result).toEqual({ ok: true });
      expect(after.rows).toEqual(
        before.rows.filter((row) => !(row.table === "warp" && row.row.id[1] === "warp")),
      );
    }
    if (test.kind !== "warps.create") {
      expect(group.generated).toEqual({});
    }
    await f.history!.verify();
  },
);
it.each(cases)(
  "replays $kind with full IDs and original bindings without local mutations",
  async (test) => {
    const origin = await fixture(),
      { group } = await origin.run(test),
      target = await fixture(),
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
    expect((await target.state()).rows).toEqual((await origin.state()).rows);
    expect(await target.local()).toEqual(local);
    await target.history!.verify();
  },
);
it("keeps version 3 destination-context clamping during replay without rewriting the input", async () => {
  const origin = await fixture(),
    { group } = await origin.run(cases[1]),
    target = await fixture(),
    context = createServiceContext({ canvasWidth: 5600, canvasHeight: 4000 });
  const replay = await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value: context }),
      ...target.persistence("replay"),
    }),
  );
  expect(replay.invocation.input).toEqual(cases[1].input);
  expect(replay.result).toEqual({ id: "warp", namespaceId: "n", posX: 5600, posY: 4000 });
  await target.history!.verify();
});
it.each(cases)("owns $kind routing, original input and limits before execution", async (test) => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    input = structuredClone(test.input) as {
      args: Record<string, string>;
      body?: { posX: number; posY: number };
    },
    context = { ...value };
  const options = { ...f.options(test), input, context },
    execute = prepareWarpAction(options);
  Object.assign(options, { db: other.db, kind: "warps.create" });
  context.canvasWidth = 5600;
  context.canvasHeight = 4000;
  input.args.namespaceId = "other";
  if (input.args.warpId) input.args.warpId = "foreign";
  if (input.body) {
    input.body.posX = 10;
    input.body.posY = 20;
  }
  const { group, result } = await execute();
  expect(group.invocation.input).toEqual(test.input);
  expect(group.invocation.kind).toBe(test.kind);
  if (test.kind === "warps.create") expect(result).toMatchObject({ posX: 12000, posY: 0 });
  if (test.kind === "warps.update") expect(result).toMatchObject({ posX: 9000, posY: 7001 });
  expect(await other.state()).toEqual(beforeOther);
  await f.history!.verify();
});
it("reads caller-controlled kind and routing once", async () => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    options = f.options(cases[0]),
    db = vi.fn().mockReturnValueOnce(f.db).mockReturnValue(other.db),
    kind = vi.fn().mockReturnValueOnce("warps.create").mockReturnValue("warps.remove"),
    input = vi.fn().mockReturnValueOnce(cases[0].input).mockReturnValue(cases[2].input);
  Object.defineProperties(options, { db: { get: db }, kind: { get: kind }, input: { get: input } });
  const { group } = await prepareWarpAction(options)();
  expect(group.invocation.kind).toBe("warps.create");
  for (const read of [db, kind, input]) expect(read).toHaveBeenCalledTimes(1);
  expect(await other.state()).toEqual(beforeOther);
  await f.history!.verify();
});
it.each(cases)("uses UUIDv7 identity with mandatory host capture for $kind", async (test) => {
  const f = await fixture(),
    { group, result } = await f.run(test);
  expect(group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  if (test.kind === "warps.create")
    expect((result as { id: string }).id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it.each(cases)(
  "refuses $kind without a host before changing shared or local rows",
  async (test) => {
    const f = await fixture(false),
      before = await f.state();
    await expect(prepareWarpAction(f.options(test))()).rejects.toThrow(
      "Managed service writes require an enrolled action host",
    );
    expect(await f.state()).toEqual(before);
  },
);
it("ignores the removed recording option and uses host capture", async () => {
  const f = await fixture(),
    options = f.options(cases[0]),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  Object.defineProperty(options, "recording", { get: getter });
  const { group } = await prepareWarpAction(options)();
  expect(getter).not.toHaveBeenCalled();
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it.each(cases)("rolls back SQL failure in $kind and retries with fresh bindings", async (test) => {
  const f = await fixture();
  f.history!.after.enter = async (tx) => {
    const operation =
      test.kind === "warps.create" ? "INSERT" : test.kind === "warps.remove" ? "DELETE" : "UPDATE";
    await tx.run(
      sql.raw(
        `CREATE TRIGGER refuse_warp BEFORE ${operation} ON warp BEGIN SELECT RAISE(ABORT,'refused warp'); END`,
      ),
    );
  };
  const before = await f.state();
  await expectSqlRefusal(f.run(test), "refused warp");
  expect(await f.state()).toEqual(before);
  f.history!.after.enter = undefined;
  await f.run(test);
  await f.history!.verify();
});
it.each(cases.flatMap((test) => ["publication", "commit"].map((stage) => ({ test, stage }))))(
  "rolls back $stage failure in $test.kind including local work and retries",
  async ({ test, stage }) => {
    const f = await fixture(),
      options = f.options(test);
    if (stage === "publication")
      f.history!.publication.run = async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed'`);
        throw Error("Publication refused");
      };
    else {
      options.db = createDatabaseAdapter(Object.create(f.db), {
        read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
        write: (operation) =>
          withTx(f.db, async (tx) => {
            await operation(tx);
            await tx.run(sql`UPDATE taskspace_local SET path='changed'`);
            throw Error("Commit refused");
          }),
      });
      bindCapturedServiceFixture(options.db);
    }
    const before = await f.state();
    await expect(prepareWarpAction(options)()).rejects.toThrow(
      stage === "publication" ? "Publication refused" : "Commit refused",
    );
    expect(await f.state()).toEqual(before);
    f.history!.publication.run = undefined;
    await f.run(test);
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors without assigning name-conflict wording",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(
      prepareWarpAction({
        ...f.options(cases[0]),
        input: { args: { namespaceId: "n" }, body: { posX: 10, posY: 20, name: "Ignored" } },
      })(),
    ).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it("records no-change position updates without altering final rows", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run({
    kind: "warps.update",
    input: { args: { namespaceId: "n", warpId: "warp" }, body: { posX: 240, posY: 480 } },
  });
  expect((await f.state()).rows).toEqual(before.rows);
  const history = await readActionHistoryRoot(f.db, group.invocation.id);
  const effects = history!.effectSets.flatMap((set) => set.effects);
  expect(effects.length).toBeGreaterThan(0);
  expect(
    effects.every((effect) => JSON.stringify(effect.before) === JSON.stringify(effect.after)),
  ).toBe(true);
  await f.history!.verify();
});
it("rolls back allocation errors and retries with a fresh provider", async () => {
  const f = await fixture(),
    before = await f.state(),
    failure = Error("Allocation refused");
  await expect(
    runActionGroup({
      db: f.db,
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: "portable-warp-root",
        kind: "warps.create",
        contractVersion: 3,
        input: cases[0].input,
      },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw failure;
        },
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence("portable-warp-set"),
    }),
  ).rejects.toBe(failure);
  expect(await f.state()).toEqual(before);
  await f.run(cases[0]);
  await f.history!.verify();
});
it("does not turn a warp ID collision into a named-resource conflict", async () => {
  const f = await fixture(),
    before = await f.state();
  f.history!.after.enter = async (tx) => {
    await tx.run(
      sql`CREATE TRIGGER collide_warp BEFORE INSERT ON warp WHEN NEW.id<>'warp' BEGIN INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES('warp','n',0,0); END`,
    );
  };
  const failure = await expectSqlRefusal(
    prepareWarpAction({
      ...f.options(cases[0]),
      input: { args: { namespaceId: "n" }, body: { posX: 10, posY: 20, name: "Ignored" } },
    })(),
    "UNIQUE constraint failed: warp.id",
  );
  expect(failure).toBeInstanceOf(Error);
  expect(failure.message).not.toBe('A warp named "Ignored" already exists');
  expect(await f.state()).toEqual(before);
});
it.each([
  { kind: "warps.create", input: { args: { namespaceId: "n" }, body: { posX: 10 } } },
  { kind: "warps.create", input: { args: { namespaceId: "n" }, body: { posX: "10", posY: 20 } } },
  { kind: "warps.create", input: { args: { namespaceId: "n" }, body: { posX: NaN, posY: 20 } } },
  {
    kind: "warps.create",
    input: { args: { namespaceId: "n" }, body: { posX: 10, posY: Infinity } },
  },
  {
    kind: "warps.create",
    input: { args: { namespaceId: "missing" }, body: { posX: 10, posY: 20 } },
  },
  {
    kind: "warps.update",
    input: { args: { namespaceId: "n", warpId: "warp" }, body: { posX: null, posY: 20 } },
  },
  {
    kind: "warps.update",
    input: { args: { namespaceId: "n", warpId: "foreign" }, body: { posX: 10, posY: 20 } },
  },
  {
    kind: "warps.update",
    input: { args: { namespaceId: "n", warpId: "missing" }, body: { posX: 10, posY: 20 } },
  },
  { kind: "warps.remove", input: { args: { namespaceId: "n", warpId: "foreign" } } },
  { kind: "warps.remove", input: { args: { namespaceId: "n", warpId: "missing" } } },
] as const)("retains rows and history after refused $kind input %#", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("rejects accessors and other resource kinds before action entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    getter = vi.fn(() => 10),
    input = { args: { namespaceId: "n" }, body: { posY: 20 } };
  Object.defineProperty(input.body, "posX", { enumerable: true, get: getter });
  expect(() => prepareWarpAction({ ...f.options(cases[0]), input })).toThrow(ValidationError);
  expect(getter).not.toHaveBeenCalled();
  expect(() =>
    prepareWarpAction({ ...f.options(cases[0]), kind: "layers.create" as never }),
  ).toThrow("Invalid warp action kind");
  expect(await f.state()).toEqual(before);
});
it.each(cases)(
  "routes the application $kind adapter through captured execution and returns the stored reply",
  async (test) => {
    const f = await fixture();
    const result =
      test.kind === "warps.create"
        ? await service.create(f.db, value, "n", test.input.body)
        : test.kind === "warps.update"
          ? await service.update(f.db, value, "n", "warp", test.input.body)
          : await service.remove(f.db, value, "n", "warp");
    expect(result).toEqual(
      test.kind === "warps.create"
        ? { id: expect.any(String), namespaceId: "n", posX: 12000, posY: 0 }
        : test.kind === "warps.update"
          ? { id: "warp", namespaceId: "n", posX: 9000, posY: 7001 }
          : { ok: true },
    );
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
