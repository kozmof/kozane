import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  runActionGroup,
  withActionReplayTransaction,
  composeActions,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
  type DB,
} from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../test-utils/db.js";
import { captureApplicationRows } from "../../test-utils/action-tables.js";
import { captureHistoryWriterState } from "../../test-utils/action-history-writer.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import { type DB as SourceDB } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { glueCardsWithActions, unglueCardsWithActions } from "./card-glue-action.js";
import { prepareCliReferenceAction } from "./reference-action.js";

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

function commitRefusal(db: Awaited<ReturnType<typeof createTestDB>>) {
  return createDatabaseAdapter(Object.create(db), {
    read: (operation) => withReadTx(db, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(db, async (tx) => {
        await operation(tx);
        throw Error("Commit refused");
      }),
  });
}
async function expectSqlRefusal(attempt: Promise<unknown>, message: string) {
  const failure = await attempt.then(
      () => undefined,
      (cause: unknown) => cause,
    ),
    messages: string[] = [],
    seen = new Set<unknown>();
  for (let cause = failure; cause instanceof Error && !seen.has(cause); ) {
    seen.add(cause);
    messages.push(cause.message);
    cause = "cause" in cause ? cause.cause : undefined;
  }
  expect(messages.join("\n")).toContain(message);
}
async function fixture(
  captured = true,
  collision = false,
  beforeCapture?: (db: DB) => Promise<void>,
  sharedConnection = false,
) {
  const db = await createTestDB(undefined, { sharedConnection }),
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
  await beforeCapture?.(db);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const allocate = vi.fn((index: number) =>
      index === 1 ? "glue-operation" : index === 2 ? glueId : "glue-alignment",
    ),
    now = vi.fn(() => {
      throw Error("Glue must not allocate clocks");
    });
  const persistence = (id: string) => history!.persistence(id);
  type RunOptions = {
    cards?: readonly string[];
    add?: boolean;
    layout?: typeof metrics;
    db?: DB;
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
  const registry = () => prepareCliReferenceAction(value).registry;
  const portableAlign = () => {
    let index = 0;
    return composeActions({
      db,
      ...prepareCliReferenceAction(value),
      ...persistence("portable"),
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(++index), now }),
      readers: {},
      operation: async (actions) => {
        await actions.dispatch(["glue"], "glues.create", {
          args: { namespaceId: namespace },
          body: { cardIds: [cards[0], cards[2], cards[4]] },
        });
        await actions.dispatch(["align"], "cards.updatePositions", {
          args: { namespaceId: namespace },
          body: {
            positions: [
              { cardId: cards[0], posX: 96, posY: 48 },
              { cardId: cards[2], posX: 96, posY: 144 },
              { cardId: cards[4], posX: 96, posY: 240 },
            ],
          },
        });
      },
    });
  };
  return {
    db,
    history,
    portableAlign,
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
    const glueId = result.result.glueId;
    expect(result.cardIds).toEqual([cards[0], cards[2]]);
    expect(result.namespaceId).toBe(namespace);
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 1,
      input: {
        body: {
          children: [
            {
              id: result.group.executions[1].id,
              path: ["glue"],
              kind: "glues.create",
              input: { args: { namespaceId: namespace }, body: { cardIds: [cards[0], cards[2]] } },
            },
          ],
        },
      },
    });
    if (!("result" in result)) throw Error("Expected glue output");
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
    expect(Object.values(result.group.generated)).toHaveLength(2);
    await f.history!.verify();
  },
);
it("expands additive groups in workspace index order and deduplicates repeated members", async () => {
  const f = await fixture(),
    result = await f.run("add", { cards: [cards[1], cards[2], cards[0], cards[1]] });
  expect(result.cardIds).toEqual(cards.slice(0, 4));
  expect(await f.members(result.result.glueId)).toEqual(cards.slice(0, 4));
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
          id: result.group.executions[2].id,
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
  expect(Object.values(result.group.generated)).toHaveLength(3);
  expect(
    Object.values(result.group.generated).filter((binding) => binding.type === "clock"),
  ).toEqual([]);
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
  expect(Object.values(result.group.generated)).toEqual([
    { type: "child-id", value: result.group.executions[1].id },
  ]);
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
      expect(f.history!.groups).toEqual([]);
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
  for (const shape of ["validation", "SQL-shaped"] as const) {
    it.each(["enter", "leave", "complete"] as const)(
      `preserves ${shape} %s capture errors for ${mode}`,
      async (phase) => {
        const f = await fixture(),
          before = await f.state(),
          failure =
            shape === "validation"
              ? new ValidationError("Stored cards cannot be glued")
              : Object.assign(Error("Capture unique refusal"), {
                  code: "SQLITE_CONSTRAINT_UNIQUE",
                });
        let selected: string | undefined;
        f.history!.after.enter = async (_tx, entry) => {
          const kind =
            mode === "align"
              ? "cards.updatePositions"
              : mode === "unglue"
                ? "glues.remove"
                : "glues.create";
          if (entry.parentId !== null && entry.kind === kind) {
            selected = entry.id;
            if (phase === "enter") throw failure;
          }
        };
        if (phase === "leave")
          f.history!.after.leave = async (_tx, id, parent) => {
            if (parent !== null && id === selected) throw failure;
          };
        if (phase === "complete")
          f.history!.after.complete = async () => {
            throw failure;
          };
        await expect(f.run(mode)).rejects.toBe(failure);
        expect(await f.state()).toEqual(before);
      },
    );
  }
  it(`requires a host before reference reads for ${mode}`, async () => {
    const f = await fixture(false),
      before = await f.state();
    await expect(f.run(mode, { cards: ["missing"] })).rejects.toThrow(
      "Managed CLI writes require an enrolled action host",
    );
    expect(await f.state()).toEqual(before);
  });
  it(`captures ordinary ${mode} with UUIDv7 identities`, async () => {
    const f = await fixture(),
      { group } = await f.run(mode);
    for (const id of [
      group.invocation.id,
      ...Object.values(group.generated).map((binding) => binding.value),
    ])
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(group.executions).toHaveLength(mode === "align" ? 3 : 2);
    expect(Object.values(group.generated).filter((binding) => binding.type === "clock")).toEqual(
      [],
    );
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  });
  it(`ignores the removed recording option for ${mode}`, async () => {
    const f = await fixture(),
      getter = vi.fn(() => {
        throw Error("Removed recording option was read");
      });
    const options = {
      db: f.db,
      context: value,
      cards: [cards[0], cards[2]],
      add: mode === "add",
      ...(mode === "align" ? { layout: metrics } : {}),
    };
    Object.defineProperty(options, "recording", { get: getter });
    if (mode === "unglue") await unglueCardsWithActions(options);
    else await glueCardsWithActions(options);
    expect(getter).not.toHaveBeenCalled();
    await f.history!.verify();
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
    const origin = await fixture(),
      original = await origin.run(mode),
      f = await fixture(),
      registry = f.registry();
    for (const [runId, invocation] of [
      [
        "regroup",
        {
          id: "regroup-root",
          kind: "glues.create",
          contractVersion: 1,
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
          contractVersion: 1,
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
          contractVersion: 1,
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
          contractVersion: 1,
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
    const before = await f.state();
    await expect(
      f.run(mode, {
        cards: ["aaaaaaa", cards[2]],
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
    else {
      if (!("result" in original)) throw Error("Expected glue output");
      expect(await f.members(original.result.glueId)).toEqual([...original.cardIds].sort());
    }
    if (mode === "align") {
      const stored = await f.stored();
      expect(stored.find((row) => row[0] === cards[0])!.slice(1, 3)).toEqual([96, 48]);
      expect(stored.find((row) => row[0] === cards[2])!.slice(1, 3)).toEqual([96, 144]);
      expect(stored.find((row) => row[0] === cards[4])!.slice(1, 3)).toEqual([96, 240]);
    }
    expect((await f.state()).local).toEqual(before.local);
    await f.history!.verify();
  });

  it(`rolls back ${mode} after SQL, publication and commit refusals with fresh retries`, async () => {
    const f = await fixture(),
      event =
        mode === "align"
          ? "UPDATE ON card"
          : mode === "unglue"
            ? "DELETE ON glue_rel"
            : "INSERT ON glue_rel";
    for (const failure of ["SQL", "capture", "commit"] as const) {
      let connection: DB = f.db;
      if (failure === "SQL")
        f.history!.after.enter = async (tx, entry) => {
          const kind =
            mode === "align"
              ? "cards.updatePositions"
              : mode === "unglue"
                ? "glues.remove"
                : "glues.create";
          if (entry.parentId !== null && entry.kind === kind)
            await tx.run(
              sql.raw(
                `CREATE TRIGGER fail_glue AFTER ${event} BEGIN SELECT RAISE(ABORT,'Glue SQL refused'); END`,
              ),
            );
        };
      if (failure === "capture")
        f.history!.publication.run = async () => {
          throw Error("Publication refused");
        };
      if (failure === "commit") {
        connection = commitRefusal(f.db);
        bindCapturedServiceFixture(connection);
      }
      const before = await f.state(),
        attempt = f.run(mode, { db: connection });
      if (failure === "SQL") await expectSqlRefusal(attempt, "Glue SQL refused");
      else
        await expect(attempt).rejects.toThrow(
          failure === "capture" ? "Publication refused" : "Commit refused",
        );
      expect(await f.state()).toEqual(before);
      f.history!.after.enter = undefined;
      f.history!.publication.run = undefined;
    }
    await f.run(mode);
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  });
}

it.each(["options", "metrics", "context"])("owns %s before root entry", async (field) => {
  const f = await fixture(),
    layout = { ...metrics },
    limits = { ...value };
  const refs = field === "context" ? [cards[2], cards[0]] : [cards[0], cards[2], cards[4]],
    expectedIds = [...refs];
  const request = { db: f.db, context: limits, cards: refs, add: false, layout };
  f.history!.after.enter = async (_tx, entry) => {
    if (entry.parentId !== null) return;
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
  };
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
});

it("reads list positions after the glue child and its triggers finish", async () => {
  // A write on a kept connection refuses every schema change, even one that is undone.
  const f = await fixture(true, false, undefined, true);
  let child: string | undefined;
  f.history!.after.enter = async (tx, entry) => {
    if (entry.kind !== "glues.create") return;
    child = entry.id;
    await tx.run(
      sql.raw(
        `CREATE TRIGGER observe_glue AFTER INSERT ON glue_rel BEGIN UPDATE card SET pos_x=120,pos_y=72 WHERE id='${cards[0]}'; END`,
      ),
    );
  };
  f.history!.before.leave = async (tx, id) => {
    if (id === child) await tx.run(sql`DROP TRIGGER observe_glue`);
  };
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
    await expect(f.portableAlign()).rejects.toThrow("Allocation refused");
    expect(await f.state()).toEqual(before);
    f.allocate.mockImplementation(original);
    await f.run("align");
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);

// The WASM capture gate runs four workers. This full-limit case includes enrollment,
// refusal, 6,003 recorded effects and materialization verification under that load.
it("batches aligned writes at the service limit and atomically refuses larger additive expansion", async () => {
  const ids = Array.from({ length: 2000 }, (_, index) => `large-${String(index).padStart(4, "0")}`);
  const f = await fixture(true, false, async (db) => {
    await db.run(sql`INSERT INTO glue VALUES('large-first'),('large-second')`);
    for (let offset = 0; offset < ids.length; offset += 500) {
      const batch = ids.slice(offset, offset + 500);
      await db.run(
        sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,created_at,updated_at) VALUES ${sql.join(
          batch.map(
            (id) => sql`(${id},'p-a','l-a','Card',96,48,9007199254740993,9223372036854775807)`,
          ),
          sql`,`,
        )}`,
      );
      await db.run(
        sql`INSERT INTO glue_rel(glue_id,card_id) VALUES ${sql.join(
          batch.map(
            (id, index) => sql`(${offset + index < 1000 ? "large-first" : "large-second"},${id})`,
          ),
          sql`,`,
        )}`,
      );
    }
  });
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
  expect(
    (
      await f.db.values(
        sql`SELECT count(*) FROM action_effect WHERE root_id=${result.group.invocation.id}`,
      )
    )[0][0],
  ).toBe(6003);
  const unchanged = await f.db.values(
    sql`SELECT count(*) FROM card WHERE id LIKE 'large-%' AND pos_x=96 AND CAST(created_at AS TEXT)='9007199254740993' AND CAST(updated_at AS TEXT)='9223372036854775807'`,
  );
  expect(unchanged[0][0]).toBe(2000);
  await f.history!.verify();
}, 120_000);
