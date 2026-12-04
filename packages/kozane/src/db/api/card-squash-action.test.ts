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
import { prepareCardSquashAction, type CardSquashActionRecording } from "../card-squash-actions.js";
import * as service from "../../services/cards.js";

const value = createServiceContext({ canvasWidth: 12000, canvasHeight: 9000 }),
  clock = 1700000000,
  input = { args: { namespaceId: "n" }, body: { cardId: "member" } },
  contents = ["First thought", "Second thought", "第三の考え"];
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
async function fixture(captured = true, beforeCapture?: (db: SourceDB) => Promise<void>) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1),('target-partition','n','Archive',0),('op','other','Other',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('layer','n','Base',0,1),('second','n','Second',1,0),('target-layer','n','Review',2,0),('foreign-layer','other','Other',0,1)`,
  );
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Global')`);
  await db.run(
    sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame','scope','n',1,2,300,400),('foreign-frame','scope','other',3,4,500,600)`,
  );
  await db.run(
    sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray','n','Tray'),('foreign-tray','other','Foreign')`,
  );
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached','n','scope','Attached',9007199254740993,9223372036854775807),('unplaced',NULL,'scope','Unplaced',9007199254740993,9223372036854775807)`,
  );
  for (const [id, partition, layer, width, z, inventory, slot, taskspace, x, y] of [
    ["member", "p", "layer", 180, 4, null, null, "attached", 50, 60],
    ["new-member", "p", "second", 190, 2, null, null, null, 70, 80],
    ["stored", "p", "layer", null, 3, "tray", 0, null, 90, 100],
    ["destination", "p", "target-layer", null, 10, null, null, null, 110, 120],
    ["base-card", "p", "layer", 200, 8, null, null, null, 130, 140],
    ["second-card", "target-partition", "second", null, 7, null, null, null, 150, 160],
    ["foreign", "op", "foreign-layer", null, 99, "foreign-tray", 0, null, 170, 180],
  ] as const)
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,width,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at) VALUES(${id},${partition},${layer},'Card',${width},${z},${inventory},${slot},${taskspace},${x},${y},9007199254740993,9223372036854775807)`,
    );
  await db.run(
    sql`INSERT INTO scope_rel VALUES('scope','member'),('scope','new-member'),('scope','foreign')`,
  );
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair','member'),('pair','new-member')`);
  await db.run(
    sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES('warp','n',1,2),('foreign-warp','other',3,4)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/retained','absolute',9223372036854775807),('absent','local/absent','workspace_relative',9007199254740993)`,
  );
  await db.run(
    sql`UPDATE card SET content=' First thought. Second thought。第三の考え ' WHERE id='member'`,
  );
  await db.run(sql`UPDATE card SET pos_x=330,pos_y=60 WHERE id='base-card'`);
  await db.run(sql`UPDATE card SET pos_x=610,pos_y=60 WHERE id='stored'`);
  await db.run(sql`UPDATE card SET pos_x=890,pos_y=60 WHERE id='foreign'`);
  await db.run(
    sql`UPDATE inventory SET name=CASE WHEN id='tray' THEN 'Squash 2' ELSE 'Squash 99' END`,
  );
  await db.run(
    sql`INSERT INTO inventory(id,namespace_id,name,pos_x,pos_y) VALUES('seven','n','Squash 7',10,20)`,
  );
  await db.run(sql`INSERT INTO scope(id,name) VALUES('second-scope','Other scope')`);
  await db.run(sql`INSERT INTO scope_rel VALUES('second-scope','member')`);
  await beforeCapture?.(source);
  const history = captured ? await installCapturePrototype(source) : undefined,
    allocate = vi.fn((index: number) =>
      index === 0 ? "split-inventory" : `split-card-${index - 1}`,
    ),
    now = vi.fn(() => clock);
  const persistence = (run = "squash"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(run);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CardSquashActionRecording => {
    let next = 0;
    return {
      id: "squash-root",
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(next++), now }),
      persistence: persistence(),
    };
  };
  const options = (request: unknown = input) => ({
    db,
    context: value,
    kind: "cards.squash" as const,
    input: request,
    recording: captured ? recording() : undefined,
  });
  const run = (request: unknown = input) => prepareCardSquashAction(options(request))();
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
it("records one squash root with complete replies, one clock and exact retained rows", async () => {
  const f = await fixture(),
    before = await f.state(),
    { group, result } = await f.run(),
    after = await f.state();
  expect(group.invocation).toEqual({
    id: "squash-root",
    kind: "cards.squash",
    contractVersion: 3,
    input,
  });
  expect(group.executions).toHaveLength(1);
  expect(group.result).toEqual(result);
  expect(
    Object.values(group.generated)
      .filter((binding) => binding.type === "entity-id")
      .map((binding) => binding.value),
  ).toEqual(["split-inventory", "split-card-0", "split-card-1", "split-card-2"]);
  expect(Object.values(group.generated).filter((binding) => binding.type === "clock")).toEqual([
    { type: "clock", value: clock },
  ]);
  expect(f.allocate).toHaveBeenCalledTimes(4);
  expect(f.now).toHaveBeenCalledTimes(1);
  const positions = [50, 610, 890];
  expect(result).toEqual({
    inventory: { id: "split-inventory", namespaceId: "n", name: "Squash 8", posX: 50, posY: 60 },
    cards: contents.map((content, index) => ({
      id: `split-card-${index}`,
      partitionId: "p",
      layerId: "layer",
      taskspaceId: "attached",
      content,
      width: 180,
      zIndex: 4 + index,
      posX: positions[index],
      posY: 60,
      createdAt: new Date(clock * 1000),
      updatedAt: new Date(clock * 1000),
      inventory: { id: "split-inventory", slot: index },
      glueId: null,
    })),
    stacking: [{ cardId: "base-card", zIndex: 10 }],
  });
  const isNew = (row: (typeof after.rows)[number]) =>
    row.row.id?.[1] === "split-inventory" ||
    String(row.row.id?.[1]).startsWith("split-card-") ||
    (row.table === "scope_rel" && String(row.row.card_id[1]).startsWith("split-card-"));
  expect(after.rows.filter((row) => !isNew(row))).toEqual(
    before.rows
      .filter(
        (row) =>
          !(row.table === "card" && row.row.id[1] === "member") &&
          !(row.table === "scope_rel" && row.row.card_id[1] === "member") &&
          !["glue", "glue_rel"].includes(row.table),
      )
      .map((row) =>
        row.table === "card" && row.row.id[1] === "base-card"
          ? { ...row, row: { ...row.row, z_index: ["integer", "10"] } }
          : row,
      ),
  );
  const added = after.rows.filter(isNew);
  expect(added).toHaveLength(10);
  expect(added).toContainEqual({
    table: "inventory",
    row: {
      id: ["text", "split-inventory"],
      namespace_id: ["text", "n"],
      name: ["text", "Squash 8"],
      pos_x: ["integer", "50"],
      pos_y: ["integer", "60"],
    },
  });
  for (const [index, content] of contents.entries()) {
    const id = `split-card-${index}`;
    expect(added).toContainEqual({
      table: "card",
      row: {
        id: ["text", id],
        partition_id: ["text", "p"],
        layer_id: ["text", "layer"],
        taskspace_id: ["text", "attached"],
        content: ["text", content],
        width: ["integer", "180"],
        z_index: ["integer", String(4 + index)],
        pos_x: ["integer", String(positions[index])],
        pos_y: ["integer", "60"],
        inventory_id: ["text", "split-inventory"],
        inventory_slot: ["integer", String(index)],
        created_at: ["integer", String(clock)],
        updated_at: ["integer", String(clock)],
      },
    });
    for (const scope of ["scope", "second-scope"])
      expect(added).toContainEqual({
        table: "scope_rel",
        row: { scope_id: ["text", scope], card_id: ["text", id] },
      });
  }
  expect(after.local).toEqual(before.local);
  await f.history!.verify();
});
it("replays bound pieces and timestamps after reversed reads without changing local authorities", async () => {
  const origin = await fixture(),
    { group } = await origin.run(),
    target = await fixture(),
    local = await target.local();
  await target.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  const replay = await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: 39,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect(replay.result).toEqual(group.result);
  expect((await target.state()).rows).toEqual((await origin.state()).rows);
  expect(await target.local()).toEqual(local);
  expect(target.allocate).not.toHaveBeenCalled();
  expect(target.now).not.toHaveBeenCalled();
  await target.history!.verify();
});
it("retains destination layout limits and current inventory numbering during replay", async () => {
  const origin = await fixture(),
    { group } = await origin.run(),
    target = await fixture(true, async (db) => {
      await db.run(sql`UPDATE inventory SET name='Squash 12' WHERE id='seven'`);
      await db.run(sql`UPDATE card SET pos_y=100 WHERE id='member'`);
    }),
    context = createServiceContext({ canvasWidth: 560, canvasHeight: 400 });
  const replay = await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: 39,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value: context }),
      ...target.persistence("replay"),
    }),
  );
  const result = replay.result as Awaited<ReturnType<typeof service.squash>>;
  expect(replay.invocation.input).toEqual(input);
  expect(result.inventory.name).toBe("Squash 13");
  expect(result.cards.map((card) => [card.posX, card.posY])).toEqual([
    [50, 100],
    [50, 260],
    [50, 400],
  ]);
  await target.history!.verify();
});
it("keeps a glue group with two surviving members and starts pieces unglued", async () => {
  const f = await fixture(true, async (db) => {
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,created_at,updated_at) VALUES('extra','p','second','Extra',0,0,9007199254740993,9223372036854775807)`,
    );
    await db.run(sql`INSERT INTO glue_rel VALUES('pair','extra')`);
  });
  const { result } = await f.run();
  expect(result.cards.every((card) => card.glueId === null)).toBe(true);
  expect(
    (await f.db.values(sql`SELECT card_id FROM glue_rel ORDER BY card_id`)).map((row) => row[0]),
  ).toEqual(["extra", "new-member"]);
  expect((await f.db.values(sql`SELECT id FROM glue`))[0][0]).toBe("pair");
  await f.history!.verify();
});
it("owns routing, raw body, context, bindings and hooks before execution", async () => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    recording = f.recording(),
    request = structuredClone(input),
    context = { ...value },
    options = { ...f.options(request), recording, context },
    execute = prepareCardSquashAction(options);
  Object.assign(options, { db: other.db, kind: "cards.remove", recording: undefined });
  request.args.namespaceId = "other";
  request.body.cardId = "foreign";
  context.canvasWidth = 560;
  context.canvasHeight = 300;
  Object.assign(recording, { id: "changed-root", bindings: undefined });
  Object.assign(recording.persistence, {
    enter: async () => {
      throw Error("Changed enter");
    },
    complete: async () => {
      throw Error("Changed complete");
    },
  });
  const { group, result } = await execute();
  expect(group.invocation).toEqual({
    id: "squash-root",
    kind: "cards.squash",
    contractVersion: 3,
    input,
  });
  expect(result.cards.map((card) => card.posX)).toEqual([50, 610, 890]);
  expect(await other.state()).toEqual(beforeOther);
  await f.history!.verify();
});
it("reads caller-controlled options once", async () => {
  const f = await fixture(),
    options = f.options(),
    reads = {
      db: vi.fn().mockReturnValueOnce(f.db).mockReturnValue(undefined),
      kind: vi.fn().mockReturnValueOnce("cards.squash").mockReturnValue("cards.remove"),
      input: vi.fn().mockReturnValueOnce(input).mockReturnValue({}),
      context: vi.fn().mockReturnValueOnce(value).mockReturnValue(undefined),
      recording: vi.fn().mockReturnValueOnce(options.recording).mockReturnValue(undefined),
    };
  Object.defineProperties(
    options,
    Object.fromEntries(Object.entries(reads).map(([key, get]) => [key, { get }])),
  );
  await prepareCardSquashAction(options)();
  for (const get of Object.values(reads)) expect(get).toHaveBeenCalledTimes(1);
  await f.history!.verify();
});
it("uses UUIDv7 root and entity identities without installing capture for ordinary squash", async () => {
  const f = await fixture(false),
    { group } = await f.run(),
    ids = [
      group.invocation.id,
      ...Object.values(group.generated)
        .filter((binding) => binding.type === "entity-id")
        .map((binding) => binding.value),
    ];
  expect(ids).toHaveLength(5);
  expect(new Set(ids).size).toBe(5);
  for (const id of ids)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
it.each(["enter", "leave", "complete"] as const)(
  "requires complete recording (%s)",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      options = f.options();
    Object.assign(options.recording!.persistence, { [hook]: undefined });
    expect(() => prepareCardSquashAction(options)).toThrow(
      "Card recording requires enter, leave and complete hooks",
    );
    expect(await f.state()).toEqual(before);
  },
);
it("refuses guarded squash without capture hooks", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    prepareCardSquashAction({ ...f.options(), recording: undefined })(),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each([0, 1, 2, 3])("rolls back allocation failure %s and retries", async (index) => {
  const f = await fixture(),
    before = await f.state(),
    failure = Error("Allocation refused");
  f.allocate.mockImplementation((i) => {
    if (i === index) throw failure;
    return i === 0 ? "split-inventory" : `split-card-${i - 1}`;
  });
  await expect(f.run()).rejects.toBe(failure);
  expect(await f.state()).toEqual(before);
  f.allocate.mockImplementation((i) => (i === 0 ? "split-inventory" : `split-card-${i - 1}`));
  await f.run();
  await f.history!.verify();
});
it("rolls back a thrown clock error after stacking and inventory insertion", async () => {
  const f = await fixture(),
    before = await f.state(),
    failure = Error("Clock refused");
  f.now.mockImplementationOnce(() => {
    throw failure;
  });
  await expect(f.run()).rejects.toBe(failure);
  expect(await f.state()).toEqual(before);
  await f.run();
  await f.history!.verify();
});
it.each([0, NaN, Number.MAX_SAFE_INTEGER])(
  "refuses invalid creation clock %s without retaining partial work",
  async (seconds) => {
    const f = await fixture(),
      before = await f.state();
    f.now.mockReturnValueOnce(seconds);
    await expect(f.run()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run();
    await f.history!.verify();
  },
);
it.each([
  "CREATE TRIGGER refuse_split BEFORE UPDATE ON card WHEN OLD.id='base-card' BEGIN SELECT RAISE(ABORT,'Refused stacking'); END",
  "CREATE TRIGGER refuse_split BEFORE INSERT ON inventory BEGIN SELECT RAISE(ABORT,'Refused inventory'); END",
  "CREATE TRIGGER refuse_split BEFORE INSERT ON card WHEN NEW.id='split-card-1' BEGIN SELECT RAISE(ABORT,'Refused piece'); END",
  "CREATE TRIGGER refuse_split BEFORE INSERT ON scope_rel BEGIN SELECT RAISE(ABORT,'Refused scope'); END",
  "CREATE TRIGGER refuse_split BEFORE DELETE ON glue_rel BEGIN SELECT RAISE(ABORT,'Refused unglue'); END",
  "CREATE TRIGGER refuse_split BEFORE DELETE ON card WHEN OLD.id='member' BEGIN SELECT RAISE(ABORT,'Refused source deletion'); END",
])("rolls back SQL stage %# and retries with a fresh provider", async (trigger) => {
  const f = await fixture();
  await f.db.run(sql.raw(trigger));
  const before = await f.state();
  await expect(f.run()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.db.run(sql`DROP TRIGGER refuse_split`);
  await f.run();
  await f.history!.verify();
});
it.each(["publication", "commit"])(
  "rolls back %s failure including capture and local work",
  async (stage) => {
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
    await expect(prepareCardSquashAction({ ...f.options(), recording })()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run();
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors",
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
    await expect(prepareCardSquashAction({ ...f.options(), recording })()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each(["missing", "foreign", "stored", "indivisible", "too-many", "inventory-full"])(
  "refuses %s sources without rows or history",
  async (kind) => {
    const f = await fixture(true, async (db) => {
        if (kind === "stored")
          await db.run(sql`UPDATE card SET inventory_id='tray',inventory_slot=1 WHERE id='member'`);
        if (kind === "indivisible")
          await db.run(sql`UPDATE card SET content='One thought' WHERE id='member'`);
        if (kind === "too-many")
          await db.run(
            sql`UPDATE card SET content=${Array.from({ length: BATCH_MAX + 1 }, (_, i) => `Part ${i}`).join(". ")} WHERE id='member'`,
          );
        if (kind === "inventory-full")
          await db.run(
            sql`UPDATE card SET content=${Array.from({ length: 1300 }, (_, i) => `${i} ${"line\n".repeat(50)}`).join(". ")} WHERE id='member'`,
          );
      }),
      before = await f.state(),
      request = {
        args: { namespaceId: "n" },
        body: {
          cardId: kind === "missing" ? "missing" : kind === "foreign" ? "foreign" : "member",
        },
      };
    await expect(f.run(request)).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
  },
);
it.each([{}, { cardId: 42 }, { cardId: "" }])("refuses invalid body %#", async (body) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run({ args: { namespaceId: "n" }, body })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("rejects getters and other card methods before entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    get = vi.fn(() => "member"),
    request = { args: { namespaceId: "n" }, body: {} };
  Object.defineProperty(request.body, "cardId", { enumerable: true, get });
  expect(() => prepareCardSquashAction({ ...f.options(), input: request })).toThrow(
    ValidationError,
  );
  expect(get).not.toHaveBeenCalled();
  expect(() => prepareCardSquashAction({ ...f.options(), kind: "cards.remove" as never })).toThrow(
    "Invalid card squash action kind",
  );
  expect(await f.state()).toEqual(before);
});
it("routes the application adapter through one captured root", async () => {
  const f = await fixture(),
    reply = await service.squash(f.db, value, "n", input.body, f.recording());
  expect(reply.cards).toHaveLength(3);
  expect(await f.history!.runs()).toHaveLength(1);
  await f.history!.verify();
});
it("rolls back earlier piece batches and retries with one creation clock", async () => {
  const content = Array.from({ length: 250 }, (_, i) => `Piece ${i}`).join(". "),
    f = await fixture(true, async (db) => {
      await db.run(sql`UPDATE card SET content=${content} WHERE id='member'`);
    });
  await f.db.run(
    sql`CREATE TRIGGER refuse_batch BEFORE INSERT ON card WHEN NEW.id='split-card-200' BEGIN SELECT RAISE(ABORT,'Refused later piece'); END`,
  );
  const before = await f.state();
  await expect(f.run()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.db.run(sql`DROP TRIGGER refuse_batch`);
  const { group, result } = await f.run();
  expect(result.cards).toHaveLength(250);
  expect(new Set(result.cards.map((card) => card.createdAt.getTime()))).toEqual(
    new Set([clock * 1000]),
  );
  expect(Object.values(group.generated).filter((binding) => binding.type === "clock")).toHaveLength(
    1,
  );
  expect(
    (
      await f.db.values(sql`SELECT count(*) FROM scope_rel WHERE card_id LIKE 'split-card-%'`)
    )[0][0],
  ).toBe(500);
  await f.history!.verify();
}, 30_000);
