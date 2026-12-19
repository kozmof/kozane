import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  runActionGroup,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext } from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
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
import { glueCardsWithActions, unglueCardsWithActions } from "./card-glue-action.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const cards = [
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  "ffffffff-ffff-4fff-8fff-ffffffffffff",
  "99999999-9999-4999-8999-999999999999",
  "77777777-7777-4777-8777-777777777777",
];
const glueId = "01900000-0000-7000-8000-000000000001",
  value = createServiceContext({ canvasWidth: 800, canvasHeight: 600 });
const metrics = { defaultCardWidth: 210, defaultFontSize: 11.5 };
type Mode = "glue" | "add" | "align" | "unglue";

async function fixture(captured = true, collision = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  for (const [id, suffix, isDefault] of [
    [namespace, "a", 0],
    [other, "b", 1],
  ] as const) {
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES(${id},${suffix},${isDefault})`,
    );
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES(${"p-" + suffix},${id},'Inbox',1)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES(${"l-" + suffix},${id},'Base',0,1)`,
    );
  }
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray',${namespace},'Tray')`);
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,name,scope_id,created_at,updated_at) VALUES('attached',${namespace},'Attached',NULL,1600000000,1600000001)`,
  );
  const positions = [
    [96, 48],
    [500, 400],
    [700, 600],
    [800, 650],
    [99, 99],
    [66, 77],
    [88, 99],
    [91, 92],
  ];
  for (const [index, id] of cards.entries()) {
    const suffix = index === 5 || index === 7 ? "b" : "a";
    await db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,width,pos_x,pos_y,inventory_id,inventory_slot,taskspace_id,created_at,updated_at)
      VALUES(${id},${"p-" + suffix},${"l-" + suffix},${index === 1 ? "Second line wraps" : "Card"},${index === 1 ? 40 : null},${positions[index][0]},${positions[index][1]},${index === 6 ? "tray" : null},${index === 6 ? 0 : null},${index === 0 ? "attached" : null},9007199254740993,9223372036854775807)`);
  }
  await db.run(sql`INSERT INTO glue VALUES('first'),('second'),('foreign')`);
  for (const [id, members] of [
    ["first", [cards[0], cards[1]]],
    ["second", [cards[2], cards[3]]],
    ["foreign", [cards[5], cards[7]]],
  ] as const)
    for (const cardId of members) await db.run(sql`INSERT INTO glue_rel VALUES(${id},${cardId})`);
  if (collision)
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('aaaaaaaa-0000-4000-8000-aaaaaaafffff','p-a','l-a','Collision',1600000000,1600000000)`,
    );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn((index: number) =>
      index === 1 ? "glue-operation" : index === 2 ? glueId : "glue-alignment",
    ),
    now = vi.fn(() => {
      throw Error("Glue must not allocate clocks");
    });
  const persistence = (runId = "glue"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => {
    let index = 0;
    return {
      id: "glue-root",
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(++index), now }),
      persistence: persistence(),
    };
  };
  type RunOptions = {
    cards?: readonly string[];
    add?: boolean;
    layout?: typeof metrics;
    recording?: CliActionRecording;
  };
  function run(mode: "unglue", options?: RunOptions): ReturnType<typeof unglueCardsWithActions>;
  function run(
    mode: Exclude<Mode, "unglue">,
    options?: RunOptions,
  ): ReturnType<typeof glueCardsWithActions>;
  function run(
    mode: Mode,
    options?: RunOptions,
  ): ReturnType<typeof glueCardsWithActions> | ReturnType<typeof unglueCardsWithActions>;
  function run(mode: Mode, options: RunOptions = {}) {
    const common = {
      db,
      context: value,
      cards:
        mode === "unglue"
          ? ["aaaaaaa"]
          : mode === "add"
            ? ["bbbbbbb", "ccccccc"]
            : mode === "align"
              ? ["aaaaaaa", "ccccccc", "eeeeeee"]
              : ["aaaaaaa", "ccccccc"],
      recording: captured ? recording() : undefined,
      ...options,
    };
    return mode === "unglue"
      ? unglueCardsWithActions(common)
      : glueCardsWithActions({
          ...common,
          add: mode === "add",
          ...(mode === "align" ? { layout: metrics } : {}),
          ...options,
        });
  }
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
  const stored = async () =>
    (
      await db.values(
        sql`SELECT id,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT),inventory_id,inventory_slot,taskspace_id FROM card ORDER BY id`,
      )
    ).map((row) => Array.from({ length: 8 }, (_, index) => row[index]));
  const members = async (id: string) =>
    (await db.values(sql`SELECT card_id FROM glue_rel WHERE glue_id=${id} ORDER BY card_id`)).map(
      (row) => String(row[0]),
    );
  const registry = () => prepareCliReferenceAction(value, recording()).registry;
  return {
    db,
    history,
    recording,
    persistence,
    registry,
    run,
    state,
    stored,
    members,
    allocate,
    now,
  };
}

it.each(["short", "full"])(
  "records replacement glue from %s IDs and clears orphan members",
  async (form) => {
    const f = await fixture(),
      before = await f.state(),
      stored = await f.stored();
    const result = await f.run(
      "glue",
      form === "full" ? { cards: [cards[0].toUpperCase(), cards[2].toUpperCase()] } : {},
    );
    expect(result.cardIds).toEqual([cards[0], cards[2]]);
    expect(result.namespaceId).toBe(namespace);
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        body: {
          children: [
            {
              id: "glue-operation",
              path: ["glue"],
              kind: "glues.create",
              input: { args: { namespaceId: namespace }, body: { cardIds: [cards[0], cards[2]] } },
            },
          ],
        },
      },
    });
    if (!("result" in result)) throw Error("Expected glue output");
    expect(result.result.glueId).toBe(glueId);
    expect(new Set(result.result.clearedCardIds)).toEqual(new Set([cards[1], cards[3]]));
    expect(await f.members(glueId)).toEqual([cards[0], cards[2]]);
    expect(await f.members("first")).toEqual([]);
    expect(await f.members("second")).toEqual([]);
    expect(await f.members("foreign")).toEqual([cards[7], cards[5]].sort());
    expect(await f.stored()).toEqual(stored);
    expect((await f.state()).local).toEqual(before.local);
    expect(
      Object.values(result.group.generated).filter((binding) => binding.type === "entity-id"),
    ).toEqual([{ type: "entity-id", value: glueId }]);
    expect(f.allocate).toHaveBeenCalledTimes(2);
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  },
);
it("expands additive groups in workspace index order and deduplicates repeated members", async () => {
  const f = await fixture(),
    result = await f.run("add", { cards: [cards[1], cards[2], cards[0], cards[1]] });
  expect(result.cardIds).toEqual(cards.slice(0, 4));
  expect(await f.members(glueId)).toEqual(cards.slice(0, 4));
  expect(result.group.invocation.input).toMatchObject({
    body: { children: [{ input: { body: { cardIds: cards.slice(0, 4) } } }] },
  });
  await f.history!.verify();
});
it("records glue then concrete list positions while preserving timestamps and attachments", async () => {
  const f = await fixture(),
    before = await f.state(),
    stored = await f.stored(),
    result = await f.run("align");
  const positions = [
    { cardId: cards[0], posX: 96, posY: 48 },
    { cardId: cards[2], posX: 96, posY: 144 },
    { cardId: cards[4], posX: 96, posY: 240 },
  ];
  expect(result.group.executions.map((item) => item.kind)).toEqual([
    "system.compose",
    "glues.create",
    "cards.updatePositions",
  ]);
  expect(result.group.invocation.input).toMatchObject({
    body: {
      children: [
        { path: ["glue"], kind: "glues.create" },
        {
          id: "glue-alignment",
          path: ["align"],
          kind: "cards.updatePositions",
          input: { args: { namespaceId: namespace }, body: { positions } },
        },
      ],
    },
  });
  expect(await f.stored()).toEqual(
    stored.map((row) => {
      const position = positions.find((position) => position.cardId === row[0]);
      return position ? [row[0], position.posX, position.posY, ...row.slice(3)] : row;
    }),
  );
  expect((await f.state()).local).toEqual(before.local);
  expect(f.allocate).toHaveBeenCalledTimes(3);
  expect(f.now).not.toHaveBeenCalled();
  await f.history!.verify();
});
it("aligns after additive expansion, uses pinned widths and clamps to workspace bounds", async () => {
  const f = await fixture(),
    result = await f.run("add", { layout: metrics });
  expect(result.cardIds).toEqual(cards.slice(0, 4));
  const stored = await f.stored();
  expect(stored.find((row) => row[0] === cards[0])!.slice(1, 3)).toEqual([96, 48]);
  expect(stored.find((row) => row[0] === cards[2])![2]).toBeGreaterThan(240);
  for (const row of stored.filter((row) => result.cardIds.includes(String(row[0])))) {
    expect(row[1]).toBe(96);
    expect(Number(row[2])).toBeLessThanOrEqual(600);
  }
  await f.history!.verify();
});
it("unglues selected members and dissolves the orphan group without moving cards", async () => {
  const f = await fixture(),
    before = await f.state(),
    stored = await f.stored(),
    result = await f.run("unglue");
  expect(result.cardIds).toEqual([cards[0]]);
  expect(await f.members("first")).toEqual([]);
  expect(await f.members("second")).toEqual([cards[2], cards[3]]);
  expect(result.group.invocation.input).toMatchObject({
    body: {
      children: [
        {
          path: ["unglue"],
          kind: "glues.remove",
          input: { args: { namespaceId: namespace }, body: { cardIds: [cards[0]] } },
        },
      ],
    },
  });
  expect(await f.stored()).toEqual(stored);
  expect((await f.state()).local).toEqual(before.local);
  expect(f.allocate).toHaveBeenCalledOnce();
  expect(f.now).not.toHaveBeenCalled();
  await f.history!.verify();
});
it("captures a no-op unglue without row changes", async () => {
  const f = await fixture(),
    before = await f.state(),
    { group } = await f.run("unglue", { cards: [cards[4]] });
  expect(group.executions).toHaveLength(2);
  expect((await f.state()).rows).toEqual(before.rows);
  await f.history!.verify();
});
for (const mode of ["glue", "add", "align", "unglue"] as const) {
  it.each(["missing", "ambiguous"])(
    `refuses %s ${mode} references before allocation`,
    async (failure) => {
      const f = await fixture(true, failure === "ambiguous"),
        before = await f.state();
      await expect(
        f.run(mode, { cards: failure === "missing" ? ["missing"] : ["aaaaaaa", cards[2]] }),
      ).rejects.toThrow();
      expect(f.allocate).not.toHaveBeenCalled();
      expect(await f.state()).toEqual(before);
    },
  );
  it(`preserves namespace refusals for ${mode}`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(mode, { cards: [cards[0], cards[5]] })).rejects.toThrow(
      "Cards must belong to the same namespace.",
    );
    expect(await f.state()).toEqual(before);
  });
  it(`preserves capture validation errors for ${mode}`, async () => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      refused = new ValidationError("Stored cards cannot be glued");
    Object.assign(recording.persistence, {
      complete: async () => {
        throw refused;
      },
    });
    await expect(f.run(mode, { recording })).rejects.toBe(refused);
    expect(await f.state()).toEqual(before);
  });
  it(`requires complete capture routing for guarded ${mode}`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(mode, { recording: undefined })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  });
  it(`executes ordinary ${mode} without installing capture tables`, async () => {
    const f = await fixture(false),
      { group } = await f.run(mode);
    expect(group.executions).toHaveLength(mode === "align" ? 3 : 2);
    expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
      [],
    );
  });
}
it.each(["glue", "add", "align"] as const)("retains stored-card refusals for %s", async (mode) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run(mode, { cards: [cards[0], cards[6]] })).rejects.toThrow(
    "Stored cards cannot be glued. Take them out of their inventory first.",
  );
  expect(await f.state()).toEqual(before);
});

for (const mode of ["glue", "add", "align", "unglue"] as const) {
  it(`replays ${mode} without repeating expansion, reference resolution or list layout`, async () => {
    const f = await fixture(),
      original = await f.run(mode),
      registry = f.registry();
    await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
    for (const [runId, invocation] of [
      [
        "regroup",
        {
          id: "regroup-root",
          kind: "glues.create",
          contractVersion: 3,
          input: {
            args: { namespaceId: namespace },
            body: { cardIds: [mode === "unglue" ? cards[0] : cards[1], cards[4]] },
          },
        },
      ],
      [
        "move",
        {
          id: "move-root",
          kind: "cards.updatePositions",
          contractVersion: 3,
          input: {
            args: { namespaceId: namespace },
            body: {
              positions: [
                { cardId: cards[0], posX: 500, posY: 500 },
                { cardId: cards[2], posX: 40, posY: 40 },
                { cardId: cards[4], posX: 20, posY: 20 },
              ],
            },
          },
        },
      ],
      [
        "collision",
        {
          id: "collision-root",
          kind: "cards.create",
          contractVersion: 3,
          input: {
            args: { namespaceId: namespace },
            body: { partitionId: "p-a", layerId: "l-a", content: "Collision" },
          },
        },
      ],
      [
        "default",
        {
          id: "default-root",
          kind: "namespaces.setDefault",
          contractVersion: 3,
          input: { args: { namespaceId: namespace } },
        },
      ],
    ] as const)
      await runActionGroup({
        db: f.db,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () =>
            runId === "collision" ? "aaaaaaaa-0000-4000-8000-aaaaaaafffff" : "intervening-glue",
          now: () => 1600000000,
        }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence(runId),
      });
    await expect(
      f.run(mode, {
        cards: ["aaaaaaa", cards[2]],
        recording: { ...f.recording(), id: "probe-root", persistence: f.persistence("probe") },
      }),
    ).rejects.toThrow("Ambiguous card ID");
    await withActionReplayTransaction(f.db, async (session) => {
      await session.replay({
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: original.group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence("replay"),
      });
    });
    if (mode === "unglue") expect(await f.members("intervening-glue")).toEqual([]);
    else expect(await f.members(glueId)).toEqual([...original.cardIds].sort());
    if (mode === "align") {
      const stored = await f.stored();
      expect(stored.find((row) => row[0] === cards[0])!.slice(1, 3)).toEqual([96, 48]);
      expect(stored.find((row) => row[0] === cards[2])!.slice(1, 3)).toEqual([96, 144]);
      expect(stored.find((row) => row[0] === cards[4])!.slice(1, 3)).toEqual([96, 240]);
    }
    expect(f.allocate).toHaveBeenCalledTimes(mode === "unglue" ? 1 : mode === "align" ? 3 : 2);
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  });

  it(`rolls back ${mode} after SQL, capture and deferred commit failures with fresh retries`, async () => {
    const f = await fixture();
    const event =
      mode === "align"
        ? "UPDATE ON card"
        : mode === "unglue"
          ? "DELETE ON glue_rel"
          : "INSERT ON glue_rel";
    for (const failure of ["SQL", "capture", "commit"] as const) {
      if (failure === "SQL")
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_glue AFTER ${event} BEGIN SELECT RAISE(ABORT,'Refused'); END`,
          ),
        );
      if (failure === "commit") {
        await f.db.run(sql`CREATE TABLE glue_parent(id TEXT PRIMARY KEY)`);
        await f.db.run(
          sql`CREATE TABLE glue_child(id TEXT REFERENCES glue_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_glue AFTER ${event} BEGIN INSERT INTO glue_child VALUES('missing'); END`,
          ),
        );
      }
      const before = await f.state(),
        recording = f.recording();
      if (failure === "capture") {
        const complete = recording.persistence.complete;
        Object.assign(recording.persistence, {
          complete: async (...args: Parameters<typeof complete>) => {
            await complete(...args);
            throw Error("Capture refused");
          },
        });
      }
      await expect(f.run(mode, { recording })).rejects.toThrow();
      expect(await f.state()).toEqual(before);
      if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_glue`);
    }
    await f.run(mode);
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  });
}

it.each(["options", "metrics", "context"])(
  "owns %s and persistence hooks before root entry",
  async (field) => {
    const f = await fixture(),
      recording = f.recording(),
      layout = { ...metrics },
      limits = { ...value };
    const refs = field === "context" ? [cards[2], cards[0]] : [cards[0], cards[2], cards[4]],
      expectedIds = [...refs];
    const request = { db: f.db, context: limits, cards: refs, add: false, layout, recording };
    const enter = recording.persistence.enter;
    Object.assign(recording.persistence, {
      enter: async (...args: Parameters<typeof enter>) => {
        await enter(...args);
        if (field === "options") {
          refs.splice(0, refs.length, cards[5]);
          request.add = true;
        }
        if (field === "metrics") {
          layout.defaultCardWidth = 40;
          layout.defaultFontSize = 80;
        }
        if (field === "context") {
          limits.canvasWidth = 400;
          limits.canvasHeight = 400;
        }
        Object.assign(recording.persistence, {
          complete: async () => {
            throw Error("Changed hooks");
          },
        });
      },
    });
    const result = await glueCardsWithActions(request);
    expect(result.cardIds).toEqual(expectedIds);
    const stored = await f.stored();
    const expected =
      field === "context"
        ? [
            [cards[2], 700, 600],
            [cards[0], 700, 600],
          ]
        : [
            [cards[0], 96, 48],
            [cards[2], 96, 144],
            [cards[4], 96, 240],
          ];
    for (const [id, x, y] of expected)
      expect(stored.find((row) => row[0] === id)!.slice(1, 3)).toEqual([x, y]);
    await f.history!.verify();
  },
);

it("reads list positions after the glue child and its triggers finish", async () => {
  const f = await fixture();
  await f.db.run(
    sql.raw(
      `CREATE TRIGGER observe_glue AFTER INSERT ON glue_rel WHEN NEW.glue_id='${glueId}' BEGIN UPDATE card SET pos_x=120,pos_y=72 WHERE id='${cards[0]}'; END`,
    ),
  );
  const result = await f.run("align");
  expect(result.group.invocation.input).toMatchObject({
    body: {
      children: [
        { kind: "glues.create" },
        {
          kind: "cards.updatePositions",
          input: {
            body: {
              positions: [
                { cardId: cards[0], posX: 120, posY: 72 },
                { cardId: cards[2], posX: 120, posY: 168 },
                { cardId: cards[4], posX: 120, posY: 264 },
              ],
            },
          },
        },
      ],
    },
  });
  await f.db.run(sql`DROP TRIGGER observe_glue`);
  await f.history!.verify();
});

it.each([2, 3])(
  "rolls back glue when allocation %s fails before entity creation or alignment",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      original = f.allocate.getMockImplementation()!;
    f.allocate.mockImplementation((index) => {
      if (index === stage) throw Error("Allocation refused");
      return original(index);
    });
    await expect(f.run("align")).rejects.toThrow("Allocation refused");
    expect(await f.state()).toEqual(before);
    f.allocate.mockImplementation(original);
    await f.run("align");
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  },
);

it("batches aligned writes at the service limit and atomically refuses larger additive expansion", async () => {
  const f = await fixture(false),
    ids = Array.from({ length: 2000 }, (_, index) => `large-${String(index).padStart(4, "0")}`);
  await f.db.run(sql`INSERT INTO glue VALUES('large-first'),('large-second')`);
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    await f.db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,created_at,updated_at) VALUES ${sql.join(
        batch.map(
          (id) => sql`(${id},'p-a','l-a','Card',96,48,9007199254740993,9223372036854775807)`,
        ),
        sql`,`,
      )}`,
    );
    await f.db.run(
      sql`INSERT INTO glue_rel(glue_id,card_id) VALUES ${sql.join(
        batch.map(
          (id, index) => sql`(${offset + index < 1000 ? "large-first" : "large-second"},${id})`,
        ),
        sql`,`,
      )}`,
    );
  }
  const before = await f.state();
  await expect(
    f.run("add", { cards: [ids[1], ids[1001], cards[4]], layout: metrics }),
  ).rejects.toThrow("Cards must belong to the same namespace.");
  expect(await f.state()).toEqual(before);
  const result = await f.run("add", { cards: [ids[1], ids[1001]], layout: metrics });
  expect(result.cardIds).toHaveLength(2000);
  expect(new Set(result.cardIds)).toEqual(new Set(ids));
  if (!("result" in result)) throw Error("Expected glue output");
  expect(await f.members(result.result.glueId)).toHaveLength(2000);
  expect(result.group.executions).toHaveLength(3);
  const unchanged = await f.db.values(
    sql`SELECT count(*) FROM card WHERE id LIKE 'large-%' AND pos_x=96 AND CAST(created_at AS TEXT)='9007199254740993' AND CAST(updated_at AS TEXT)='9223372036854775807'`,
  );
  expect(unchanged[0][0]).toBe(2000);
});
