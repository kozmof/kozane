import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { createTestDB } from "../../test-utils/db.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import { createDatabaseAdapter, withTx, type DB, type DatabaseHandle } from "@kozane/core/database";
import { DEFAULT_PARTITION_NAME } from "@kozane/core";
import { layers, partitions, scopes, createServiceContext } from "@kozane/core/services";
import {
  createActionBindings,
  createServiceActionRegistryV8,
  withActionRecordingTransaction,
  type ActionInputsV8,
  type ActionRecordingSession,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { createNamespace } from "./namespace.js";
import { getAllLayers } from "./layer.js";
import { getAllPartitions } from "./partition.js";
import { getScope } from "./scope.js";
import { getScopeAreasInNamespace } from "./scope-area.js";

/** Refuse direct DB mutations so the test verifies the real adapter transaction boundary. */
function transactionalOnly(db: DB) {
  const handle = new Proxy(db, {
    get(target, property) {
      if (["insert", "update", "delete", "run"].includes(String(property)))
        return () => {
          throw new Error("Service bypassed adapter.write");
        };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return createDatabaseAdapter(handle as DatabaseHandle, {
    write: (operation) => withTx(db, operation),
    read: async () => {
      throw new Error("Fixture does not use adapter.read");
    },
  });
}

async function recording(db: DB) {
  const history = bindCapturedServiceFixture(db);
  await history.initialize();
  const recover = async () => {
    throw Error("Service boundary checks do not recover files");
  };
  const registry = createServiceActionRegistryV8({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  return {
    history,
    record: <K extends keyof ActionInputsV8>(
      session: ActionRecordingSession,
      id: string,
      kind: K,
      input: ActionInputsV8[K],
    ) =>
      session.record({
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        bindings: createActionBindings({
          mode: "record",
          allocateId: uuidv7,
          now: () => 1700000000,
        }),
        invocation: { id, kind, contractVersion: 8, input },
        createContext: (actions, db) => ({ actions, db, value: createServiceContext() }),
        ...history.persistence(id),
      }),
  };
}

it("routes layer, partition, scope and area writes through the adapter transaction", async () => {
  const db = await createTestDB();
  const namespaceId = await createNamespace({ db, name: "main" });
  const guarded = transactionalOnly(db);
  const context = createServiceContext();
  const layer = await layers.create(guarded, context, namespaceId, { name: "Draft" });
  await layers.rename(guarded, context, namespaceId, layer.id, { name: "Final" });
  expect((await getAllLayers({ db, namespaceId })).find(({ id }) => id === layer.id)?.name).toBe(
    "Final",
  );
  const partition = await partitions.create(guarded, context, namespaceId, { name: "Inbox" });
  await partitions.rename(guarded, context, namespaceId, partition.id, { name: "Archive" });
  expect(
    (await getAllPartitions({ db, namespaceId })).find(({ id }) => id === partition.id)?.name,
  ).toBe("Archive");
  const scope = await scopes.create(guarded, context, { name: "Scope" });
  await scopes.rename(guarded, context, namespaceId, scope.id, { name: "Renamed" });
  expect((await getScope({ db, scopeId: scope.id }))?.name).toBe("Renamed");
  const area = await scopes.createArea(guarded, context, namespaceId, scope.id, {
    posX: 0,
    posY: 0,
    width: 100,
    height: 100,
  });
  await scopes.updateArea(guarded, context, namespaceId, scope.id, area.id, {
    posX: 10,
    posY: 20,
    width: 200,
    height: 200,
  });
  expect(await getScopeAreasInNamespace({ db, namespaceId })).toMatchObject([
    { id: area.id, posX: 10, posY: 20 },
  ]);
  await scopes.removeArea(guarded, context, namespaceId, scope.id, area.id);
  expect(await getScopeAreasInNamespace({ db, namespaceId })).toEqual([]);
});

it("keeps captured creation and rename within a caller's rollback boundary", async () => {
  const db = await createTestDB();
  const namespaceId = await createNamespace({ db, name: "main" });
  const context = createServiceContext();
  const layer = await layers.create(db, context, namespaceId, { name: "Keep layer" });
  const partition = await partitions.create(db, context, namespaceId, { name: "Keep partition" });
  const scope = await scopes.create(db, context, { name: "Keep scope" });
  const f = await recording(db);
  const before = await f.history.verify();
  await expect(
    withActionRecordingTransaction(db, async (session) => {
      await f.record(session, "rename-layer", "layers.rename", {
        args: { namespaceId, layerId: layer.id },
        body: { name: "Changed layer" },
      });
      await f.record(session, "rename-partition", "partitions.rename", {
        args: { namespaceId, partitionId: partition.id },
        body: { name: "Changed partition" },
      });
      await f.record(session, "rename-scope", "scopes.rename", {
        args: { namespaceId, scopeId: scope.id },
        body: { name: "Changed scope" },
      });
      await f.record(session, "create-layer", "layers.create", {
        args: { namespaceId },
        body: { name: "Discard layer" },
      });
      await f.record(session, "create-partition", "partitions.create", {
        args: { namespaceId },
        body: { name: "Discard partition" },
      });
      const created = await f.record(session, "create-scope", "scopes.create", {
        args: { namespaceId },
        body: { name: "Discard scope" },
      });
      const temporaryScope = created.result as Awaited<ReturnType<typeof scopes.create>>;
      const createdArea = await f.record(session, "create-area", "scopes.createArea", {
        args: { namespaceId, scopeId: temporaryScope.id },
        body: { posX: 0, posY: 0, width: 100, height: 100 },
      });
      const area = createdArea.result as Awaited<ReturnType<typeof scopes.createArea>>;
      await f.record(session, "update-area", "scopes.updateArea", {
        args: { namespaceId, scopeId: temporaryScope.id, areaId: area.id },
        body: { posX: 10, posY: 20, width: 200, height: 200 },
      });
      throw new Error("Abort composed writes");
    }),
  ).rejects.toThrow("Abort composed writes");
  expect((await getAllLayers({ db, namespaceId })).map(({ name }) => name)).toEqual([
    "Base",
    "Keep layer",
  ]);
  expect((await getAllPartitions({ db, namespaceId })).map(({ name }) => name)).toEqual([
    DEFAULT_PARTITION_NAME,
    "Keep partition",
  ]);
  expect((await getScope({ db, scopeId: scope.id }))?.name).toBe("Keep scope");
  expect(await getScopeAreasInNamespace({ db, namespaceId })).toEqual([]);
  expect(await f.history.verify()).toEqual(before);
  expect(await db.values(sql`SELECT id FROM action`)).toEqual([]);
});

it("rolls back an area removal when the caller's transaction fails", async () => {
  const db = await createTestDB();
  const namespaceId = await createNamespace({ db, name: "main" });
  const context = createServiceContext();
  const scope = await scopes.create(db, context, { name: "scope" });
  const area = await scopes.createArea(db, context, namespaceId, scope.id, {
    posX: 0,
    posY: 0,
    width: 100,
    height: 100,
  });
  const f = await recording(db);
  const before = await f.history.verify();
  await expect(
    withActionRecordingTransaction(db, async (session) => {
      await f.record(session, "remove-area", "scopes.removeArea", {
        args: { namespaceId, scopeId: scope.id, areaId: area.id },
      });
      throw new Error("Abort removal");
    }),
  ).rejects.toThrow("Abort removal");
  expect(await getScopeAreasInNamespace({ db, namespaceId })).toMatchObject([{ id: area.id }]);
  expect(await f.history.verify()).toEqual(before);
  expect(await db.values(sql`SELECT id FROM action`)).toEqual([]);
});

it("rolls back and retries recorded layer ordering, structural removal and local bookkeeping through one caller-owned writer", async () => {
  const db = await createTestDB();
  const namespaceId = await createNamespace({ db, name: "main" });
  const [baseLayer] = await getAllLayers({ db, namespaceId });
  const [basePartition] = await getAllPartitions({ db, namespaceId });
  const context = createServiceContext();
  const draftLayer = await layers.create(db, context, namespaceId, { name: "Remove layer" });
  const draftPartition = await partitions.create(db, context, namespaceId, {
    name: "Remove partition",
  });
  for (const [id, partitionId, layerId, zIndex] of [
    ["kept", basePartition.id, baseLayer.id, 10],
    ["moved", draftPartition.id, draftLayer.id, 2],
  ] as const)
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,created_at,updated_at) VALUES(${id},${partitionId},${layerId},${id},${zIndex},1600000000,1600000001)`,
    );
  const f = await recording(db);
  const before = await f.history.verify();
  let writers = 0;
  const owning = createDatabaseAdapter(new Proxy(db, {}), {
    write: (work) => {
      writers++;
      return withTx(db, work);
    },
    read: async () => {
      throw Error("Recording uses the owning writer");
    },
  });
  const failure = Error("Refuse outer structural commit");
  const run = (refuse: boolean) =>
    withActionRecordingTransaction(owning, async (session) => {
      const created = await f.record(session, "create-layer", "layers.create", {
        args: { namespaceId },
        body: { name: "Recorded layer" },
      });
      await f.record(session, "create-partition", "partitions.create", {
        args: { namespaceId },
        body: { name: "Recorded partition" },
      });
      await f.record(session, "reorder-layers", "layers.reorder", {
        args: { namespaceId },
        body: { layerIds: [(created.result as { id: string }).id, draftLayer.id, baseLayer.id] },
      });
      await f.record(session, "remove-layer", "layers.remove", {
        args: { namespaceId, layerId: draftLayer.id },
      });
      await f.record(session, "remove-partition", "partitions.remove", {
        args: { namespaceId, partitionId: draftPartition.id },
      });
      await session.db.run(
        sql`INSERT INTO taskspace_local VALUES('retained-local','Local only','workspace_relative',9007199254740993)`,
      );
      if (refuse) throw failure;
    });
  await expect(run(true)).rejects.toBe(failure);
  expect(writers).toBe(1);
  expect(await f.history.verify()).toEqual(before);
  expect(await db.values(sql`SELECT id FROM action`)).toEqual([]);
  expect(await db.values(sql`SELECT taskspace_id FROM taskspace_local`)).toEqual([]);
  await run(false);
  expect(writers).toBe(2);
  expect((await getAllLayers({ db, namespaceId })).map(({ name }) => name)).toContain(
    "Recorded layer",
  );
  expect((await getAllPartitions({ db, namespaceId })).map(({ name }) => name)).toContain(
    "Recorded partition",
  );
  expect((await db.values(sql`SELECT id FROM action ORDER BY id`)).map((row) => row[0])).toEqual([
    "create-layer",
    "create-partition",
    "remove-layer",
    "remove-partition",
    "reorder-layers",
  ]);
  expect(
    (
      await db.values(
        sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id='retained-local'`,
      )
    ).map((row) => [row[0], row[1]]),
  ).toEqual([["Local only", "9007199254740993"]]);
  expect((await getAllLayers({ db, namespaceId })).map(({ name }) => name)).toEqual([
    "Recorded layer",
    "Base",
  ]);
  expect((await getAllPartitions({ db, namespaceId })).map(({ name }) => name)).not.toContain(
    "Remove partition",
  );
  expect(
    (
      await db.values(
        sql`SELECT id,partition_id,layer_id,z_index,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
      )
    ).map((row) => Array.from(row)),
  ).toEqual([
    ["kept", basePartition.id, baseLayer.id, 10, "1600000000", "1600000001"],
    ["moved", basePartition.id, baseLayer.id, 11, "1600000000", "1600000001"],
  ]);
  await f.history.verify();
  expect(await f.history.marker()).toEqual([]);
});

it("rolls back and retries taskspace lifecycle and card batches in a caller-owned session", async () => {
  const db = await createTestDB();
  const namespaceId = await createNamespace({ db, name: "main" });
  const [partition] = await getAllPartitions({ db, namespaceId });
  const [layer] = await getAllLayers({ db, namespaceId });
  const scope = await scopes.create(db, createServiceContext(), { name: "Batch scope" });
  const f = await recording(db);
  const before = await f.history.verify();
  let writers = 0;
  const owning = createDatabaseAdapter(new Proxy(db, {}), {
    write: (work) => {
      writers++;
      return withTx(db, work);
    },
    read: async () => {
      throw Error("Recording uses the owning writer");
    },
  });
  const failure = Error("Refuse caller-owned lifecycle commit");
  const run = (refuse: boolean) =>
    withActionRecordingTransaction(owning, async (session) => {
      const created = await f.record(session, "create-exact", "taskspaces.createExact", {
        args: { namespaceId },
        body: { name: " Exact ", scopeId: null },
      });
      const taskspace = created.result as { id: string; name: string };
      expect(taskspace.name).toBe(" Exact ");
      const batch = await f.record(session, "create-batch", "cards.createBatch", {
        args: { namespaceId },
        body: {
          partitionId: partition.id,
          layerId: layer.id,
          scopeId: scope.id,
          contents: ["One", "Two"],
        },
      });
      const ids = (batch.result as { ids: string[] }).ids;
      expect(
        (await session.db.values(sql`SELECT card_id FROM scope_rel ORDER BY card_id`)).map(
          (row) => row[0],
        ),
      ).toEqual([...ids].sort());
      await f.record(session, "remove-members", "scopes.removeMembers", {
        args: { namespaceId, scopeId: scope.id },
        body: { cardIds: [ids[0]] },
      });
      expect(
        (await session.db.values(sql`SELECT card_id FROM scope_rel`)).map((row) => row[0]),
      ).toEqual([ids[1]]);
      await expect(
        f.record(session, "invalid-members", "scopes.addMembers", {
          args: { namespaceId, scopeId: scope.id },
          body: { cardIds: [ids[0], ...ids] },
        }),
      ).rejects.toThrow("cardIds must be unique");
      expect(
        (await session.db.values(sql`SELECT card_id FROM scope_rel`)).map((row) => row[0]),
      ).toEqual([ids[1]]);
      await f.record(session, "add-members", "scopes.addMembers", {
        args: { namespaceId, scopeId: scope.id },
        body: { cardIds: ids },
      });
      await session.db.run(
        sql`INSERT INTO taskspace_local VALUES(${taskspace.id},'Local attachment','workspace_relative',9007199254740993)`,
      );
      const renamed = await f.record(session, "rename-taskspace", "taskspaces.rename", {
        args: { namespaceId, taskspaceId: taskspace.id },
        body: { name: " Renamed " },
      });
      expect(renamed.result).toMatchObject({ id: taskspace.id, name: "Renamed" });
      await f.record(session, "remove-taskspace", "taskspaces.remove", {
        args: { namespaceId, taskspaceId: taskspace.id },
      });
      if (refuse) throw failure;
      return taskspace.id;
    });
  await expect(run(true)).rejects.toBe(failure);
  expect(writers).toBe(1);
  expect(await f.history.verify()).toEqual(before);
  expect(await db.values(sql`SELECT id FROM action`)).toEqual([]);
  expect(await db.values(sql`SELECT taskspace_id FROM taskspace_local`)).toEqual([]);
  expect(await db.values(sql`SELECT id FROM card`)).toEqual([]);
  expect(await db.values(sql`SELECT id FROM inventory`)).toEqual([]);
  expect(await db.values(sql`SELECT card_id FROM scope_rel`)).toEqual([]);

  const id = await run(false);
  expect(writers).toBe(2);
  expect(await db.values(sql`SELECT id FROM taskspace`)).toEqual([]);
  expect(
    (await db.values(sql`SELECT content FROM card ORDER BY content`)).map((row) => row[0]),
  ).toEqual(["One", "Two"]);
  expect(
    (await db.values(sql`SELECT scope_id,card_id FROM scope_rel ORDER BY card_id`)).map((row) => [
      row[0],
      row[1],
    ]),
  ).toEqual(
    (await db.values(sql`SELECT id FROM card ORDER BY id`)).map((row) => [scope.id, row[0]]),
  );
  expect(
    (
      await db.values(sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`)
    ).map((row) => [row[0], row[1], row[2]]),
  ).toEqual([[id, "Local attachment", "9007199254740993"]]);
  expect((await db.values(sql`SELECT id FROM action ORDER BY id`)).map((row) => row[0])).toEqual([
    "add-members",
    "create-batch",
    "create-exact",
    "remove-members",
    "remove-taskspace",
    "rename-taskspace",
  ]);
  await f.history.verify();
  expect(await f.history.marker()).toEqual([]);
});

it("commits card creation, editing, placement, deletion and local bookkeeping after an outer rollback and fresh retry", async () => {
  const db = await createTestDB();
  const namespaceId = await createNamespace({ db, name: "main" });
  const [partition] = await getAllPartitions({ db, namespaceId });
  const [layer] = await getAllLayers({ db, namespaceId });
  for (const id of ["kept", "removed"])
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,created_at,updated_at) VALUES(${id},${partition.id},${layer.id},${id},0,0,1600000000,1600000001)`,
    );
  const scope = await scopes.create(db, createServiceContext(), { name: "Card scope" });
  const f = await recording(db);
  const before = await f.history.verify();
  const failure = Error("Refuse outer card commit");
  const run = (refuse: boolean) =>
    withActionRecordingTransaction(db, async (session) => {
      await f.record(session, "position-card", "cards.updatePositions", {
        args: { namespaceId },
        body: { positions: [{ cardId: "kept", posX: 100, posY: 200 }] },
      });
      const created = await f.record(session, "create-card", "cards.create", {
        args: { namespaceId },
        body: { partitionId: partition.id, content: "Created", scopeId: scope.id },
      });
      const id = (created.result as { id: string }).id;
      await f.record(session, "update-card", "cards.update", {
        args: { namespaceId, cardId: id },
        body: { content: "Edited" },
      });
      await f.record(session, "delete-card", "cards.removeOne", {
        args: { namespaceId, cardId: "removed" },
      });
      await session.db.run(
        sql`INSERT INTO taskspace_local VALUES('host-local','Retained','workspace_relative',9007199254740993)`,
      );
      if (refuse) throw failure;
      return id;
    });
  await expect(run(true)).rejects.toBe(failure);
  expect(await f.history.verify()).toEqual(before);
  expect(await db.values(sql`SELECT id FROM action`)).toEqual([]);
  expect(await db.values(sql`SELECT taskspace_id FROM taskspace_local`)).toEqual([]);
  expect(
    (await db.values(sql`SELECT id,pos_x,pos_y FROM card ORDER BY id`)).map((row) => [
      row[0],
      row[1],
      row[2],
    ]),
  ).toEqual([
    ["kept", 0, 0],
    ["removed", 0, 0],
  ]);
  expect(await db.values(sql`SELECT card_id FROM scope_rel`)).toEqual([]);
  const id = await run(false);
  expect(
    (await db.values(sql`SELECT scope_id,card_id FROM scope_rel`)).map((row) => [row[0], row[1]]),
  ).toEqual([[scope.id, id]]);
  expect(
    (
      await db.values(
        sql`SELECT id,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id='kept'`,
      )
    ).map((row) => [row[0], row[1], row[2], row[3], row[4]]),
  ).toEqual([["kept", 100, 200, "1600000000", "1600000001"]]);
  expect(
    (
      await db.values(
        sql`SELECT id,content,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id=${id}`,
      )
    ).map((row) => [row[0], row[1], row[2], row[3]]),
  ).toEqual([[id, "Edited", "1700000000", "1700000000"]]);
  expect((await db.values(sql`SELECT id FROM action ORDER BY id`)).map((row) => row[0])).toEqual([
    "create-card",
    "delete-card",
    "position-card",
    "update-card",
  ]);
  expect(
    (await db.values(sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local`)).map(
      (row) => [row[0], row[1]],
    ),
  ).toEqual([["Retained", "9007199254740993"]]);
  await f.history.verify();
  expect(await f.history.marker()).toEqual([]);
});
