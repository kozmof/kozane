import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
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
import { INVENTORY_SLOT_MAX } from "../../lib/constants.js";
import { BatchValidationError } from "../../services/rejection.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";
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
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => "transfer-child"),
    now = vi.fn(() => {
      throw Error("Unexpected clock");
    });
  const persistence = (runId = "transfer"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => ({
    id: "transfer-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (
    mode: Mode,
    options: {
      cards?: readonly string[];
      inventory?: string;
      slot?: number;
      x?: number;
      y?: number;
      recording?: CliActionRecording;
    } = {},
  ) => {
    const common = {
      db,
      context: value,
      recording: captured ? recording() : undefined,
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
        sql`SELECT id,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
      )
    ).map((row) => Array.from({ length: 7 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceAction(value, recording()).registry;
  return { db, history, recording, persistence, registry, run, state, stored, allocate, now };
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
              id: "transfer-child",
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
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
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
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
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
    expect(f.allocate).not.toHaveBeenCalled();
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
  it(`refuses ${mode} without capture hooks through installed guards`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(mode, { recording: undefined })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  });
  it(`runs ordinary ${mode} as an in-memory group`, async () => {
    const f = await fixture(false),
      { group } = await f.run(mode);
    expect(group.executions).toHaveLength(2);
    expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
      [],
    );
  });
  it(`preserves capture batch errors instead of translating them as ${mode} refusals`, async () => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      refused = new BatchValidationError("foreign-cards");
    Object.assign(recording.persistence, {
      complete: async () => {
        throw refused;
      },
    });
    await expect(f.run(mode, { recording })).rejects.toBe(refused);
    expect(await f.state()).toEqual(before);
  });
}

it.each(["missing", foreignInventory])(
  "refuses a missing or foreign inventory %s before child allocation",
  async (ref) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run("put", { inventory: ref })).rejects.toThrow("Inventory not found");
    expect(f.allocate).not.toHaveBeenCalled();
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
    expect(f.allocate).not.toHaveBeenCalled();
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
    expect(f.allocate).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);

for (const mode of ["put", "take", "position"] as const) {
  it(`replays ${mode} with recorded IDs after ambiguous references and changed defaults`, async () => {
    const f = await fixture(),
      { group } = await f.run(mode);
    await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
    const collision =
      mode === "put"
        ? "eeeeeeee-0000-4000-8000-eeeeeeefffff"
        : "ffffffff-0000-4000-8000-fffffffaaaaa";
    const registry = f.registry();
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
        db: f.db,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => collision,
          now: () => 1600000000,
        }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence(runId),
      });
    await expect(
      f.run(mode, {
        recording: { ...f.recording(), id: "probe-root", persistence: f.persistence("probe") },
      }),
    ).rejects.toThrow("Ambiguous card ID");
    await withActionReplayTransaction(f.db, async (session) => {
      await session.replay({
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence("replay"),
      });
    });
    const selected = mode === "put" ? cards[0] : cards[1];
    const row = (await f.stored()).find((row) => row[0] === selected)!;
    expect(row.slice(1, 3)).toEqual(mode === "put" ? [inventory, 1] : [null, null]);
    expect(row.slice(3, 5)).toEqual(
      mode === "position" ? [0, 600] : mode === "put" ? [50, 60] : [51, 61],
    );
    const collisionRow = (await f.stored()).find((row) => row[0] === collision)!;
    expect(collisionRow.slice(1, 3)).toEqual([null, null]);
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  });

  it(`rolls back ${mode} after SQL, capture and deferred commit failures with fresh retries`, async () => {
    const f = await fixture();
    for (const failure of ["SQL", "capture", "commit"] as const) {
      if (failure === "SQL")
        await f.db.run(
          sql.raw(
            mode === "put"
              ? "CREATE TRIGGER fail_transfer BEFORE DELETE ON glue_rel BEGIN SELECT RAISE(ABORT,'Refused'); END"
              : "CREATE TRIGGER fail_transfer AFTER UPDATE ON card BEGIN SELECT RAISE(ABORT,'Refused'); END",
          ),
        );
      if (failure === "commit") {
        await f.db.run(sql`CREATE TABLE transfer_parent(id TEXT PRIMARY KEY)`);
        await f.db.run(
          sql`CREATE TABLE transfer_child(id TEXT REFERENCES transfer_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await f.db.run(
          sql`CREATE TRIGGER fail_transfer AFTER UPDATE ON card BEGIN INSERT INTO transfer_child VALUES('missing'); END`,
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
      if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_transfer`);
    }
    await f.run(mode);
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  });

  it(`owns ${mode} references, options, context and hooks before entering the root`, async () => {
    const f = await fixture(),
      recording = f.recording(),
      refs = [mode === "put" ? "eeeeeee" : "fffffff"];
    const limits = { ...value };
    const common = { db: f.db, context: limits, cards: refs, recording };
    const request =
      mode === "put"
        ? ({ ...common, operation: "put", inventory: "bbbbbbb", slot: 1 } as const)
        : ({
            ...common,
            operation: "take",
            ...(mode === "position" ? { x: -10, y: 900 } : {}),
          } as const);
    const enter = recording.persistence.enter;
    Object.assign(recording.persistence, {
      enter: async (...args: Parameters<typeof enter>) => {
        await enter(...args);
        refs[0] = cards[4];
        refs.push(cards[3]);
        Object.assign(request, { inventory: foreignInventory, slot: 8, x: 40, y: 40 });
        limits.canvasHeight = 1200;
        Object.assign(recording.persistence, {
          complete: async () => {
            throw Error("Changed hooks");
          },
        });
      },
    });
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
