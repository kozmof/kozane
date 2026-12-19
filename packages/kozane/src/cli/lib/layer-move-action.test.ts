import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  runActionGroup,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext } from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../test-utils/db.js";
import {
  installCapturePrototype,
  captureApplicationRows,
} from "../../test-utils/action-capture.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../core/src/database.js";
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

async function fixture(captured = true) {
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
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => "reorder-child");
  const now = vi.fn(() => {
    throw Error("Reorder must not allocate clocks");
  });
  const bindings = () => createActionBindings({ mode: "record", allocateId: allocate, now });
  const persistence = (runId = "cli-move"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parentId) => hooks.leave(tx as unknown as SourceTx, id, parentId),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = () => ({ id: "cli-root", bindings: bindings(), persistence: persistence() });
  const run = (overrides: Partial<Parameters<typeof moveLayerWithActions>[0]> = {}) =>
    moveLayerWithActions({
      db,
      context: value,
      layer: "Draft",
      direction: "up",
      recording: recording(),
      ...overrides,
    });
  const state = async () => ({
    rows: await captureApplicationRows(source),
    local: await db.values(
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
    ),
    runs: history ? await history.runs() : [],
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
    allocate,
    now,
    run,
    state,
    order,
    recording,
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
              id: "reorder-child",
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
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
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
  expect(f.allocate).not.toHaveBeenCalled();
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
    expect(f.allocate).not.toHaveBeenCalled();
  },
);

it("preserves ambiguous case-folded layer names", async () => {
  const f = await fixture(false);
  await f.db
    .insert(layerTable)
    .values({ id: "ambiguous", namespaceId: namespace, name: "dRaFt", position: 3 });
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
    if (failure === "SQL")
      await f.db.run(
        sql`CREATE TRIGGER fail_layer_move BEFORE UPDATE OF position ON layer BEGIN SELECT RAISE(ABORT,'Reorder refused'); END`,
      );
    if (failure === "commit") {
      await f.db.run(sql`CREATE TABLE layer_move_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE layer_move_child(id TEXT REFERENCES layer_move_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await f.db.run(
        sql`CREATE TRIGGER fail_layer_move AFTER UPDATE OF position ON layer BEGIN INSERT INTO layer_move_child VALUES('missing'); END`,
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
    await expect(f.run({ recording })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_layer_move`);
    await f.run();
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  },
);

it("replays full resolved IDs without repeating CLI name and default resolution", async () => {
  const f = await fixture();
  const { group } = await f.run();
  await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
  for (const [runId, invocation] of [
    [
      "rename",
      {
        id: "rename-root",
        kind: "layers.rename",
        contractVersion: 3,
        input: { args: { namespaceId: namespace, layerId: ids[1] }, body: { name: "Renamed" } },
      },
    ],
    [
      "default",
      {
        id: "default-root",
        kind: "namespaces.setDefault",
        contractVersion: 3,
        input: { args: { namespaceId: other } },
      },
    ],
  ] as const)
    await runActionGroup({
      db: f.db,
      registry: f.registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation,
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected ID");
        },
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence(runId),
    });
  await withActionReplayTransaction(f.db, async (session) => {
    await session.replay({
      registry: f.registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence("replayed-move"),
    });
  });
  expect(await f.order()).toEqual([ids[0], ids[2], ids[1]]);
  expect(f.allocate).toHaveBeenCalledOnce();
  expect(f.now).not.toHaveBeenCalled();
  await f.history!.verify();
});

it("owns request fields and persistence hooks before entering the boundary", async () => {
  const f = await fixture(),
    recording = f.recording();
  const request = { db: f.db, context: value, layer: "Draft", direction: "up", recording };
  const enter = recording.persistence.enter;
  Object.assign(recording.persistence, {
    enter: async (...args: Parameters<typeof enter>) => {
      await enter(...args);
      request.layer = "Base";
      request.direction = "down";
      Object.assign(recording.persistence, {
        complete: async () => {
          throw Error("Changed hooks");
        },
      });
    },
  });
  expect((await moveLayerWithActions(request)).resolvedId).toBe(ids[1]);
  expect(await f.order()).toEqual([ids[0], ids[2], ids[1]]);
  await f.history!.verify();
});

it("requires capture hooks when persistent guards are installed", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ recording: undefined })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});

it("runs ordinary workspaces through the action boundary without installing capture", async () => {
  const f = await fixture(false);
  const result = await moveLayerWithActions({
    db: f.db,
    context: value,
    layer: "Draft",
    direction: "up",
  });
  expect(result.group.executions.map(({ kind }) => kind)).toEqual([
    "system.compose",
    "layers.reorder",
  ]);
  expect(await f.order()).toEqual([ids[0], ids[2], ids[1]]);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
