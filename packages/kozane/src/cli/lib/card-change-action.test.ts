import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  runActionGroup,
  withActionReplayTransaction,
  composeActionsV3,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
  type DB,
  type Tx,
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
import { editCardWithActions, moveCardWithActions } from "./card-change-action.js";
import { prepareCliReferenceAction } from "./reference-action.js";
import { completeImageUploadsInTx } from "../../db/api/image-upload.js";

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
const imageName = "01900000-0000-7000-8000-000000000001.svg";
const imageContent = `kozane-image:/api/images/${imageName}`;
const clockOf = (group: Awaited<ReturnType<typeof editCardWithActions>>["group"]) =>
  Object.values(group.generated).find((binding) => binding.type === "clock")!.value;
async function fixture(captured = true, shape?: "collision" | "full", uploads = false) {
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
  if (uploads)
    await db.run(
      sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at,installed_at) VALUES(${imageName},3,${"a".repeat(64)},'installed',9007199254740993,9223372036854775807),('00000000-0000-4000-8000-000000000002.svg',3,${"b".repeat(64)},'pending',9223372036854775807,NULL)`,
    );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "change-portable") => history!.persistence(id);
  const portableEdit = (now: () => number) =>
    composeActionsV3({
      db,
      id: "change-portable-root",
      registry: prepareCliReferenceAction(value).registry,
      schemaVersion: migrations.at(-1)!.idx,
      value,
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => "change-portable-child",
        now,
      }),
      ...persistence(),
      readers: {},
      operation: async (actions) =>
        actions.dispatch(["edit"], "cards.update", {
          args: { namespaceId: namespace, cardId: cards[0] },
          body: { content: "Revised" },
        }),
    });
  const run = (
    mode: Mode,
    options: {
      card?: string;
      content?: string;
      x?: number | string;
      y?: number | string;
      db?: DB;
      completeLocal?: (tx: Tx) => Promise<void>;
    } = {},
  ) => {
    const common = {
      db,
      context: value,
      card: "aaaaaaa",
    };
    return mode === "move"
      ? moveCardWithActions({ ...common, x: "current+100", y: "current-20", ...options })
      : editCardWithActions({ ...common, content: "Revised", ...options });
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
        sql`SELECT id,content,pos_x,pos_y,inventory_id,inventory_slot,CAST(created_at AS TEXT),CAST(updated_at AS TEXT),taskspace_id FROM card ORDER BY id`,
      )
    ).map((row) => Array.from({ length: 9 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceAction(value).registry;
  return { db, history, persistence, portableEdit, registry, run, state, stored };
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
              id: result.group.executions[1].id,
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
    expect(Object.values(result.group.generated)).toEqual([
      { type: "child-id", value: result.group.executions[1].id },
    ]);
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
  ).toEqual([{ type: "clock", value: clockOf(result.group) }]);
  expect(await f.stored()).toEqual(
    stored.map((row) =>
      row[0] === cards[0]
        ? [row[0], "Revised", ...row.slice(2, 7), String(clockOf(result.group)), row[8]]
        : row,
    ),
  );
  expect((await f.state()).local).toEqual(before.local);
  expect(Object.values(result.group.generated)).toHaveLength(2);
  await f.history!.verify();
});
it("retains exact timestamps for normalized unchanged text while recording the clock", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run("edit", { content: "  Original  " });
  expect(group.executions).toHaveLength(2);
  expect(Object.values(group.generated).filter((binding) => binding.type === "clock")).toHaveLength(
    1,
  );
  expect((await f.state()).rows).toEqual(before.rows);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
it("records a no-op move without allocating a clock", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run("move", { x: 120, y: 340 });
  expect(group.executions).toHaveLength(2);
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
        ? [row[0], long, row[2], row[3], "tray", 1, row[6], String(clockOf(result.group)), row[8]]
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
  expect(await f.state()).toEqual(before);
});

for (const mode of ["move", "edit"] as const) {
  it.each(["missing", "ambiguous"])(
    `refuses %s ${mode} references before child allocation`,
    async (kind) => {
      const f = await fixture(true, kind === "ambiguous" ? "collision" : undefined),
        before = await f.state();
      await expect(f.run(mode, kind === "missing" ? { card: "missing" } : {})).rejects.toThrow();
      expect(await f.state()).toEqual(before);
    },
  );
  it.each(["enter", "leave", "complete"] as const)(
    `preserves capture %s validation errors for ${mode}`,
    async (hook) => {
      const f = await fixture(),
        before = await f.state(),
        refused = new ValidationError("Inventory has no free slot there");
      if (hook === "enter")
        f.history!.after.enter = async (_tx, entry) => {
          if (entry.parentId !== null) throw refused;
        };
      else if (hook === "leave")
        f.history!.after.leave = async (_tx, _id, parent) => {
          if (parent !== null) throw refused;
        };
      else
        f.history!.after.complete = async () => {
          throw refused;
        };
      await expect(f.run(mode)).rejects.toBe(refused);
      expect(await f.state()).toEqual(before);
    },
  );
  it.each(["enter", "leave", "complete"] as const)(
    `preserves SQL-shaped %s capture errors for ${mode}`,
    async (hook) => {
      const f = await fixture(),
        before = await f.state(),
        failure = Object.assign(Error("Capture unique refusal"), {
          code: "SQLITE_CONSTRAINT_UNIQUE",
        });
      if (hook === "enter")
        f.history!.after.enter = async (_tx, entry) => {
          if (entry.parentId !== null) throw failure;
        };
      else if (hook === "leave")
        f.history!.after.leave = async (_tx, _id, parent) => {
          if (parent !== null) throw failure;
        };
      else
        f.history!.after.complete = async () => {
          throw failure;
        };
      await expect(f.run(mode)).rejects.toBe(failure);
      expect(await f.state()).toEqual(before);
    },
  );
  it(`requires a host for ${mode} before reference reads`, async () => {
    const f = await fixture(false),
      before = await f.state();
    await expect(f.run(mode)).rejects.toThrow("Managed CLI writes require an enrolled action host");
    expect(await f.state()).toEqual(before);
  });
  it(`captures ordinary ${mode} commands with UUIDv7 identities`, async () => {
    const f = await fixture(),
      { group } = await f.run(mode);
    for (const id of [group.invocation.id, group.executions[1].id])
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  });
  it(`ignores the removed recording option for ${mode}`, async () => {
    const f = await fixture(),
      getter = vi.fn(() => {
        throw Error("Removed recording option was read");
      });
    const options = { db: f.db, context: value, card: "aaaaaaa", content: "Revised", x: 1 };
    Object.defineProperty(options, "recording", { get: getter });
    if (mode === "move") await moveCardWithActions(options);
    else await editCardWithActions(options);
    expect(getter).not.toHaveBeenCalled();
    await f.history!.verify();
  });
}

for (const mode of ["move", "edit"] as const) {
  it(`replays ${mode} from recorded values after references and current state change`, async () => {
    const f = await fixture(),
      { group } = await f.run(mode);
    const destination = await fixture();
    const registry = destination.registry();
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
        db: destination.db,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => collision,
          now: () => 1700000000,
        }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...destination.persistence(runId),
      });
    const before = await destination.state();
    await expect(destination.run(mode)).rejects.toThrow("Ambiguous card ID");
    expect(await destination.state()).toEqual(before);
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
    const row = (await destination.stored()).find((row) => row[0] === cards[0])!;
    expect(row.slice(1, 4)).toEqual(
      mode === "move" ? ["Original", 220, 320] : ["Revised", 120, 340],
    );
    expect(row.slice(6, 8)).toEqual([
      "9007199254740993",
      mode === "move" ? "9223372036854775807" : String(clockOf(group)),
    ]);
    const untouched = (await destination.stored()).find((row) => row[0] === collision)!;
    expect(untouched.slice(1, 4)).toEqual(["Collision", 0, 0]);
    await destination.history!.verify();
  });

  it(`rolls back ${mode} after SQL, publication and commit failure with fresh bindings`, async () => {
    const f = await fixture();
    for (const failure of ["SQL", "capture", "commit"] as const) {
      let connection: DB = f.db;
      if (failure === "SQL")
        f.history!.after.enter = async (tx, entry) => {
          if (entry.parentId !== null)
            await tx.run(
              sql`CREATE TRIGGER fail_change AFTER UPDATE ON card BEGIN SELECT RAISE(ABORT,'Refused card change'); END`,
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
      if (failure === "SQL") await expectSqlRefusal(attempt, "Refused card change");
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

  it(`owns ${mode} fields and context before root entry`, async () => {
    const f = await fixture(),
      limits = { ...value },
      request = {
        db: f.db,
        context: limits,
        card: "aaaaaaa",
        x: "current+700",
        y: "current-20",
        content: "R".repeat(500),
      };
    f.history!.after.enter = async (_tx, entry) => {
      if (entry.parentId === null) {
        request.card = cards[4];
        request.x = "current+1";
        request.y = "current+1";
        request.content = "Changed";
        limits.canvasWidth = 400;
        limits.contentMax = 280;
      }
    };
    const result =
      mode === "move" ? await moveCardWithActions(request) : await editCardWithActions(request);
    expect(result.cardId).toBe(cards[0]);
    expect(result.namespaceId).toBe(namespace);
    if ("position" in result) expect(result.position).toEqual({ posX: 800, posY: 320 });
    else expect(result.updated.content).toBe("R".repeat(500));
    await f.history!.verify();
  });
}

it("rolls back portable text edits when clock allocation fails and permits a fresh retry", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    f.portableEdit(() => {
      throw Error("Clock refused");
    }),
  ).rejects.toThrow("Clock refused");
  expect(await f.state()).toEqual(before);
  const group = await f.portableEdit(() => clock);
  expect(clockOf(group)).toBe(clock);
  await f.history!.verify();
});

it("completes local uploads atomically when a text edit receives an image reference", async () => {
  const f = await fixture(true, undefined, true),
    order: string[] = [];
  f.history!.publication.run = async (tx) => {
    expect(
      (
        await tx.values(sql`SELECT state FROM local_image_upload WHERE filename=${imageName}`)
      )[0][0],
    ).toBe("completed");
    order.push("capture");
  };
  const result = await f.run("edit", {
    content: imageContent,
    completeLocal: async (tx) => {
      order.push("local");
      await completeImageUploadsInTx(tx);
    },
  });
  expect(order).toEqual(["local", "capture"]);
  expect(result.cardId).toBe(cards[0]);
  expect((await f.stored()).find((row) => row[0] === cards[0])!.slice(6, 8)).toEqual([
    "9007199254740993",
    String(clockOf(result.group)),
  ]);
  await f.history!.verify();
});
it("replays shared image edits without repeating local upload completion", async () => {
  const origin = await fixture(true, undefined, true),
    original = await origin.run("edit", {
      content: imageContent,
      completeLocal: completeImageUploadsInTx,
    });
  const destination = await fixture(true, undefined, true),
    before = await destination.state();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      registry: destination.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  expect(await destination.stored()).toEqual(await origin.stored());
  expect((await destination.state()).local).toEqual(before.local);
  await destination.history!.verify();
});
it.each(["SQL", "local", "capture", "commit"] as const)(
  "rolls back image edits and upload completion together after %s failure",
  async (failure) => {
    const f = await fixture(true, undefined, true);
    let connection: DB = f.db;
    if (failure === "capture")
      f.history!.publication.run = async () => {
        throw Error("Capture refused");
      };
    if (failure === "commit") {
      connection = commitRefusal(f.db);
      bindCapturedServiceFixture(connection);
    }
    const before = await f.state(),
      attempt = f.run("edit", {
        db: connection,
        content: imageContent,
        completeLocal: async (tx) => {
          if (failure === "SQL")
            await tx.run(
              sql`CREATE TRIGGER fail_edit_completion AFTER UPDATE ON local_image_upload WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT,'Completion refused'); END`,
            );
          await completeImageUploadsInTx(tx);
          if (failure === "local") throw Error("Local completion refused");
        },
      });
    if (failure === "SQL") await expectSqlRefusal(attempt, "Completion refused");
    else
      await expect(attempt).rejects.toThrow(
        failure === "local"
          ? "Local completion refused"
          : failure === "capture"
            ? "Capture refused"
            : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.publication.run = undefined;
    await f.run("edit", { content: imageContent, completeLocal: completeImageUploadsInTx });
    expect(
      (
        await f.db.values(sql`SELECT state FROM local_image_upload WHERE filename=${imageName}`)
      )[0][0],
    ).toBe("completed");
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
