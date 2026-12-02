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
import { INVENTORY_SLOT_MAX } from "../../lib/constants.js";
import { editCardWithActions, moveCardWithActions } from "./card-change-action.js";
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
];
const value = createServiceContext({ canvasWidth: 800, canvasHeight: 600, contentMax: 1000 }),
  clock = 1600000123,
  long = "Line\n".repeat(30).trim();
type Mode = "move" | "edit";

async function fixture(captured = true, shape?: "collision" | "full") {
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
  for (const [index, id] of cards.entries()) {
    const suffix = index === 4 ? "b" : "a",
      stored = index === 1 || index === 2 || (shape === "full" && index === 3);
    const slot =
      index === 1
        ? 0
        : index === 2
          ? shape === "full"
            ? INVENTORY_SLOT_MAX - 6
            : 6
          : INVENTORY_SLOT_MAX;
    await db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,pos_x,pos_y,taskspace_id,created_at,updated_at)
      VALUES(${id},${"p-" + suffix},${"l-" + suffix},${shape === "full" && index === 2 ? long : "Original"},${stored ? "tray" : null},${stored ? slot : null},${120 + index},${340 + index},${index === 0 ? "attached" : null},9007199254740993,9223372036854775807)`);
  }
  if (shape === "collision")
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('aaaaaaaa-0000-4000-8000-aaaaaaafffff','p-a','l-a','Collision',1600000000,1600000000)`,
    );
  if (shape !== "full") {
    await db.run(sql`INSERT INTO glue VALUES('pair')`);
    await db.run(sql`INSERT INTO glue_rel VALUES('pair',${cards[0]}),('pair',${cards[3]})`);
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => "change-child"),
    now = vi.fn(() => clock);
  const persistence = (runId = "change"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => ({
    id: "change-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (
    mode: Mode,
    options: {
      card?: string;
      content?: string;
      x?: number | string;
      y?: number | string;
      recording?: CliActionRecording;
    } = {},
  ) => {
    const common = {
      db,
      context: value,
      card: "aaaaaaa",
      recording: captured ? recording() : undefined,
    };
    return mode === "move"
      ? moveCardWithActions({ ...common, x: "current+100", y: "current-20", ...options })
      : editCardWithActions({ ...common, content: "Revised", ...options });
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
        sql`SELECT id,content,pos_x,pos_y,inventory_id,inventory_slot,CAST(created_at AS TEXT),CAST(updated_at AS TEXT),taskspace_id FROM card ORDER BY id`,
      )
    ).map((row) => Array.from({ length: 9 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceAction(value, recording()).registry;
  return { db, history, recording, persistence, registry, run, state, stored, allocate, now };
}

it.each(["short", "full"])(
  "records concrete positions from %s references and relative offsets",
  async (form) => {
    const f = await fixture(),
      before = await f.state(),
      stored = await f.stored();
    const result = await f.run("move", form === "full" ? { card: cards[0].toUpperCase() } : {});
    expect(result).toMatchObject({
      cardId: cards[0],
      namespaceId: namespace,
      position: { posX: 220, posY: 320 },
    });
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        body: {
          children: [
            {
              id: "change-child",
              path: ["move"],
              kind: "cards.updatePositions",
              input: {
                args: { namespaceId: namespace },
                body: { positions: [{ cardId: cards[0], posX: 220, posY: 320 }] },
              },
            },
          ],
        },
      },
    });
    expect(await f.stored()).toEqual(
      stored.map((row) =>
        row[0] === cards[0] ? [row[0], row[1], 220, 320, ...row.slice(4)] : row,
      ),
    );
    expect((await f.state()).local).toEqual(before.local);
    expect(await f.db.values(sql`SELECT card_id FROM glue_rel`)).toHaveLength(2);
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  },
);
it.each([
  { x: 9999, y: -0.5, expected: { posX: 800, posY: 0 } },
  { x: 10.6, y: undefined, expected: { posX: 11, posY: 340 } },
  { x: undefined, y: "current+10", expected: { posX: 120, posY: 350 } },
])("preserves untouched axes and clamps coordinates for %j", async ({ expected, ...options }) => {
  const f = await fixture();
  expect(await f.run("move", options)).toHaveProperty("position", expected);
  expect(f.now).not.toHaveBeenCalled();
  await f.history!.verify();
});
it.each(["short", "full"])("records text and its clock from %s references", async (form) => {
  const f = await fixture(),
    before = await f.state(),
    stored = await f.stored();
  const result = await f.run("edit", {
    content: "  Revised  ",
    ...(form === "full" ? { card: cards[0].toUpperCase() } : {}),
  });
  expect(result.group.invocation.input).toMatchObject({
    body: {
      children: [
        {
          path: ["edit"],
          kind: "cards.update",
          input: {
            args: { namespaceId: namespace, cardId: cards[0] },
            body: { content: "  Revised  " },
          },
        },
      ],
    },
  });
  expect(result).toHaveProperty("updated.content", "Revised");
  expect(
    Object.values(result.group.generated).filter((binding) => binding.type === "clock"),
  ).toEqual([{ type: "clock", value: clock }]);
  expect(await f.stored()).toEqual(
    stored.map((row) =>
      row[0] === cards[0] ? [row[0], "Revised", ...row.slice(2, 7), String(clock), row[8]] : row,
    ),
  );
  expect((await f.state()).local).toEqual(before.local);
  expect(f.allocate).toHaveBeenCalledOnce();
  expect(f.now).toHaveBeenCalledOnce();
  await f.history!.verify();
});
it("retains exact timestamps for normalized unchanged text while recording the clock", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run("edit", { content: "  Original  " });
  expect(group.executions).toHaveLength(2);
  expect(f.now).toHaveBeenCalledOnce();
  expect((await f.state()).rows).toEqual(before.rows);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
it("records a no-op move without allocating a clock", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run("move", { x: 120, y: 340 });
  expect(group.executions).toHaveLength(2);
  expect(f.now).not.toHaveBeenCalled();
  expect((await f.state()).rows).toEqual(before.rows);
  await f.history!.verify();
});
it("returns actual inventory refit output and preserves neighbor timestamps", async () => {
  const f = await fixture(),
    before = await f.state(),
    stored = await f.stored();
  const result = await f.run("edit", { card: cards[1], content: long });
  expect(result).toHaveProperty("updated.inventory", { id: "tray", slot: 1 });
  expect(result).toHaveProperty("updated.placements", [
    { cardId: cards[1], inventoryId: "tray", slot: 1 },
  ]);
  expect(await f.stored()).toEqual(
    stored.map((row) =>
      row[0] === cards[1]
        ? [row[0], long, row[2], row[3], "tray", 1, row[6], String(clock), row[8]]
        : row,
    ),
  );
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
it("preserves the inventory-full CLI message and rolls back the edited text and clock", async () => {
  const f = await fixture(true, "full"),
    before = await f.state();
  await expect(f.run("edit", { card: cards[1], content: "Revised" })).rejects.toThrow(
    "The longer text does not fit anywhere in the card's inventory.",
  );
  expect(await f.state()).toEqual(before);
});
it.each(["   ", "x".repeat(1001)])(
  "preserves text validation before clock allocation",
  async (content) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run("edit", { content })).rejects.toThrow("content must");
    expect(f.now).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  { x: undefined, y: undefined },
  { x: "current*2", y: undefined },
])("refuses invalid moves %j before child allocation", async (options) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run("move", options)).rejects.toThrow();
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});

for (const mode of ["move", "edit"] as const) {
  it.each(["missing", "ambiguous"])(
    `refuses %s ${mode} references before child allocation`,
    async (kind) => {
      const f = await fixture(true, kind === "ambiguous" ? "collision" : undefined),
        before = await f.state();
      await expect(f.run(mode, kind === "missing" ? { card: "missing" } : {})).rejects.toThrow();
      expect(f.allocate).not.toHaveBeenCalled();
      expect(f.now).not.toHaveBeenCalled();
      expect(await f.state()).toEqual(before);
    },
  );
  it(`preserves capture validation errors for ${mode}`, async () => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      refused = new ValidationError("Inventory has no free slot there");
    Object.assign(recording.persistence, {
      complete: async () => {
        throw refused;
      },
    });
    await expect(f.run(mode, { recording })).rejects.toBe(refused);
    expect(await f.state()).toEqual(before);
  });
  it(`requires capture hooks for guarded ${mode} commands`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(mode, { recording: undefined })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  });
  it(`uses in-memory groups for ordinary ${mode} commands`, async () => {
    const f = await fixture(false),
      { group } = await f.run(mode);
    expect(group.executions).toHaveLength(2);
    expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
      [],
    );
  });
}

for (const mode of ["move", "edit"] as const) {
  it(`replays ${mode} from recorded values after references and current state change`, async () => {
    const f = await fixture(),
      { group } = await f.run(mode);
    await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
    const registry = f.registry();
    const collision = "aaaaaaaa-0000-4000-8000-aaaaaaafffff";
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
        "intervening",
        mode === "move"
          ? {
              id: "intervening-root",
              kind: "cards.updatePositions",
              contractVersion: 3,
              input: {
                args: { namespaceId: namespace },
                body: { positions: [{ cardId: cards[0], posX: 500, posY: 500 }] },
              },
            }
          : {
              id: "intervening-root",
              kind: "cards.update",
              contractVersion: 3,
              input: {
                args: { namespaceId: namespace, cardId: cards[0] },
                body: { content: "Intervening" },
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
          allocateId: () => collision,
          now: () => 1700000000,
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
    const row = (await f.stored()).find((row) => row[0] === cards[0])!;
    expect(row.slice(1, 4)).toEqual(
      mode === "move" ? ["Original", 220, 320] : ["Revised", 120, 340],
    );
    expect(row.slice(6, 8)).toEqual([
      "9007199254740993",
      mode === "move" ? "9223372036854775807" : String(clock),
    ]);
    const untouched = (await f.stored()).find((row) => row[0] === collision)!;
    expect(untouched.slice(1, 4)).toEqual(["Collision", 0, 0]);
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).toHaveBeenCalledTimes(mode === "edit" ? 1 : 0);
    await f.history!.verify();
  });

  it(`rolls back ${mode} after SQL, capture and deferred commit failure with fresh bindings`, async () => {
    const f = await fixture();
    for (const failure of ["SQL", "capture", "commit"] as const) {
      if (failure === "SQL")
        await f.db.run(
          sql`CREATE TRIGGER fail_change AFTER UPDATE ON card BEGIN SELECT RAISE(ABORT,'Refused'); END`,
        );
      if (failure === "commit") {
        await f.db.run(sql`CREATE TABLE change_parent(id TEXT PRIMARY KEY)`);
        await f.db.run(
          sql`CREATE TABLE change_child(id TEXT REFERENCES change_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await f.db.run(
          sql`CREATE TRIGGER fail_change AFTER UPDATE ON card BEGIN INSERT INTO change_child VALUES('missing'); END`,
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
      if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_change`);
    }
    await f.run(mode);
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  });

  it(`owns ${mode} fields, context and hooks before root entry`, async () => {
    const f = await fixture(),
      recording = f.recording(),
      limits = { ...value };
    const request = {
      db: f.db,
      context: limits,
      card: "aaaaaaa",
      x: "current+700",
      y: "current-20",
      content: "R".repeat(500),
      recording,
    };
    const enter = recording.persistence.enter;
    Object.assign(recording.persistence, {
      enter: async (...args: Parameters<typeof enter>) => {
        await enter(...args);
        request.card = cards[4];
        request.x = "current+1";
        request.y = "current+1";
        request.content = "Changed";
        limits.canvasWidth = 400;
        limits.contentMax = 280;
        Object.assign(recording.persistence, {
          complete: async () => {
            throw Error("Changed hooks");
          },
        });
      },
    });
    const result =
      mode === "move" ? await moveCardWithActions(request) : await editCardWithActions(request);
    expect(result.cardId).toBe(cards[0]);
    expect(result.namespaceId).toBe(namespace);
    if ("position" in result) expect(result.position).toEqual({ posX: 800, posY: 320 });
    else expect(result.updated.content).toBe("R".repeat(500));
    await f.history!.verify();
  });
}

it("rolls back text edits when clock allocation fails and permits a fresh retry", async () => {
  const f = await fixture(),
    before = await f.state();
  f.now.mockImplementationOnce(() => {
    throw Error("Clock refused");
  });
  await expect(f.run("edit")).rejects.toThrow("Clock refused");
  expect(await f.state()).toEqual(before);
  await f.run("edit");
  expect(await f.history!.runs()).toHaveLength(1);
  await f.history!.verify();
});
