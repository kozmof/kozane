import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  runActionGroup,
  withActionReplayTransaction,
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
import type { DB as SourceDB } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { INVENTORY_SLOT_MAX } from "../../lib/constants.js";
import { BatchValidationError } from "../../services/rejection.js";
import { prepareCliReferenceAction } from "./reference-action.js";
import { transferInventoryWithActions } from "./inventory-transfer-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const inventory = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  second = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  foreignInventory = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const cards = [
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  "ffffffff-ffff-4fff-8fff-ffffffffffff",
  "99999999-9999-4999-8999-999999999999",
  "88888888-8888-4888-8888-888888888888",
  "77777777-7777-4777-8777-777777777777",
];
const value = createServiceContext({ canvasWidth: 800, canvasHeight: 600 });
type Mode = "put" | "take" | "position";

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
async function fixture(captured = true, long = false) {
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
  for (const [id, ns] of [
    [inventory, namespace],
    [second, namespace],
    [foreignInventory, other],
  ] as const)
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name,pos_x,pos_y) VALUES(${id},${ns},'Tray',10,20)`,
    );
  for (const [index, id] of cards.entries()) {
    const suffix = index === 4 ? "b" : "a",
      stored =
        index === 1 ? inventory : index === 2 ? second : index === 4 ? foreignInventory : null;
    await db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,inventory_id,inventory_slot,created_at,updated_at)
      VALUES(${id},${"p-" + suffix},${"l-" + suffix},${long && index === 0 ? "Tall\n".repeat(100) : "Card"},${50 + index},${60 + index},${stored},${stored ? 0 : null},9007199254740993,9223372036854775807)`);
  }
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair',${cards[0]}),('pair',${cards[3]})`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "transfer-replay") => history!.persistence(id);
  const run = (
    mode: Mode,
    options: {
      cards?: readonly string[];
      inventory?: string;
      slot?: number;
      x?: number;
      y?: number;
      db?: DB;
    } = {},
  ) => {
    const common = {
      db,
      context: value,
      ...options,
    };
    return mode === "put"
      ? transferInventoryWithActions({
          ...common,
          operation: "put",
          inventory: options.inventory ?? "bbbbbbb",
          cards: options.cards ?? ["eeeeeee"],
        })
      : transferInventoryWithActions({
          ...common,
          operation: "take",
          cards: options.cards ?? ["fffffff"],
          ...(mode === "position" ? { x: -10.5, y: 900, ...options } : {}),
        });
  };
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
        sql`SELECT id,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
      )
    ).map((row) => Array.from({ length: 7 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceAction(value).registry;
  return { db, history, persistence, registry, run, state, stored };
}

it.each(["short", "full"])(
  "records a put from %s references and dissolves orphan glue",
  async (form) => {
    const f = await fixture(),
      before = await f.state(),
      stored = await f.stored();
    const result = await f.run(
      "put",
      form === "full"
        ? { inventory: inventory.toUpperCase(), cards: [cards[0].toUpperCase()] }
        : {},
    );
    expect(result.namespaceId).toBe(namespace);
    expect(result.cardIds).toEqual([cards[0]]);
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        body: {
          children: [
            {
              id: result.group.executions[1].id,
              path: ["stow"],
              kind: "inventories.stow",
              input: {
                args: { namespaceId: namespace, inventoryId: inventory },
                body: { cardIds: [cards[0]] },
              },
            },
          ],
        },
      },
    });
    if (!("result" in result)) throw Error("Expected stow output");
    expect(result.result.placements).toEqual([
      { cardId: cards[0], inventoryId: inventory, slot: 1 },
    ]);
    expect(new Set(result.result.clearedCardIds)).toEqual(new Set([cards[0], cards[3]]));
    expect(await f.db.values(sql`SELECT * FROM glue`)).toEqual([]);
    expect(await f.db.values(sql`SELECT * FROM glue_rel`)).toEqual([]);
    expect((await f.stored()).map((row) => [row[0], ...row.slice(3)])).toEqual(
      stored.map((row) => [row[0], ...row.slice(3)]),
    );
    expect((await f.state()).local).toEqual(before.local);
    expect(Object.values(result.group.generated)).toEqual([
      { type: "child-id", value: result.group.executions[1].id },
    ]);
    await f.history!.verify();
  },
);

it("records explicit slots and every displaced card when moving between inventories", async () => {
  const f = await fixture(),
    before = await f.state(),
    stored = await f.stored();
  const result = await f.run("put", { cards: [cards[2]], slot: 0 });
  if (!("result" in result)) throw Error("Expected stow output");
  expect(result.result.placements).toEqual(
    expect.arrayContaining([
      { cardId: cards[2], inventoryId: inventory, slot: 0 },
      { cardId: cards[1], inventoryId: inventory, slot: 1 },
    ]),
  );
  expect(result.group.invocation.input).toMatchObject({
    body: { children: [{ input: { body: { cardIds: [cards[2]], slot: 0 } } }] },
  });
  expect((await f.stored()).map((row) => row.slice(3))).toEqual(stored.map((row) => row.slice(3)));
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});

it.each(["take", "position"] as const)(
  "records %s with stored positions or clamped workspace bounds",
  async (mode) => {
    const f = await fixture(),
      before = await f.state(),
      stored = await f.stored();
    const selected = mode === "take" ? [cards[1], cards[2]] : [cards[1]];
    const result = await f.run(mode, { cards: selected });
    expect(result.namespaceId).toBe(namespace);
    expect(result.cardIds).toEqual(selected);
    expect(result.group.invocation.input).toMatchObject({
      body: {
        children: [
          {
            path: ["take"],
            kind: "inventories.take",
            input: {
              args: { namespaceId: namespace },
              body: {
                cards: selected.map((cardId) =>
                  mode === "take" ? { cardId } : { cardId, posX: 0, posY: 600 },
                ),
              },
            },
          },
        ],
      },
    });
    if (mode === "position") expect(result).toHaveProperty("position", { posX: 0, posY: 600 });
    else expect(result).not.toHaveProperty("position");
    expect(await f.stored()).toEqual(
      stored.map((row) =>
        !selected.includes(row[0] as string)
          ? row
          : [
              row[0],
              null,
              null,
              ...(mode === "take" ? row.slice(3, 5) : [0, 600]),
              ...row.slice(5),
            ],
      ),
    );
    expect((await f.state()).local).toEqual(before.local);
    expect(Object.values(result.group.generated)).toEqual([
      { type: "child-id", value: result.group.executions[1].id },
    ]);
    await f.history!.verify();
  },
);

it("captures a no-op put without changing shared or local rows", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run("put", { cards: [cards[1]], slot: 0 });
  expect(group.executions).toHaveLength(2);
  expect((await f.state()).rows).toEqual(before.rows);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});

for (const mode of ["put", "take"] as const) {
  it(`refuses missing ${mode} card references before child allocation`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(mode, { cards: ["missing"] })).rejects.toThrow("Card not found");
    expect(await f.state()).toEqual(before);
  });
  it(`preserves the CLI error for mixed namespace ${mode} selections`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(mode, { cards: [cards[1], cards[4]] })).rejects.toThrow(
      mode === "put"
        ? "Cards must belong to the same namespace as the inventory."
        : "Cards must belong to the same namespace.",
    );
    expect(await f.state()).toEqual(before);
  });
  it(`refuses duplicate resolved cards for ${mode} without committing history`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(mode, { cards: [cards[1], "fffffff"] })).rejects.toThrow("must be unique");
    expect(await f.state()).toEqual(before);
  });
  it(`requires a host for ${mode} before reference reads`, async () => {
    const f = await fixture(false),
      before = await f.state();
    await expect(f.run(mode)).rejects.toThrow("Managed CLI writes require an enrolled action host");
    expect(await f.state()).toEqual(before);
  });
  it(`captures ordinary ${mode} with distinct root and child identities`, async () => {
    const f = await fixture(),
      { group } = await f.run(mode);
    expect(group.executions).toHaveLength(2);
    const ids = [group.invocation.id, group.executions[1].id];
    expect(new Set(ids).size).toBe(2);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Object.values(group.generated)).toEqual([{ type: "child-id", value: ids[1] }]);
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  });
  it(`ignores the removed recording option for ${mode}`, async () => {
    const f = await fixture(),
      getter = vi.fn(() => {
        throw Error("Removed recording option was read");
      });
    const common = { db: f.db, context: value, cards: [mode === "put" ? "eeeeeee" : "fffffff"] };
    const request =
      mode === "put"
        ? { ...common, operation: "put" as const, inventory: "bbbbbbb" }
        : { ...common, operation: "take" as const };
    Object.defineProperty(request, "recording", { get: getter });
    if (request.operation === "put") await transferInventoryWithActions(request);
    else await transferInventoryWithActions(request);
    expect(getter).not.toHaveBeenCalled();
    await f.history!.verify();
  });
  it.each(["enter", "leave", "complete"] as const)(
    `preserves SQL-shaped %s capture errors for ${mode}`,
    async (hook) => {
      const f = await fixture(),
        before = await f.state();
      const failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
      f.history!.after[hook] = async () => {
        throw failure;
      };
      await expect(f.run(mode)).rejects.toBe(failure);
      expect(await f.state()).toEqual(before);
    },
  );
  it(`preserves capture batch errors instead of translating them as ${mode} refusals`, async () => {
    const f = await fixture(),
      before = await f.state(),
      refused = new BatchValidationError("foreign-cards");
    f.history!.after.complete = async () => {
      throw refused;
    };
    await expect(f.run(mode)).rejects.toBe(refused);
    expect(await f.state()).toEqual(before);
  });
}

it.each(["missing", foreignInventory])(
  "refuses a missing or foreign inventory %s before child allocation",
  async (ref) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run("put", { inventory: ref })).rejects.toThrow("Inventory not found");
    expect(await f.state()).toEqual(before);
  },
);
it.each([-1, 0.5, INVENTORY_SLOT_MAX + 1])("preserves slot validation for %s", async (slot) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run("put", { slot })).rejects.toThrow(
    `slot must be an integer from 0 to ${INVENTORY_SLOT_MAX}`,
  );
  expect(await f.state()).toEqual(before);
});
it("preserves the full-inventory CLI refusal and rolls back glue and rows", async () => {
  const f = await fixture(true, true),
    before = await f.state();
  await expect(f.run("put", { slot: INVENTORY_SLOT_MAX })).rejects.toThrow(
    "Those cards do not fit from that slot.",
  );
  expect(await f.state()).toEqual(before);
});
it.each([[cards[0]], [cards[1], cards[0]]])(
  "refuses unstored cards in %j without a partial take",
  async (...selected) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run("take", { cards: selected })).rejects.toThrow(
      "Only stored cards can be taken out. One of these is already on the canvas.",
    );
    expect(await f.state()).toEqual(before);
  },
);
it.each([{ x: 1 }, { y: 2 }, { x: 1, y: 2, cards: [cards[1], cards[2]] }])(
  "refuses invalid take coordinates %j before child allocation",
  async (options) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run("take", options)).rejects.toThrow(
      options.x !== undefined && options.y !== undefined
        ? "--x and --y place one card."
        : "inventory take needs both --x and --y",
    );
    expect(await f.state()).toEqual(before);
  },
);
it.each(["accessor", "sparse", "extra"])(
  "owns %s card arrays without invoking getters",
  async (kind) => {
    const f = await fixture(),
      before = await f.state(),
      getter = vi.fn(() => cards[0]);
    const refs: string[] = kind === "sparse" ? new Array(2) : [cards[0]];
    if (kind === "accessor") Object.defineProperty(refs, "0", { get: getter });
    if (kind === "extra") Object.defineProperty(refs, "extra", { get: getter });
    await expect(f.run("put", { cards: refs })).rejects.toThrow(
      "Invalid inventory card references",
    );
    expect(getter).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);

for (const mode of ["put", "take", "position"] as const) {
  it(`replays ${mode} with recorded IDs after ambiguous references and changed defaults`, async () => {
    const f = await fixture(),
      { group } = await f.run(mode);
    const destination = await fixture();
    const collision =
      mode === "put"
        ? "eeeeeeee-0000-4000-8000-eeeeeeefffff"
        : "ffffffff-0000-4000-8000-fffffffaaaaa";
    const registry = destination.registry();
    for (const [runId, invocation] of [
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
      [
        "rename",
        {
          id: "rename-root",
          kind: "inventories.update",
          contractVersion: 3,
          input: {
            args: { namespaceId: namespace, inventoryId: inventory },
            body: { name: "Changed" },
          },
        },
      ],
    ] as const)
      await runActionGroup({
        db: destination.db,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => collision,
          now: () => 1600000000,
        }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...destination.persistence(runId),
      });
    const beforeAmbiguity = await destination.state();
    await expect(destination.run(mode)).rejects.toThrow("Ambiguous card ID");
    expect(await destination.state()).toEqual(beforeAmbiguity);
    await withActionReplayTransaction(destination.db, async (session) => {
      await session.replay({
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...destination.persistence("replay"),
      });
    });
    const selected = mode === "put" ? cards[0] : cards[1];
    const row = (await destination.stored()).find((row) => row[0] === selected)!;
    expect(row.slice(1, 3)).toEqual(mode === "put" ? [inventory, 1] : [null, null]);
    expect(row.slice(3, 5)).toEqual(
      mode === "position" ? [0, 600] : mode === "put" ? [50, 60] : [51, 61],
    );
    const collisionRow = (await destination.stored()).find((row) => row[0] === collision)!;
    expect(collisionRow.slice(1, 3)).toEqual([null, null]);
    expect(Object.values(group.generated)).toEqual([
      { type: "child-id", value: group.executions[1].id },
    ]);
    await destination.history!.verify();
  });

  it(`rolls back ${mode} after SQL, publication and commit failures with fresh retries`, async () => {
    const f = await fixture();
    for (const failure of ["SQL", "capture", "commit"] as const) {
      let connection = f.db;
      if (failure === "SQL")
        f.history!.after.enter = async (tx, entry) => {
          if (entry.parentId !== null)
            await tx.run(
              sql.raw(
                mode === "put"
                  ? "CREATE TRIGGER fail_transfer BEFORE DELETE ON glue_rel BEGIN SELECT RAISE(ABORT,'Refused transfer'); END"
                  : "CREATE TRIGGER fail_transfer AFTER UPDATE ON card BEGIN SELECT RAISE(ABORT,'Refused transfer'); END",
              ),
            );
        };
      if (failure === "capture")
        f.history!.publication.run = async () => {
          throw Error("Capture refused");
        };
      if (failure === "commit") {
        connection = commitRefusal(f.db);
        bindCapturedServiceFixture(connection);
      }
      const before = await f.state(),
        attempt = f.run(mode, { db: connection });
      if (failure === "SQL") await expectSqlRefusal(attempt, "Refused transfer");
      else
        await expect(attempt).rejects.toThrow(
          failure === "capture" ? "Capture refused" : "Commit refused",
        );
      expect(await f.state()).toEqual(before);
      f.history!.after.enter = undefined;
      f.history!.publication.run = undefined;
    }
    await f.run(mode);
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  });

  it(`owns ${mode} references, options and context before entering the root`, async () => {
    const f = await fixture(),
      refs = [mode === "put" ? "eeeeeee" : "fffffff"];
    const limits = { ...value };
    const common = { db: f.db, context: limits, cards: refs };
    const request =
      mode === "put"
        ? ({ ...common, operation: "put", inventory: "bbbbbbb", slot: 1 } as const)
        : ({
            ...common,
            operation: "take",
            ...(mode === "position" ? { x: -10, y: 900 } : {}),
          } as const);
    f.history!.after.enter = async (_tx, entry) => {
      if (entry.parentId !== null) return;
      refs[0] = cards[4];
      refs.push(cards[3]);
      Object.assign(request, { inventory: foreignInventory, slot: 8, x: 40, y: 40 });
      limits.canvasHeight = 1200;
    };
    const result =
      request.operation === "put"
        ? await transferInventoryWithActions(request)
        : await transferInventoryWithActions(request);
    expect(result.namespaceId).toBe(namespace);
    expect(result.cardIds).toEqual([mode === "put" ? cards[0] : cards[1]]);
    if (mode === "position") expect(result).toHaveProperty("position", { posX: 0, posY: 600 });
    if ("result" in result)
      expect(result.result.placements).toContainEqual({
        cardId: cards[0],
        inventoryId: inventory,
        slot: 1,
      });
    await f.history!.verify();
  });
}
