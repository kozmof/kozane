import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { INVENTORY_SLOT_MAX, NAME_MAX, ValidationError } from "@kozane/core";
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
import { prepareInventoryAction } from "../inventory-actions.js";
import * as service from "../../services/inventories.js";

const value = createServiceContext({ canvasWidth: 12000, canvasHeight: 9000 });
const cases = [
  {
    kind: "inventories.create",
    input: { args: { namespaceId: "n" }, body: { name: " Tools ", posX: 12345.6, posY: -40.6 } },
  },
  {
    kind: "inventories.update",
    input: {
      args: { namespaceId: "n", inventoryId: "tray" },
      body: { name: " Later ", posX: 9000.4, posY: 7000.6 },
    },
  },
  { kind: "inventories.remove", input: { args: { namespaceId: "n", inventoryId: "tray" } } },
  {
    kind: "inventories.stow",
    input: {
      args: { namespaceId: "n", inventoryId: "tray" },
      body: { cardIds: ["incoming", "external"], slot: 3 },
    },
  },
  {
    kind: "inventories.take",
    input: {
      args: { namespaceId: "n" },
      body: { cards: [{ cardId: "stored-a", posX: 12345.6, posY: -40.6 }, { cardId: "stored-b" }] },
    },
  },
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
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached','n','scope','Attached',9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/retained','absolute',9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO inventory(id,namespace_id,name,pos_x,pos_y) VALUES('tray','n','Tools',100,200),('source','n','Other',30,40),('foreign-tray','other','Foreign',70,80)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at) VALUES('incoming','p','layer','c',4,NULL,NULL,'attached',50,60,9007199254740993,9223372036854775807),('sibling','p','layer','c',5,NULL,NULL,NULL,70,80,9007199254740993,9223372036854775807),('stored-a','p','layer','c',2,'tray',0,'attached',10,20,9007199254740993,9223372036854775807),('stored-b','p','layer','c',3,'tray',1,NULL,30,40,9007199254740993,9223372036854775807),('external','p','layer','c',6,'source',0,NULL,90,100,9007199254740993,9223372036854775807),('foreign-card','op','foreign-layer','c',7,'foreign-tray',0,NULL,110,120,9007199254740993,9223372036854775807)`,
  );
  await db.run(sql`INSERT INTO scope_rel VALUES('scope','incoming'),('scope','foreign-card')`);
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair','incoming'),('pair','sibling')`);
  await db.run(sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES('warp','n',1,2)`);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "inventory-replay") => history!.persistence(id);
  const options = (test: Case) => ({
    db,
    context: value,
    ...test,
  });
  const run = (test: Case) => prepareInventoryAction(options(test))();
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
  "records one $kind root and preserves exact retained card fields and local authorities",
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
    if (test.kind === "inventories.create") {
      const created = result as { id: string };
      expect(created.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(result).toEqual({
        id: created.id,
        namespaceId: "n",
        name: "Tools",
        posX: 12000,
        posY: 0,
      });
      expect(Object.values(group.generated)).toEqual([{ type: "entity-id", value: created.id }]);
      expect(
        after.rows.filter((row) => !(row.table === "inventory" && row.row.id[1] === created.id)),
      ).toEqual(before.rows);
    } else if (test.kind === "inventories.update") {
      expect(result).toEqual({
        id: "tray",
        namespaceId: "n",
        name: "Later",
        posX: 9000,
        posY: 7001,
      });
      expect(after.rows).toEqual(
        before.rows.map((row) =>
          row.table === "inventory" && row.row.id[1] === "tray"
            ? {
                ...row,
                row: {
                  ...row.row,
                  name: ["text", "Later"],
                  pos_x: ["integer", "9000"],
                  pos_y: ["integer", "7001"],
                },
              }
            : row,
        ),
      );
    } else if (test.kind === "inventories.remove") {
      expect([...(result as { releasedCardIds: string[] }).releasedCardIds].sort()).toEqual([
        "stored-a",
        "stored-b",
      ]);
      expect(after.rows).toEqual(
        before.rows
          .filter((row) => !(row.table === "inventory" && row.row.id[1] === "tray"))
          .map((row) =>
            row.table === "card" && row.row.inventory_id[1] === "tray"
              ? { ...row, row: { ...row.row, inventory_id: ["null"], inventory_slot: ["null"] } }
              : row,
          ),
      );
    } else if (test.kind === "inventories.stow") {
      const reply = result as { placements: unknown[]; clearedCardIds: string[] };
      expect(reply.placements).toEqual([
        { cardId: "incoming", inventoryId: "tray", slot: 3 },
        { cardId: "external", inventoryId: "tray", slot: 4 },
      ]);
      expect(new Set(reply.clearedCardIds)).toEqual(new Set(["incoming", "external", "sibling"]));
      expect(after.rows).toEqual(
        before.rows
          .filter((row) => row.table !== "glue" && row.table !== "glue_rel")
          .map((row) =>
            row.table === "card" && ["incoming", "external"].includes(String(row.row.id[1]))
              ? {
                  ...row,
                  row: {
                    ...row.row,
                    inventory_id: ["text", "tray"],
                    inventory_slot: ["integer", row.row.id[1] === "incoming" ? "3" : "4"],
                  },
                }
              : row,
          ),
      );
    } else {
      expect(result).toEqual({
        cards: [{ cardId: "stored-a", posX: 12000, posY: 0 }, { cardId: "stored-b" }],
      });
      expect(after.rows).toEqual(
        before.rows.map((row) =>
          row.table === "card" && ["stored-a", "stored-b"].includes(String(row.row.id[1]))
            ? {
                ...row,
                row: {
                  ...row.row,
                  inventory_id: ["null"],
                  inventory_slot: ["null"],
                  ...(row.row.id[1] === "stored-a"
                    ? { pos_x: ["integer", "12000"], pos_y: ["integer", "0"] }
                    : {}),
                },
              }
            : row,
        ),
      );
    }
    if (test.kind !== "inventories.create") {
      expect(group.generated).toEqual({});
    }
    await f.history!.verify();
  },
);
it.each(cases)(
  "replays $kind with full IDs, original bindings and untouched destination metadata",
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
it("keeps destination-context clamping for take replay without rewriting original requests", async () => {
  const origin = await fixture(),
    { group } = await origin.run(cases[4]),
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
  expect(replay.invocation.input).toEqual(cases[4].input);
  expect(replay.result).toEqual({
    cards: [{ cardId: "stored-a", posX: 5600, posY: 0 }, { cardId: "stored-b" }],
  });
  await target.history!.verify();
});
it.each(cases)("owns $kind nested requests, limits and routing before execution", async (test) => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    input = structuredClone(test.input) as {
      args: Record<string, string>;
      body?: {
        name?: string;
        posX?: number;
        posY?: number;
        cardIds?: string[];
        cards?: { cardId: string; posX?: number; posY?: number }[];
      };
    },
    context = { ...value };
  const options = { ...f.options(test), input, context },
    execute = prepareInventoryAction(options);
  Object.assign(options, { db: other.db, kind: "inventories.create" });
  context.canvasWidth = 5600;
  context.canvasHeight = 4000;
  input.args.namespaceId = "other";
  if (input.args.inventoryId) input.args.inventoryId = "foreign-tray";
  if (input.body) {
    input.body.name = "Changed";
    if (input.body.cardIds) input.body.cardIds.reverse();
    if (input.body.cards) {
      input.body.cards[0].cardId = "foreign-card";
      input.body.cards[0].posX = 10;
    }
  }
  const { group, result } = await execute();
  expect(group.invocation.input).toEqual(test.input);
  expect(group.invocation.kind).toBe(test.kind);
  if (test.kind === "inventories.create") expect(result).toMatchObject({ posX: 12000, posY: 0 });
  if (test.kind === "inventories.take")
    expect(result).toMatchObject({
      cards: [{ cardId: "stored-a", posX: 12000, posY: 0 }, { cardId: "stored-b" }],
    });
  expect(await other.state()).toEqual(beforeOther);
  await f.history!.verify();
});
it("reads caller-controlled kind and routing once", async () => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    options = f.options(cases[0]),
    db = vi.fn().mockReturnValueOnce(f.db).mockReturnValue(other.db),
    kind = vi.fn().mockReturnValueOnce("inventories.create").mockReturnValue("inventories.remove"),
    input = vi.fn().mockReturnValueOnce(cases[0].input).mockReturnValue(cases[2].input);
  Object.defineProperties(options, { db: { get: db }, kind: { get: kind }, input: { get: input } });
  const { group } = await prepareInventoryAction(options)();
  expect(group.invocation.kind).toBe("inventories.create");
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
  if (test.kind === "inventories.create")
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
    await expect(prepareInventoryAction(f.options(test))()).rejects.toThrow(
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
  const { group } = await prepareInventoryAction(options)();
  expect(getter).not.toHaveBeenCalled();
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it.each(cases)("rolls back SQL failure in $kind and retries with fresh bindings", async (test) => {
  const f = await fixture();
  f.history!.after.enter = async (tx) => {
    if (test.kind === "inventories.create")
      await tx.run(
        sql`CREATE TRIGGER refuse_inventory BEFORE INSERT ON inventory BEGIN SELECT RAISE(ABORT,'refused inventory'); END`,
      );
    else if (test.kind === "inventories.update")
      await tx.run(
        sql`CREATE TRIGGER refuse_inventory BEFORE UPDATE ON inventory BEGIN SELECT RAISE(ABORT,'refused inventory'); END`,
      );
    else if (test.kind === "inventories.stow")
      await tx.run(
        sql`CREATE TRIGGER refuse_inventory BEFORE UPDATE ON card WHEN OLD.id='external' BEGIN SELECT RAISE(ABORT,'refused stow'); END`,
      );
    else
      await tx.run(
        sql`CREATE TRIGGER refuse_inventory BEFORE UPDATE ON card WHEN OLD.id='stored-b' BEGIN SELECT RAISE(ABORT,'refused release'); END`,
      );
  };
  const before = await f.state();
  const message =
    test.kind === "inventories.stow"
      ? "refused stow"
      : ["inventories.remove", "inventories.take"].includes(test.kind)
        ? "refused release"
        : "refused inventory";
  await expectSqlRefusal(f.run(test), message);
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
    await expect(prepareInventoryAction(options)()).rejects.toThrow(
      stage === "publication" ? "Publication refused" : "Commit refused",
    );
    expect(await f.state()).toEqual(before);
    f.history!.publication.run = undefined;
    await f.run(test);
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors without name-conflict wording",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(prepareInventoryAction(f.options(cases[0]))()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it("records no-change updates without altering final rows", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run({
    kind: "inventories.update",
    input: { args: { namespaceId: "n", inventoryId: "tray" }, body: { name: " Tools " } },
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
it("records a same-slot stow as one execution with no row effects", async () => {
  const f = await fixture(),
    before = await f.state(),
    { group, result } = await f.run({
      kind: "inventories.stow",
      input: {
        args: { namespaceId: "n", inventoryId: "tray" },
        body: { cardIds: ["stored-a"], slot: 0 },
      },
    });
  expect(result).toEqual({ placements: [], clearedCardIds: [] });
  expect(group.executions).toHaveLength(1);
  expect((await f.state()).rows).toEqual(before.rows);
  const history = await readActionHistoryRoot(f.db, group.invocation.id);
  expect(history!.effectSets.flatMap((set) => set.effects)).toEqual([]);
  await f.history!.verify();
});
it("retains automatic slot planning when the slot is omitted", async () => {
  const f = await fixture(),
    { result } = await f.run({
      kind: "inventories.stow",
      input: { args: { namespaceId: "n", inventoryId: "tray" }, body: { cardIds: ["incoming"] } },
    });
  expect(result).toMatchObject({
    placements: [{ cardId: "incoming", inventoryId: "tray", slot: 2 }],
  });
  await f.history!.verify();
});
it("captures displaced cards when a stow targets an occupied cell", async () => {
  const f = await fixture(),
    before = await f.state(),
    { result } = await f.run({
      kind: "inventories.stow",
      input: {
        args: { namespaceId: "n", inventoryId: "tray" },
        body: { cardIds: ["incoming"], slot: 0 },
      },
    });
  expect(result).toMatchObject({
    placements: [
      { cardId: "incoming", inventoryId: "tray", slot: 0 },
      { cardId: "stored-a", inventoryId: "tray", slot: 2 },
    ],
  });
  const after = await f.state();
  for (const row of before.rows.filter((row) => row.table === "card")) {
    const retained = after.rows.find(
      (candidate) => candidate.table === "card" && candidate.row.id[1] === row.row.id[1],
    )!;
    expect(retained.row.created_at).toEqual(row.row.created_at);
    expect(retained.row.updated_at).toEqual(row.row.updated_at);
  }
  await f.history!.verify();
});
it("permits empty trimmed names and preserves duplicate inventory names", async () => {
  const f = await fixture();
  await f.run({
    kind: "inventories.create",
    input: { args: { namespaceId: "n" }, body: { posX: 1, posY: 2, name: " Tools " } },
  });
  await prepareInventoryAction({
    ...f.options({
      kind: "inventories.update",
      input: { args: { namespaceId: "n", inventoryId: "tray" }, body: { name: "  " } },
    }),
  })();
  expect((await f.db.values(sql`SELECT name FROM inventory WHERE id='tray'`))[0][0]).toBe("");
  await f.history!.verify();
});
it("rolls back allocation errors and retries with fresh bindings", async () => {
  const f = await fixture(),
    before = await f.state(),
    failure = Error("Allocation refused");
  await expect(
    runActionGroup({
      db: f.db,
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: "portable-inventory-root",
        kind: "inventories.create",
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
      ...f.persistence("portable-inventory-set"),
    }),
  ).rejects.toBe(failure);
  expect(await f.state()).toEqual(before);
  await f.run(cases[0]);
  await f.history!.verify();
});
it.each([
  { kind: "inventories.create", input: { args: { namespaceId: "n" }, body: { posX: 10 } } },
  {
    kind: "inventories.create",
    input: { args: { namespaceId: "n" }, body: { posX: NaN, posY: 20 } },
  },
  {
    kind: "inventories.create",
    input: { args: { namespaceId: "missing" }, body: { posX: 10, posY: 20 } },
  },
  {
    kind: "inventories.update",
    input: { args: { namespaceId: "n", inventoryId: "tray" }, body: { posX: 10 } },
  },
  {
    kind: "inventories.update",
    input: { args: { namespaceId: "n", inventoryId: "tray" }, body: {} },
  },
  {
    kind: "inventories.update",
    input: {
      args: { namespaceId: "n", inventoryId: "tray" },
      body: { name: "x".repeat(NAME_MAX + 1) },
    },
  },
  {
    kind: "inventories.update",
    input: { args: { namespaceId: "n", inventoryId: "foreign-tray" }, body: { name: "x" } },
  },
  {
    kind: "inventories.remove",
    input: { args: { namespaceId: "n", inventoryId: "foreign-tray" } },
  },
  {
    kind: "inventories.stow",
    input: {
      args: { namespaceId: "n", inventoryId: "tray" },
      body: { cardIds: ["incoming"], slot: -1 },
    },
  },
  {
    kind: "inventories.stow",
    input: {
      args: { namespaceId: "n", inventoryId: "tray" },
      body: { cardIds: ["incoming"], slot: 1.5 },
    },
  },
  {
    kind: "inventories.stow",
    input: {
      args: { namespaceId: "n", inventoryId: "tray" },
      body: { cardIds: ["incoming"], slot: INVENTORY_SLOT_MAX + 1 },
    },
  },
  {
    kind: "inventories.stow",
    input: { args: { namespaceId: "n", inventoryId: "tray" }, body: { cardIds: [] } },
  },
  {
    kind: "inventories.stow",
    input: {
      args: { namespaceId: "n", inventoryId: "tray" },
      body: { cardIds: ["incoming", "incoming"] },
    },
  },
  {
    kind: "inventories.stow",
    input: { args: { namespaceId: "n", inventoryId: "tray" }, body: { cardIds: ["foreign-card"] } },
  },
  {
    kind: "inventories.stow",
    input: {
      args: { namespaceId: "n", inventoryId: "foreign-tray" },
      body: { cardIds: ["incoming"] },
    },
  },
  {
    kind: "inventories.take",
    input: { args: { namespaceId: "n" }, body: { cards: [{ cardId: "stored-a", posX: 10 }] } },
  },
  {
    kind: "inventories.take",
    input: {
      args: { namespaceId: "n" },
      body: { cards: [{ cardId: "stored-a" }, { cardId: "stored-a" }] },
    },
  },
  {
    kind: "inventories.take",
    input: { args: { namespaceId: "n" }, body: { cards: [{ cardId: "foreign-card" }] } },
  },
  {
    kind: "inventories.take",
    input: { args: { namespaceId: "n" }, body: { cards: [{ cardId: "incoming" }] } },
  },
] as const)("retains rows and history after refused $kind input %#", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("rejects accessors and undeclared resource kinds before action entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    getter = vi.fn(() => ["incoming"]),
    input = { args: { namespaceId: "n", inventoryId: "tray" }, body: {} };
  Object.defineProperty(input.body, "cardIds", { enumerable: true, get: getter });
  expect(() => prepareInventoryAction({ ...f.options(cases[3]), input })).toThrow(ValidationError);
  expect(getter).not.toHaveBeenCalled();
  expect(() =>
    prepareInventoryAction({ ...f.options(cases[0]), kind: "system.repair" as never }),
  ).toThrow("Invalid inventory action kind");
  expect(await f.state()).toEqual(before);
});
it.each(cases)(
  "routes the application $kind adapter through captured execution and returns the existing reply",
  async (test) => {
    const f = await fixture();
    let result: unknown;
    if (test.kind === "inventories.create")
      result = await service.create(f.db, value, "n", test.input.body);
    else if (test.kind === "inventories.update")
      result = await service.update(f.db, value, "n", "tray", test.input.body);
    else if (test.kind === "inventories.remove")
      result = await service.remove(f.db, value, "n", "tray");
    else if (test.kind === "inventories.stow")
      result = await service.stow(f.db, value, "n", "tray", test.input.body);
    else result = await service.take(f.db, value, "n", test.input.body);
    expect(result).toBeDefined();
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
