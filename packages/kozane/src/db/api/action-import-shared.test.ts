import { expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import {
  captureApplicationRows,
  createCapturedWorkspace,
} from "../../test-utils/captured-workspace.js";
import { withTx, type DB, type Tx } from "../../../../core/src/database.js";
import * as schema from "../../../../core/src/schema.js";
import {
  createActionBindings,
  type ActionBindingMap,
} from "../../../../core/src/actions/bindings.js";
import { runActionGroup } from "../../../../core/src/actions/execution.js";
import { defineActionRegistry, type ActionHandler } from "../../../../core/src/actions/registry.js";
import { importSharedRowsInTx } from "../../../../core/src/actions/import-shared.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import { ActionScopeRequiredError } from "../../../../core/src/actions/allocations.js";

type Rows = Record<string, Record<string, unknown>[]>;
type Input = { tables: Rows };
type Context = { db: Tx };
async function fixture(handler?: ActionHandler<Input, Context>) {
  const db = (await createTestDB()) as unknown as DB;
  await db.insert(schema.namespaceTable).values({ id: "n", name: "Main", isDefault: true });
  await db.insert(schema.scopeTable).values({ id: "s", name: "Scope" });
  await db
    .insert(schema.partitionTable)
    .values({ id: "p", namespaceId: "n", name: "Inbox", isDefault: true });
  await db
    .insert(schema.layerTable)
    .values({ id: "l", namespaceId: "n", name: "Base", isDefault: true });
  await db.insert(schema.warpTable).values({ id: "w", namespaceId: "n", posX: 1, posY: 2 });
  await db.insert(schema.inventoryTable).values({ id: "i", namespaceId: "n", name: "Box" });
  await db.insert(schema.taskspaceTable).values({
    id: "t",
    namespaceId: "n",
    scopeId: "s",
    name: "Taskspace",
    createdAt: new Date(100000),
    updatedAt: new Date(100000),
  });
  await db.insert(schema.scopeAreaTable).values({
    id: "area",
    scopeId: "s",
    namespaceId: "n",
    posX: 0,
    posY: 0,
    width: 100,
    height: 100,
  });
  await db.insert(schema.cardTable).values({
    id: "card",
    partitionId: "p",
    layerId: "l",
    taskspaceId: "t",
    content: "Before",
    createdAt: new Date(100000),
    updatedAt: new Date(100000),
  });
  await db.insert(schema.glueTable).values({ id: "g" });
  await db.insert(schema.glueRelTable).values({ glueId: "g", cardId: "card" });
  await db.insert(schema.scopeRelTable).values({ scopeId: "s", cardId: "card" });
  await db.insert(schema.taskspaceLocalTable).values([
    { taskspaceId: "t", path: "local/keep", lastSeenAt: new Date(200000) },
    { taskspaceId: "absent", path: "local/orphan", lastSeenAt: new Date(0) },
  ]);
  const input: Rows = {};
  for (const table of sharedRecoveryPlan.loadOrder) {
    const columns = sql.join(
      table.columns.map((column) => sql.identifier(column)),
      sql`, `,
    );
    const rows = await db.values(sql`SELECT ${columns} FROM main.${sql.identifier(table.name)}`);
    input[table.name] = rows.map((row) =>
      Object.fromEntries(table.columns.map((column, index) => [column, row[index]])),
    );
  }
  input.card[0].content = "Imported";
  delete input.card[0].created_at;
  delete input.card[0].updated_at;
  const capture = await createCapturedWorkspace(db);
  const registry = defineActionRegistry<{ "system.import": Input }, Context>({
    contractVersion: 1,
    schemaVersions: [39],
    definitions: {
      "system.import": {
        eligibility: "syncable",
        prepare: (input) => input as Input,
        replay:
          handler ??
          ((input, { context, bindings }) =>
            importSharedRowsInTx(context.db, bindings, input.tables)),
      },
    },
  });
  const now = vi.fn(() => 123);
  const allocateId = vi.fn(() => {
    throw new Error("Import must preserve row IDs");
  });
  const complete = vi.fn();
  let runId = 0;
  const run = (tables = input, generated?: ActionBindingMap, after?: (tx: Tx) => Promise<void>) => {
    const hooks = capture.hooks(`run-${++runId}`);
    return runActionGroup({
      db,
      registry,
      schemaVersion: 39,
      invocation: { id: "import", kind: "system.import", contractVersion: 1, input: { tables } },
      bindings:
        generated === undefined
          ? createActionBindings({ mode: "record", allocateId, now })
          : createActionBindings({ mode: "replay", bindings: generated }),
      createContext: (_actions, db) => ({ db }),
      ...hooks,
      complete: async (tx, group) => {
        complete(group);
        await hooks.complete(tx, group);
        await after?.(tx);
      },
    });
  };
  const local = () =>
    db.select().from(schema.taskspaceLocalTable).orderBy(schema.taskspaceLocalTable.taskspaceId);
  const cards = () =>
    db
      .select({
        id: sql<string>`id`,
        content: sql<string>`content`,
        created: sql<number>`created_at`,
        updated: sql<number>`updated_at`,
        slot: sql<number | null>`inventory_slot`,
      })
      .from(sql`card`)
      .orderBy(sql`id`);
  return { db, input, run, local, cards, capture, now, allocateId, complete };
}

it("imports SQL syntax in IDs and text as data without changing the schema or local rows", async () => {
  const f = await fixture();
  const payload = `x'); DROP TABLE card; -- " OR 1=1 /*`;
  const beforeSchema = await f.db.values(sql`SELECT name,sql FROM sqlite_schema ORDER BY name`);
  const beforeLocal = await f.local();
  f.input.card[0].id = payload;
  f.input.card[0].content = payload;
  f.input.namespace[0].name = payload;
  f.input.glue_rel[0].card_id = payload;
  f.input.scope_rel[0].card_id = payload;

  await f.run();

  expect(await f.cards()).toEqual([expect.objectContaining({ id: payload, content: payload })]);
  expect(await f.db.select().from(schema.namespaceTable)).toEqual([
    expect.objectContaining({ id: "n", name: payload }),
  ]);
  expect(await f.db.values(sql`SELECT name,sql FROM sqlite_schema ORDER BY name`)).toEqual(
    beforeSchema,
  );
  expect(await f.local()).toEqual(beforeLocal);
});

it.each(["table", "column"])(
  "rejects injected import %s names before replacing rows",
  async (kind) => {
    const f = await fixture();
    const before = await captureApplicationRows(f.db);
    const payload = `card"; DROP TABLE namespace; --`;
    if (kind === "table") {
      f.input[payload] = f.input.card;
      delete f.input.card;
    } else {
      f.input.card[0][payload] = "injected";
    }

    await expect(f.run()).rejects.toThrow(/Import requires/);
    expect(await captureApplicationRows(f.db)).toEqual(before);
  },
);

it("imports all shared tables, records missing timestamps and replays changed row order without clocks", async () => {
  const f = await fixture(async (input, { context, bindings }) => {
    if (bindings.mode === "replay") input.tables.card.reverse();
    return importSharedRowsInTx(context.db, bindings, input.tables);
  });
  const base = f.input.card[0];
  f.input.card = [
    base,
    { ...base, id: "zero", created_at: 0, updated_at: 0 },
    { ...base, id: "historical", created_at: -100, updated_at: 0 },
    { ...base, id: "updated", created_at: 0, updated_at: 777 },
  ];
  let stamp = 123;
  f.now.mockImplementation(() => stamp++);
  const original = structuredClone(f.input);
  const local = await f.local();
  const recorded = await f.run();
  expect(recorded.invocation.input).toEqual({ tables: original });
  expect(recorded.result).toEqual(
    Object.fromEntries(Object.entries(f.input).map(([name, rows]) => [name, rows.length])),
  );
  expect(await f.cards()).toEqual([
    { id: "card", content: "Imported", created: 123, updated: 123, slot: null },
    { id: "historical", content: "Imported", created: -100, updated: -100, slot: null },
    { id: "updated", content: "Imported", created: 125, updated: 777, slot: null },
    { id: "zero", content: "Imported", created: 124, updated: 124, slot: null },
  ]);
  const rows = await captureApplicationRows(f.db);
  await f.capture.verify();
  const destination = await fixture(async (input, { context, bindings }) => {
    if (bindings.mode === "replay") input.tables.card.reverse();
    return importSharedRowsInTx(context.db, bindings, input.tables);
  });
  const replayed = await destination.run(original, recorded.generated);
  expect(replayed.generated).toEqual(recorded.generated);
  expect(replayed.invocation).toEqual(recorded.invocation);
  expect(await captureApplicationRows(destination.db)).toEqual(rows);
  expect(await destination.local()).toEqual(local);
  expect(f.input).toEqual(original);
  expect(f.now).toHaveBeenCalledTimes(3);
  expect(f.allocateId).not.toHaveBeenCalled();
  expect(await f.capture.runs()).toHaveLength(1);
  expect(await destination.capture.runs()).toHaveLength(1);
  expect(destination.now).not.toHaveBeenCalled();
  await destination.capture.verify();
});

it("owns every incoming row before a clock callback changes the handler's private input", async () => {
  let held: Rows;
  const f = await fixture((input, { context, bindings }) => {
    held = input.tables;
    return importSharedRowsInTx(context.db, bindings, input.tables);
  });
  f.input.card.push({ ...f.input.card[0], id: "later", created_at: 500, updated_at: 600 });
  f.now.mockImplementation(() => {
    held.card[1].content = "changed";
    held.card[1].created_at = 999;
    return 123;
  });
  const original = structuredClone(f.input);
  const group = await f.run();
  expect((await f.cards()).find(({ id }) => id === "later")).toMatchObject({
    content: "Imported",
    created: 500,
    updated: 600,
  });
  expect(group.invocation.input).toEqual({ tables: original });
  expect(f.now).toHaveBeenCalledOnce();
});

it("preserves historical timestamps and inventory placement without implicit repair", async () => {
  const f = await fixture();
  Object.assign(f.input.card[0], {
    created_at: Number.MAX_SAFE_INTEGER,
    updated_at: Number.MAX_SAFE_INTEGER - 1,
    inventory_id: "i",
    inventory_slot: 4,
  });
  const group = await f.run();
  expect((await f.cards())[0]).toMatchObject({
    created: Number.MAX_SAFE_INTEGER,
    updated: Number.MAX_SAFE_INTEGER - 1,
    slot: 4,
  });
  expect(group.generated).toEqual({});
  expect(f.now).not.toHaveBeenCalled();
  await f.capture.verify();
});

it("binds boolean cells as portable SQLite integers while preserving the request", async () => {
  const f = await fixture();
  f.input.namespace[0].is_default = true;
  f.input.layer[0].is_default = false;
  const group = await f.run();
  expect(await f.db.select({ value: sql<number>`is_default` }).from(sql`namespace`)).toEqual([
    { value: 1 },
  ]);
  expect(await f.db.select({ value: sql<number>`is_default` }).from(sql`layer`)).toEqual([
    { value: 0 },
  ]);
  expect(group.invocation.input).toEqual({ tables: f.input });
  await f.capture.verify();
});

const malformed = [
  [
    "missing table",
    (rows: Rows) => {
      delete rows.warp;
    },
  ],
  [
    "local table",
    (rows: Rows) => {
      rows.taskspace_local = [];
    },
  ],
  [
    "destination authority",
    (rows: Rows) => {
      rows.local_recovery_installation = [];
    },
  ],
  [
    "migration history",
    (rows: Rows) => {
      rows.__drizzle_migrations = [];
    },
  ],
  [
    "missing column",
    (rows: Rows) => {
      delete rows.namespace[0].name;
    },
  ],
  [
    "extra column",
    (rows: Rows) => {
      rows.card[0].extra = 1;
    },
  ],
  [
    "nested value",
    (rows: Rows) => {
      rows.card[0].content = {};
    },
  ],
  [
    "unsafe integer",
    (rows: Rows) => {
      rows.card[0].pos_x = Number.MAX_SAFE_INTEGER + 1;
    },
  ],
  [
    "malformed text",
    (rows: Rows) => {
      rows.card[0].content = "\ud800";
    },
  ],
  [
    "duplicate key",
    (rows: Rows) => {
      rows.card.push({ ...rows.card[0] });
    },
  ],
] as const;
it.each(malformed)(
  "rolls back caught %s errors and earlier writes before a fresh retry",
  async (_label, change) => {
    const f = await fixture(async (input, { context, bindings }) => {
      await context.db
        .update(schema.cardTable)
        .set({ content: "Earlier write" })
        .where(eq(schema.cardTable.id, "card"));
      try {
        return await importSharedRowsInTx(context.db, bindings, input.tables);
      } catch {}
    });
    const before = await captureApplicationRows(f.db);
    const local = await f.local();
    const invalid = structuredClone(f.input);
    change(invalid);
    await expect(f.run(invalid)).rejects.toThrow();
    expect(await captureApplicationRows(f.db)).toEqual(before);
    expect(await f.local()).toEqual(local);
    expect(await f.capture.runs()).toEqual([]);
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    await f.run();
    expect((await f.cards())[0].content).toBe("Imported");
    await f.capture.verify();
  },
);

it.each(["unbound replay", "zero clock", "foreign key", "completion"] as const)(
  "preserves shared rows, local metadata and history after %s failure",
  async (phase) => {
    const f = await fixture();
    const before = await captureApplicationRows(f.db);
    const local = await f.local();
    const input = structuredClone(f.input);
    if (phase === "foreign key") input.card[0].layer_id = "missing";
    if (phase === "zero clock") f.now.mockReturnValueOnce(0);
    await expect(
      f.run(
        input,
        phase === "unbound replay" ? {} : undefined,
        phase === "completion"
          ? async () => {
              throw new Error("completion failed");
            }
          : undefined,
      ),
    ).rejects.toThrow();
    expect(await captureApplicationRows(f.db)).toEqual(before);
    expect(await f.local()).toEqual(local);
    expect(await f.capture.runs()).toEqual([]);
    await f.run();
    expect((await f.cards())[0].created).toBe(123);
    await f.capture.verify();
  },
);

it("batches wide imports within adapter parameter limits and preserves IDs", async () => {
  const f = await fixture();
  const first = f.input.card[0];
  f.input.card = [
    first,
    ...Array.from({ length: 304 }, (_, index) => ({ ...first, id: `card-${index}` })),
  ];
  const group = await f.run();
  expect(group.result).toMatchObject({ card: 305 });
  expect(await f.cards()).toHaveLength(305);
  expect(f.now).toHaveBeenCalledTimes(305);
  expect(f.allocateId).not.toHaveBeenCalled();
  await f.capture.verify();
});

it("allows explicit empty shared imports without deleting local attachments", async () => {
  const f = await fixture();
  const local = await f.local();
  const empty = Object.fromEntries(Object.keys(f.input).map((name) => [name, []]));
  const group = await f.run(empty);
  expect(Object.values(group.result as Record<string, number>)).toEqual(Array(12).fill(0));
  expect(await captureApplicationRows(f.db)).toEqual([]);
  expect(await f.local()).toEqual(local);
  expect(f.now).not.toHaveBeenCalled();
});

it("requires the live owning action handle and provider before importing", async () => {
  const f = await fixture(async (input, { context }) => {
    try {
      await importSharedRowsInTx(
        context.db,
        createActionBindings({ mode: "record", allocateId: () => "unused", now: () => 123 }),
        input.tables,
      );
    } catch {}
  });
  const before = await captureApplicationRows(f.db);
  const provider = createActionBindings({
    mode: "record",
    allocateId: () => "unused",
    now: () => 123,
  });
  await expect(
    withTx(f.db, (tx) => importSharedRowsInTx(tx, provider, f.input)),
  ).rejects.toBeInstanceOf(ActionScopeRequiredError);
  await expect(f.run()).rejects.toBeInstanceOf(ActionScopeRequiredError);
  expect(await captureApplicationRows(f.db)).toEqual(before);
  expect(await f.capture.runs()).toEqual([]);
});
