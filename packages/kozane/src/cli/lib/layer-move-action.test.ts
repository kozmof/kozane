import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  withActionReplayTransaction,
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
import { namespaceTable, layerTable } from "../../db/schema.js";
import { moveLayerWithActions } from "./layer-move-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const ids = [
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
];
const foreign = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const value = createServiceContext();

async function fixture(captured = true, beforeCapture?: (db: SourceDB) => Promise<void>) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.insert(namespaceTable).values([
    { id: namespace, name: "Main", isDefault: true },
    { id: other, name: "Other" },
  ]);
  await db.insert(layerTable).values([
    ...ids.map((id, position) => ({
      id,
      namespaceId: namespace,
      name: ["Base", "Draft", "Top"][position],
      position,
      isDefault: position === 0,
    })),
    { id: foreign, namespaceId: other, name: "Draft", position: 0, isDefault: true },
  ]);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9007199254740993)`,
  );
  await beforeCapture?.(source);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "cli-layer-replay") => history!.persistence(id);
  const run = (overrides: Partial<Parameters<typeof moveLayerWithActions>[0]> = {}) =>
    moveLayerWithActions({
      db,
      context: value,
      layer: "Draft",
      direction: "up",
      ...overrides,
    });
  const state = async () => ({
    rows: await captureApplicationRows(source),
    local: await db.values(
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
    ),
    writer: await captureHistoryWriterState(source),
    marker: history ? await history.marker() : [],
  });
  const order = async () =>
    (
      await db
        .select({ id: layerTable.id })
        .from(layerTable)
        .where(sql`${layerTable.namespaceId}=${namespace}`)
        .orderBy(layerTable.position, layerTable.id)
    ).map(({ id }) => id);
  const recover = async () => {
    throw Error("Unexpected local recovery");
  };
  const registry = createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  return {
    db,
    source,
    history,
    run,
    state,
    order,
    persistence,
    registry,
  };
}

it.each(["Draft", "DRAFT", "bbbbbbb", ids[1]])(
  "records a resolved reorder intent for reference %s",
  async (layer) => {
    const f = await fixture(),
      before = await f.state();
    const result = await f.run({ layer, namespace: "1111111" });
    expect(result).toMatchObject({
      namespaceId: namespace,
      resolvedId: ids[1],
      ids,
      target: 2,
      reordered: [ids[0], ids[2], ids[1]],
    });
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        args: {},
        body: {
          children: [
            {
              id: result.group.executions[1].id,
              path: ["reorder"],
              kind: "layers.reorder",
              input: {
                args: { namespaceId: namespace },
                body: { layerIds: [ids[0], ids[2], ids[1]] },
              },
            },
          ],
        },
      },
    });
    expect(result.group.executions.map(({ kind }) => kind)).toEqual([
      "system.compose",
      "layers.reorder",
    ]);
    expect(await f.order()).toEqual([ids[0], ids[2], ids[1]]);
    expect((await f.state()).local).toEqual(before.local);
    expect((await f.db.select().from(layerTable)).find(({ id }) => id === foreign)).toMatchObject({
      position: 0,
      name: "Draft",
    });
    expect(Object.values(result.group.generated)).toEqual([
      { type: "child-id", value: result.group.executions[1].id },
    ]);
    expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  },
);

it("moves one step down with the existing CLI ordering", async () => {
  const f = await fixture();
  expect((await f.run({ direction: "down" })).target).toBe(0);
  expect(await f.order()).toEqual([ids[1], ids[0], ids[2]]);
  await f.history!.verify();
});

it.each([
  ["Top", "up", "top"],
  ["Base", "down", "bottom"],
])("refuses moving %s %s before allocating a child", async (layer, direction, boundary) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ layer, direction })).rejects.toThrow(`already at the ${boundary}`);
  expect(await f.state()).toEqual(before);
});

it.each(["direction", "namespace"])(
  "refuses an invalid %s without publishing history",
  async (field) => {
    const f = await fixture(),
      before = await f.state();
    await expect(
      f.run(field === "direction" ? { direction: "sideways" } : { namespace: "missing" }),
    ).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  },
);

it("preserves ambiguous case-folded layer names", async () => {
  const f = await fixture(true, async (db) => {
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position) VALUES('ambiguous',${namespace},'dRaFt',3)`,
    );
  });
  const before = await f.state();
  await expect(
    moveLayerWithActions({ db: f.db, context: value, layer: "draft", direction: "up" }),
  ).rejects.toThrow("Ambiguous layer name");
  expect(await f.state()).toEqual(before);
});

it.each(["SQL", "capture", "commit"] as const)(
  "rolls back rows and history after %s failure and retries fresh",
  async (failure) => {
    const f = await fixture();
    const options = { db: f.db, context: value, layer: "Draft", direction: "up" };
    if (failure === "SQL")
      f.history!.after.enter = async (tx, entry) => {
        if (entry.parentId !== null)
          await tx.run(
            sql`CREATE TRIGGER fail_layer_move BEFORE UPDATE OF position ON layer BEGIN SELECT RAISE(ABORT,'Reorder refused'); END`,
          );
      };
    if (failure === "capture")
      f.history!.publication.run = async () => {
        throw Error("Capture refused");
      };
    if (failure === "commit") {
      options.db = createDatabaseAdapter(Object.create(f.db), {
        read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
        write: (operation) =>
          withTx(f.db, async (tx) => {
            await operation(tx);
            throw Error("Commit refused");
          }),
      });
      bindCapturedServiceFixture(options.db);
    }
    const before = await f.state(),
      attempt = moveLayerWithActions(options);
    if (failure === "SQL") {
      const cause = await attempt.then(
          () => undefined,
          (error: unknown) => error,
        ),
        messages: string[] = [],
        seen = new Set<unknown>();
      for (let error = cause; error instanceof Error && !seen.has(error); ) {
        seen.add(error);
        messages.push(error.message);
        error = "cause" in error ? error.cause : undefined;
      }
      expect(messages.join("\n")).toContain("Reorder refused");
    } else
      await expect(attempt).rejects.toThrow(
        failure === "capture" ? "Capture refused" : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.publication.run = undefined;
    await f.run();
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);

it("replays full resolved IDs without repeating CLI name and default resolution", async () => {
  const f = await fixture();
  const { group } = await f.run();
  const target = await fixture(true, async (db) => {
    await db.run(sql`UPDATE layer SET name='Renamed' WHERE id=${ids[1]}`);
    await db.run(sql`UPDATE namespace SET is_default=CASE WHEN id=${other} THEN 1 ELSE 0 END`);
  });
  await withActionReplayTransaction(target.db, async (session) => {
    await session.replay({
      registry: target.registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replayed-move"),
    });
  });
  expect(await target.order()).toEqual([ids[0], ids[2], ids[1]]);
  expect((await target.db.values(sql`SELECT name FROM layer WHERE id=${ids[1]}`))[0][0]).toBe(
    "Renamed",
  );
  await target.history!.verify();
});

it("owns request fields and context before host admission yields", async () => {
  const f = await fixture(),
    context = { ...value },
    request = { db: f.db, context, layer: "Draft", direction: "up" };
  f.history!.after.enter = async (_tx, entry) => {
    if (entry.parentId === null) {
      request.layer = "Base";
      request.direction = "down";
      context.canvasWidth = 1;
    }
  };
  expect((await moveLayerWithActions(request)).resolvedId).toBe(ids[1]);
  expect(await f.order()).toEqual([ids[0], ids[2], ids[1]]);
  await f.history!.verify();
});

it("refuses layer movement without a host before resolving references", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(f.run()).rejects.toThrow("Managed CLI writes require an enrolled action host");
  expect(await f.state()).toEqual(before);
});

it("uses distinct UUIDv7 root and child identities with durable capture", async () => {
  const f = await fixture(),
    result = await f.run(),
    identities = [result.group.invocation.id, result.group.executions[1].id];
  expect(new Set(identities).size).toBe(2);
  for (const id of identities)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(Object.values(result.group.generated)).toEqual([
    { type: "child-id", value: identities[1] },
  ]);
  expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});

it("reads request fields once and ignores the removed recording option", async () => {
  const f = await fixture(),
    options = { db: f.db, context: value, layer: "Draft", direction: "up", namespace: "1111111" },
    reads = {
      db: vi.fn(() => f.db),
      context: vi.fn(() => value),
      layer: vi.fn(() => "Draft"),
      direction: vi.fn(() => "up"),
      namespace: vi.fn(() => "1111111"),
    },
    removed = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  Object.defineProperties(
    options,
    Object.fromEntries(Object.entries(reads).map(([key, get]) => [key, { get }])),
  );
  Object.defineProperty(options, "recording", { get: removed });
  await moveLayerWithActions(options);
  for (const get of Object.values(reads)) expect(get).toHaveBeenCalledTimes(1);
  expect(removed).not.toHaveBeenCalled();
  expect(f.history!.groups).toHaveLength(1);
  await f.history!.verify();
});

it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors after rollback",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(f.run()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
    f.history!.after[hook] = undefined;
    await f.run();
    await f.history!.verify();
  },
);
