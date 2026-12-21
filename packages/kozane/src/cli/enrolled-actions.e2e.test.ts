import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { sql, type SQL } from "drizzle-orm";
import {
  enrollEmptyActionWorkspace,
  createActionBindings,
  createActionHistoryCaptureHooks,
  runActionGroup,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { createServiceContext, type DB, type Tx } from "../db/database.js";
import type { DB as SourceDB } from "../../../core/src/database.js";
import { defineActionRegistry } from "../../../core/src/actions/registry.js";
import { openServiceFixtureDb as openServiceDb } from "../test-utils/service-database.js";
import { openDb as openRawDb, type OpenedDb } from "../db/client.js";
import { migrateNodeDatabase } from "../db/tx.js";
import { fileDbUrl } from "../lib/db-url.js";
import { storeImage, imageDirectory, prepareImageDeletion } from "../lib/server/image-assets.js";
import { captureHistoryWriterState } from "../test-utils/action-history-writer.js";
import { defaultConfig } from "./lib/config.js";
import { seedNamespaceWithActions } from "./lib/namespace-seed-action.js";
import { changeNamespaceWithActions, deleteNamespaceWithActions } from "./lib/namespace-action.js";
import { changeStructureWithActions } from "./lib/structure-action.js";
import { assignCardsWithActions } from "./lib/card-assignment-action.js";
import { moveCardWithActions, editCardWithActions } from "./lib/card-change-action.js";
import { completeImageUploadsInTx } from "../db/api/image-upload.js";
import { createCardWithActions } from "./lib/card-create-action.js";
import { createCardBatchWithActions } from "./lib/card-batch-action.js";
import { moveCardsWithActions } from "./lib/card-namespace-action.js";
import { deleteCardsWithActions } from "./lib/card-delete-action.js";
import { repairInventoriesWithActions } from "./lib/inventory-repair-action.js";
import { reattachTaskspaceWithActions } from "./lib/taskspace-reattach-action.js";
import { pruneTaskspaceWithActions } from "./lib/taskspace-prune-action.js";
import { moveLayerWithActions } from "./lib/layer-move-action.js";
import { changeScopeWithActions, createScopeWithActions } from "./lib/scope-action.js";
import { createWarpWithActions, createInventoryWithActions } from "./lib/resource-create-action.js";
import { deleteWarpWithActions } from "./lib/warp-delete-action.js";
import { changeInventoryWithActions } from "./lib/inventory-action.js";
import { transferInventoryWithActions } from "./lib/inventory-transfer-action.js";
import { glueCardsWithActions, unglueCardsWithActions } from "./lib/card-glue-action.js";
import { prepareCliReferenceAction, runHostedCliAction } from "./lib/reference-action.js";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const identity = { workspaceId: "workspace", deviceId: "device", epochId: "epoch" };
const context = createServiceContext();
const roots: string[] = [],
  connections: OpenedDb[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const connection of connections.splice(0)) connection.close();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
const rows = async (db: DB, query: SQL) => (await db.values(query)).map((row) => Array.from(row));
const state = (db: DB) => captureHistoryWriterState(db as unknown as SourceDB);
async function fixture(enrolled = true) {
  const root = await fs.mkdtemp(join(tmpdir(), "kozane-enrolled-cli-"));
  roots.push(root);
  await fs.mkdir(join(root, ".kozane"));
  await fs.writeFile(
    join(root, ".kozane", "config.json"),
    JSON.stringify(defaultConfig("Captured CLI")),
  );
  const opened = await openServiceDb(fileDbUrl(join(root, ".kozane", "kozane.db")));
  connections.push(opened);
  await migrateNodeDatabase(opened.db, { migrationsFolder: resolve("drizzle") });
  if (enrolled) await enrollEmptyActionWorkspace(opened.db, identity);
  return { root, db: opened.db };
}
const imageBytes = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
);
async function upload(f: Awaited<ReturnType<typeof fixture>>) {
  const url = await storeImage(f.root, f.db, "drawing.svg", imageBytes);
  const filename = String(
    (
      await f.db.values(sql`SELECT filename FROM local_image_upload ORDER BY rowid DESC LIMIT 1`)
    )[0][0],
  );
  return { content: `kozane-image:${url}`, filename, path: join(imageDirectory(f.root), filename) };
}
async function manifest(db: DB, id: string) {
  const record = (
    await rows(
      db,
      sql`SELECT state,manifest FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${id}`,
    )
  )[0];
  expect(record[0]).toBe("retained");
  return JSON.parse(String(record[1])) as { entries: { name: string }[] };
}

async function overlapStoredCard(db: DB, cardId: string) {
  const registry = defineActionRegistry<{ root: {} }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [migrations.at(-1)!.idx],
    definitions: {
      root: {
        eligibility: "syncable",
        prepare: () => ({}),
        replay: (_input, { context }) =>
          context.db.run(sql`UPDATE card SET inventory_slot=6 WHERE id=${cardId}`),
      },
    },
  });
  await runActionGroup({
    db,
    schemaVersion: migrations.at(-1)!.idx,
    registry,
    invocation: { id: "repair-fixture", kind: "root", contractVersion: 1, input: {} },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => {
        throw Error("Unexpected allocation");
      },
      now: () => 1,
    }),
    createContext: (_actions, db) => ({ db }),
    ...createActionHistoryCaptureHooks({
      ...identity,
      id: "repair-fixture-set",
      source: "origin",
      schemaVersion: migrations.at(-1)!.idx,
      hlc: "fixture-clock",
    }),
  });
}

it.each(["main", ":memory:"] as const)(
  "captures CLI %s seeding with bound structure and retained local evidence",
  async (name) => {
    const f = await fixture();
    await f.db.run(
      sql`INSERT INTO taskspace_local VALUES('orphan','local/seed','workspace_relative',9223372036854775807)`,
    );
    const local = await rows(
      f.db,
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
    );
    const { namespace, group } = await seedNamespaceWithActions({ db: f.db, name });
    expect(namespace.name).toBe(name);
    expect(group.executions.map((entry) => entry.kind)).toEqual([
      "system.compose",
      "namespaces.create",
      "namespaces.setDefault",
    ]);
    expect(await rows(f.db, sql`SELECT id,name,is_default FROM namespace`)).toEqual([
      [namespace.id, name, 1],
    ]);
    const partition = (await rows(f.db, sql`SELECT id,namespace_id,is_default FROM partition`))[0];
    const layer = (await rows(f.db, sql`SELECT id,namespace_id,is_default FROM layer`))[0];
    expect(partition.slice(1)).toEqual([namespace.id, 1]);
    expect(layer.slice(1)).toEqual([namespace.id, 1]);
    const generated = Object.values(group.generated);
    expect(generated).toHaveLength(5);
    expect(generated).toEqual(
      expect.arrayContaining([
        { type: "child-id", value: group.executions[1].id },
        { type: "child-id", value: group.executions[2].id },
        { type: "entity-id", value: namespace.id },
        { type: "entity-id", value: partition[0] },
        { type: "entity-id", value: layer[0] },
      ]),
    );
    expect(new Set([group.invocation.id, ...generated.map((binding) => binding.value)]).size).toBe(
      6,
    );
    expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
      group.invocation.input,
    );
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
    expect(
      await rows(
        f.db,
        sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
      ),
    ).toEqual(local);
    const before = await state(f.db);
    await expect(seedNamespaceWithActions({ db: f.db, name })).rejects.toThrow(
      "empty namespace table",
    );
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures CLI namespace creation and default selection while preserving shared cards and local evidence", async () => {
  const f = await fixture();
  const seeded = await seedNamespaceWithActions({ db: f.db, name: "main" });
  await createCardWithActions({ db: f.db, context, content: "Retained" });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/namespace','workspace_relative',9223372036854775807)`,
  );
  const cards = await rows(
    f.db,
    sql`SELECT id,partition_id,layer_id,content,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
  );
  const created = await changeNamespaceWithActions({
    db: f.db,
    context,
    operation: "create",
    name: "  New  ",
  });
  expect(created.name).toBe("New");
  expect(await rows(f.db, sql`SELECT id FROM namespace WHERE is_default=1`)).toEqual([
    [seeded.namespace.id],
  ]);
  const partition = (
    await rows(
      f.db,
      sql`SELECT id,namespace_id,is_default FROM partition WHERE namespace_id=${created.id}`,
    )
  )[0];
  const layer = (
    await rows(
      f.db,
      sql`SELECT id,namespace_id,position,is_default FROM layer WHERE namespace_id=${created.id}`,
    )
  )[0];
  expect(partition.slice(1)).toEqual([created.id, 1]);
  expect(layer.slice(1)).toEqual([created.id, 0, 1]);
  const generated = Object.values(created.group.generated);
  expect(generated).toHaveLength(4);
  expect(generated).toEqual(
    expect.arrayContaining([
      { type: "child-id", value: created.group.executions[1].id },
      { type: "entity-id", value: created.id },
      { type: "entity-id", value: partition[0] },
      { type: "entity-id", value: layer[0] },
    ]),
  );
  expect(created.group.executions[1].input).toEqual({ args: {}, body: { name: "  New  " } });
  const selected = await changeNamespaceWithActions({
    db: f.db,
    context,
    operation: "default",
    target: created.id,
  });
  const beforeRepeat = await rows(f.db, sql`SELECT id,name,is_default FROM namespace ORDER BY id`);
  const repeated = await changeNamespaceWithActions({
    db: f.db,
    context,
    operation: "default",
    target: created.id,
  });
  expect(await rows(f.db, sql`SELECT id,name,is_default FROM namespace ORDER BY id`)).toEqual(
    beforeRepeat,
  );
  expect(await rows(f.db, sql`SELECT id FROM namespace WHERE is_default=1`)).toEqual([
    [created.id],
  ]);
  for (const group of [selected.group, repeated.group]) {
    expect(group.executions[1].input).toEqual({ args: { namespaceId: created.id } });
    expect(Object.values(group.generated)).toEqual([
      { type: "child-id", value: group.executions[1].id },
    ]);
  }
  for (const group of [created.group, selected.group, repeated.group]) {
    expect(group.executions).toHaveLength(2);
    expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
      group.invocation.input,
    );
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
  }
  expect(
    await rows(
      f.db,
      sql`SELECT id,partition_id,layer_id,content,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`,
    ),
  ).toEqual(cards);
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
});

it.each(["create", "default"] as const)(
  "refuses unenrolled CLI namespace %s before writes or reference reads",
  async (operation) => {
    const f = await fixture(false),
      before = await state(f.db);
    const request =
      operation === "create" ? { operation, name: "New" } : { operation, target: "missing" };
    await expect(changeNamespaceWithActions({ db: f.db, context, ...request })).rejects.toThrow(
      "Managed service writes require workspace enrollment",
    );
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures CLI namespace deletion with retained image history, surviving cards and local attachments", async () => {
  const f = await fixture();
  const seeded = await seedNamespaceWithActions({ db: f.db, name: "main" });
  const other = await changeNamespaceWithActions({
    db: f.db,
    context,
    operation: "create",
    name: "Other",
  });
  const image = await upload(f);
  await createCardWithActions({ db: f.db, context, content: image.content });
  const survivor = await createCardWithActions({
    db: f.db,
    context,
    namespace: other.id,
    content: image.content,
  });
  await reattachTaskspaceWithActions({
    db: f.db,
    context,
    taskspaceId: "attached",
    input: { namespaceId: seeded.namespace.id, name: "Attached" },
  });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/retained','workspace_relative',9223372036854775807)`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local ORDER BY taskspace_id`,
  );
  const card = await rows(
    f.db,
    sql`SELECT id,partition_id,layer_id,content,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id=${survivor.id}`,
  );
  const images = prepareImageDeletion(f.root, f.db),
    before = vi.fn(images.capture),
    complete = vi.fn(images.complete);
  const removed = await deleteNamespaceWithActions({
    db: f.db,
    context,
    target: seeded.namespace.id,
    local: { before, complete },
  });
  await images.committed();
  expect(before).toHaveBeenCalledTimes(1);
  expect(complete).toHaveBeenCalledTimes(1);
  expect(removed.group.executions[1].input).toEqual({ args: { namespaceId: seeded.namespace.id } });
  expect(Object.values(removed.group.generated)).toEqual([
    { type: "child-id", value: removed.group.executions[1].id },
  ]);
  expect(await rows(f.db, sql`SELECT id,is_default FROM namespace`)).toEqual([[other.id, 1]]);
  expect(
    await rows(f.db, sql`SELECT id FROM partition WHERE namespace_id=${seeded.namespace.id}`),
  ).toEqual([]);
  expect(
    await rows(f.db, sql`SELECT id FROM layer WHERE namespace_id=${seeded.namespace.id}`),
  ).toEqual([]);
  expect(await rows(f.db, sql`SELECT id FROM taskspace WHERE id='attached'`)).toEqual([]);
  expect(
    await rows(
      f.db,
      sql`SELECT id,partition_id,layer_id,content,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`,
    ),
  ).toEqual(card);
  expect(
    await rows(
      f.db,
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local ORDER BY taskspace_id`,
    ),
  ).toEqual(local);
  expect((await readActionHistoryRoot(f.db, removed.group.invocation.id))!.root.input).toEqual(
    removed.group.invocation.input,
  );
  expect(
    (await manifest(f.db, removed.group.invocation.id)).entries.map((entry) => entry.name),
  ).toEqual([`.kozane/assets/images/${image.filename}`]);
  expect(await fs.readFile(image.path)).toEqual(imageBytes);
});

it("refuses unenrolled CLI namespace deletion before references or local callbacks", async () => {
  const f = await fixture(false),
    before = await state(f.db);
  const local = { before: vi.fn(async () => {}), complete: vi.fn(async () => {}) };
  await expect(
    deleteNamespaceWithActions({ db: f.db, context, target: "missing", local }),
  ).rejects.toThrow("Managed service writes require workspace enrollment");
  expect(local.before).not.toHaveBeenCalled();
  expect(local.complete).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("captures CLI layer and partition lifecycle with card reassignment and retained local evidence", async () => {
  const f = await fixture();
  const { namespace } = await seedNamespaceWithActions({ db: f.db, name: "main" });
  const draft = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "layer",
    operation: "create",
    name: "  Draft  ",
  });
  const archive = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "partition",
    operation: "create",
    name: "  Archive  ",
  });
  const first = await createCardWithActions({
    db: f.db,
    context,
    content: "First",
    layer: draft.targetId,
    partition: archive.targetId,
    x: 30,
    y: 40,
  });
  const second = await createCardWithActions({
    db: f.db,
    context,
    content: "Stored",
    layer: draft.targetId,
    partition: archive.targetId,
    x: 50,
    y: 60,
  });
  const { inventory } = await createInventoryWithActions({ db: f.db, context, x: 10, y: 20 });
  await transferInventoryWithActions({
    db: f.db,
    context,
    operation: "put",
    inventory: inventory.id,
    cards: [second.id],
  });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/structure','workspace_relative',9223372036854775807)`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
  );
  const unchanged = await rows(
    f.db,
    sql`SELECT id,content,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
  );
  const renamed = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "layer",
    operation: "rename",
    target: "Draft",
    name: "  Renamed  ",
  });
  expect(renamed.targetId).toBe(draft.targetId);
  const removedLayer = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "layer",
    operation: "delete",
    target: "Renamed",
  });
  const removedPartition = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "partition",
    operation: "delete",
    target: archive.targetId,
  });
  const baseLayer = (
    await rows(f.db, sql`SELECT id FROM layer WHERE namespace_id=${namespace.id} AND is_default=1`)
  )[0][0];
  const basePartition = (
    await rows(
      f.db,
      sql`SELECT id FROM partition WHERE namespace_id=${namespace.id} AND is_default=1`,
    )
  )[0][0];
  expect(await rows(f.db, sql`SELECT id,layer_id,partition_id FROM card ORDER BY id`)).toEqual(
    [first.id, second.id].sort().map((id) => [id, baseLayer, basePartition]),
  );
  expect(
    await rows(
      f.db,
      sql`SELECT id,content,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
  ).toEqual(unchanged);
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
  const groups = [
    draft.group,
    archive.group,
    renamed.group,
    removedLayer.group,
    removedPartition.group,
  ];
  expect(groups.map((group) => group.executions[1].kind)).toEqual([
    "layers.create",
    "partitions.create",
    "layers.rename",
    "layers.remove",
    "partitions.remove",
  ]);
  for (const [index, group] of groups.entries()) {
    const child = group.executions[1],
      generated = Object.values(group.generated);
    expect(child.input).toMatchObject({ args: { namespaceId: namespace.id } });
    if (index < 2) {
      expect(generated).toHaveLength(2);
      expect(generated).toEqual(
        expect.arrayContaining([
          { type: "child-id", value: child.id },
          { type: "entity-id", value: index === 0 ? draft.targetId : archive.targetId },
        ]),
      );
    } else expect(generated).toEqual([{ type: "child-id", value: child.id }]);
    expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
      group.invocation.input,
    );
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
  }
});

it.each([
  { kind: "layer", operation: "create", name: "New" },
  { kind: "layer", operation: "rename", target: "missing", name: "New" },
  { kind: "layer", operation: "delete", target: "missing" },
  { kind: "partition", operation: "create", name: "New" },
  { kind: "partition", operation: "delete", target: "missing" },
] as const)(
  "refuses unenrolled CLI $kind $operation before reference reads or writes",
  async (request) => {
    const f = await fixture(false),
      before = await state(f.db);
    await expect(changeStructureWithActions({ db: f.db, context, ...request })).rejects.toThrow(
      "Managed service writes require workspace enrollment",
    );
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures CLI card assignments with batch stacking, retained storage and durable no-ops", async () => {
  const f = await fixture();
  const { namespace } = await seedNamespaceWithActions({ db: f.db, name: "main" });
  const targetLayer = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "layer",
    operation: "create",
    name: "Review",
  });
  const targetPartition = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "partition",
    operation: "create",
    name: "Archive",
  });
  const first = await createCardWithActions({ db: f.db, context, content: "First", x: 30, y: 40 });
  const second = await createCardWithActions({
    db: f.db,
    context,
    content: "Stored",
    x: 50,
    y: 60,
  });
  await createCardWithActions({
    db: f.db,
    context,
    content: "Resident",
    layer: targetLayer.targetId,
  });
  const { inventory } = await createInventoryWithActions({ db: f.db, context, x: 10, y: 20 });
  await transferInventoryWithActions({
    db: f.db,
    context,
    operation: "put",
    inventory: inventory.id,
    cards: [second.id],
  });
  const other = await changeNamespaceWithActions({
    db: f.db,
    context,
    operation: "create",
    name: "Other",
  });
  await changeNamespaceWithActions({ db: f.db, context, operation: "default", target: other.id });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/assignment','workspace_relative',9223372036854775807)`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
  );
  const unchanged = await rows(
    f.db,
    sql`SELECT id,content,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
  );
  const startZ = Number(
    (
      await rows(f.db, sql`SELECT MAX(z_index) FROM card WHERE layer_id=${targetLayer.targetId}`)
    )[0][0],
  );
  const order = await rows(
    f.db,
    sql`SELECT id FROM card WHERE id IN (${first.id},${second.id}) ORDER BY z_index,id`,
  );
  const layered = await assignCardsWithActions({
    db: f.db,
    context,
    operation: "layer",
    cards: [second.id, first.id],
    target: "Review",
  });
  expect(layered.namespaceId).toBe(namespace.id);
  expect(
    await rows(
      f.db,
      sql`SELECT id,z_index FROM card WHERE id IN (${first.id},${second.id}) ORDER BY z_index,id`,
    ),
  ).toEqual(order.map((row, index) => [row[0], startZ + index + 1]));
  const partitioned = await assignCardsWithActions({
    db: f.db,
    context,
    operation: "partition",
    cards: [first.id, second.id],
    target: targetPartition.targetId,
  });
  const beforeNoop = await rows(
    f.db,
    sql`SELECT id,partition_id,layer_id,z_index FROM card ORDER BY id`,
  );
  const layerNoop = await assignCardsWithActions({
    db: f.db,
    context,
    operation: "layer",
    cards: [first.id, second.id],
    target: "Review",
  });
  const partitionNoop = await assignCardsWithActions({
    db: f.db,
    context,
    operation: "partition",
    cards: [first.id, second.id],
    target: targetPartition.targetId,
  });
  expect(
    await rows(f.db, sql`SELECT id,partition_id,layer_id,z_index FROM card ORDER BY id`),
  ).toEqual(beforeNoop);
  expect(
    await rows(
      f.db,
      sql`SELECT layer_id,partition_id FROM card WHERE id IN (${first.id},${second.id})`,
    ),
  ).toEqual([
    [targetLayer.targetId, targetPartition.targetId],
    [targetLayer.targetId, targetPartition.targetId],
  ]);
  for (const group of [layered.group, partitioned.group, layerNoop.group, partitionNoop.group]) {
    const child = group.executions[1];
    expect(child.input).toMatchObject({ args: { namespaceId: namespace.id } });
    expect(Object.values(group.generated)).toEqual([{ type: "child-id", value: child.id }]);
    expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
      group.invocation.input,
    );
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
  }
  expect(
    await rows(
      f.db,
      sql`SELECT id,content,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
  ).toEqual(unchanged);
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
});

it.each(["layer", "partition"] as const)(
  "refuses unenrolled CLI card %s assignments before reference reads",
  async (operation) => {
    const f = await fixture(false),
      before = await state(f.db);
    await expect(
      assignCardsWithActions({
        db: f.db,
        context,
        operation,
        cards: ["missing"],
        target: "missing",
      }),
    ).rejects.toThrow("Managed service writes require workspace enrollment");
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures CLI card moves and text edits with bound clocks and durable no-ops", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const card = await createCardWithActions({
    db: f.db,
    context,
    content: "Original",
    x: 120,
    y: 340,
  });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/card-change','workspace_relative',9223372036854775807)`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
  );
  const timestamps = await rows(
    f.db,
    sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id=${card.id}`,
  );
  const limits = createServiceContext({ canvasWidth: 800, canvasHeight: 600 });
  const moved = await moveCardWithActions({
    db: f.db,
    context: limits,
    card: card.id,
    x: "current+100",
    y: "current-20",
  });
  expect(moved.position).toEqual({ posX: 220, posY: 320 });
  const clamped = await moveCardWithActions({
    db: f.db,
    context: limits,
    card: card.id,
    x: 9999,
    y: -10,
  });
  expect(clamped.position).toEqual({ posX: 800, posY: 0 });
  const moveNoop = await moveCardWithActions({ db: f.db, context: limits, card: card.id, x: 800 });
  expect(
    await rows(
      f.db,
      sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id=${card.id}`,
    ),
  ).toEqual(timestamps);
  const edited = await editCardWithActions({
    db: f.db,
    context,
    card: card.id,
    content: "  Revised  ",
  });
  expect(edited.updated.content).toBe("Revised");
  const stamp = Object.values(edited.group.generated).find(
    (binding) => binding.type === "clock",
  )!.value;
  const editNoop = await editCardWithActions({
    db: f.db,
    context,
    card: card.id,
    content: " Revised ",
  });
  expect(
    await rows(
      f.db,
      sql`SELECT content,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id=${card.id}`,
    ),
  ).toEqual([["Revised", 800, 0, timestamps[0][0], String(stamp)]]);
  for (const group of [moved.group, clamped.group, moveNoop.group])
    expect(Object.values(group.generated)).toEqual([
      { type: "child-id", value: group.executions[1].id },
    ]);
  for (const group of [edited.group, editNoop.group]) {
    expect(Object.values(group.generated)).toHaveLength(2);
    expect(
      Object.values(group.generated).filter((binding) => binding.type === "clock"),
    ).toHaveLength(1);
  }
  for (const group of [moved.group, clamped.group, moveNoop.group, edited.group, editNoop.group]) {
    expect(group.executions).toHaveLength(2);
    expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
      group.invocation.input,
    );
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
  }
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
});

it("captures CLI card creation with resolved targets, generated identity and clock", async () => {
  const f = await fixture();
  const seeded = await seedNamespaceWithActions({ db: f.db, name: "main" });
  const layer = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "layer",
    operation: "create",
    name: "Review",
  });
  const partition = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "partition",
    operation: "create",
    name: "Archive",
  });
  const scoped = await createScopeWithActions({ db: f.db, context, name: "Alpha" });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/create','workspace_relative',9223372036854775807)`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
  );
  const result = await createCardWithActions({
    db: f.db,
    context: createServiceContext({ canvasWidth: 800, canvasHeight: 600 }),
    namespace: seeded.namespace.id,
    layer: "review",
    partition: partition.targetId,
    scope: scoped.id,
    content: "  New  ",
    x: 999.7,
    y: -5,
  });
  expect(result).toMatchObject({
    namespaceId: seeded.namespace.id,
    partitionId: partition.targetId,
    layerId: layer.targetId,
    scopeId: scoped.id,
  });
  const generated = Object.values(result.group.generated),
    clock = generated.find((binding) => binding.type === "clock")!.value;
  expect(generated).toHaveLength(3);
  expect(generated).toEqual(
    expect.arrayContaining([
      { type: "child-id", value: result.group.executions[1].id },
      { type: "entity-id", value: result.id },
      { type: "clock", value: clock },
    ]),
  );
  expect(
    await rows(
      f.db,
      sql`SELECT id,partition_id,layer_id,content,pos_x,pos_y,created_at,updated_at FROM card`,
    ),
  ).toEqual([[result.id, partition.targetId, layer.targetId, "New", 800, 0, clock, clock]]);
  expect(await rows(f.db, sql`SELECT scope_id,card_id FROM scope_rel`)).toEqual([
    [scoped.id, result.id],
  ]);
  const recorded = (await readActionHistoryRoot(f.db, result.group.invocation.id))!;
  expect(recorded.root.input).toEqual(result.group.invocation.input);
  expect(await manifest(f.db, result.group.invocation.id)).toEqual({ version: 1, entries: [] });
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
});

it("refuses unenrolled CLI card creation before references or local completion", async () => {
  const f = await fixture(false),
    before = await state(f.db),
    completeLocal = vi.fn(async () => {});
  await expect(
    createCardWithActions({
      db: f.db,
      context,
      namespace: "missing",
      content: "New",
      completeLocal,
    }),
  ).rejects.toThrow("Managed service writes require workspace enrollment");
  expect(completeLocal).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("rolls back CLI image edits with local completion and retains image history after retry", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const card = await createCardWithActions({ db: f.db, context, content: "Original" });
  const image = await upload(f),
    before = await state(f.db),
    failure = Error("Edit completion refused");
  const completeLocal = vi.fn(async () => {
    throw failure;
  });
  await expect(
    editCardWithActions({
      db: f.db,
      context,
      card: card.id,
      content: image.content,
      completeLocal,
    }),
  ).rejects.toBe(failure);
  expect(completeLocal).toHaveBeenCalledTimes(1);
  expect(await state(f.db)).toEqual(before);
  expect(await fs.readFile(image.path)).toEqual(imageBytes);
  const edited = await editCardWithActions({
    db: f.db,
    context,
    card: card.id,
    content: image.content,
    completeLocal: completeImageUploadsInTx,
  });
  expect(await rows(f.db, sql`SELECT state FROM local_image_upload`)).toEqual([["completed"]]);
  expect(
    (await manifest(f.db, edited.group.invocation.id)).entries.map((entry) => entry.name),
  ).toEqual([`.kozane/assets/images/${image.filename}`]);
  expect(await fs.readFile(image.path)).toEqual(imageBytes);
});

it.each(["move", "edit"] as const)(
  "refuses unenrolled CLI card %s before references or local completion",
  async (mode) => {
    const f = await fixture(false),
      before = await state(f.db),
      completeLocal = vi.fn(async () => {});
    const options = { db: f.db, context, card: "missing" };
    const attempt =
      mode === "move"
        ? moveCardWithActions({ ...options, x: 1 })
        : editCardWithActions({ ...options, content: "Revised", completeLocal });
    await expect(attempt).rejects.toThrow("Managed service writes require workspace enrollment");
    expect(completeLocal).not.toHaveBeenCalled();
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures finalized CLI compositions with ordered original children and root-owned effects", async () => {
  const f = await fixture();
  const seeded = await seedNamespaceWithActions({ db: f.db, name: "main" });
  const layer = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "layer",
    operation: "create",
    name: "Notes",
  });
  const repair = await repairInventoriesWithActions({ db: f.db, context });
  for (const group of [seeded.group, layer.group, repair.group]) {
    const stored = (
      await rows(f.db, sql`SELECT kind,input,generated FROM action WHERE id=${group.invocation.id}`)
    )[0];
    expect(stored).toEqual([group.invocation.kind, expect.any(String), expect.any(String)]);
    expect(JSON.parse(String(stored[1]))).toEqual(group.invocation.input);
    expect(JSON.parse(String(stored[2]))).toEqual(group.generated);
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
  }
  expect(
    (seeded.group.invocation.input as { body: { children: { kind: string }[] } }).body.children.map(
      (child) => child.kind,
    ),
  ).toEqual(["namespaces.create", "namespaces.setDefault"]);
  expect(
    (layer.group.invocation.input as { body: { children: { kind: string }[] } }).body.children.map(
      (child) => child.kind,
    ),
  ).toEqual(["layers.create"]);
  expect(repair.repair).toEqual({ moved: [], unglued: [], cleared: [] });
  expect(
    await rows(
      f.db,
      sql`SELECT 1 FROM action_effect WHERE effect_set_id=${repair.group.invocation.id}`,
    ),
  ).toEqual([]);
  expect(await rows(f.db, sql`SELECT complete FROM action_effect_set`)).toEqual([[1], [1], [1]]);
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
});

it("captures CLI layer movement with resolved children and refuses edge moves atomically", async () => {
  const f = await fixture();
  const { namespace } = await seedNamespaceWithActions({ db: f.db, name: "main" });
  const draft = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "layer",
    operation: "create",
    name: "Draft",
  });
  const top = await changeStructureWithActions({
    db: f.db,
    context,
    kind: "layer",
    operation: "create",
    name: "Top",
  });
  const original = await rows(f.db, sql`SELECT id FROM layer ORDER BY position,id`);
  const moved = await moveLayerWithActions({
    db: f.db,
    context,
    namespace: namespace.id,
    layer: "DRAFT",
    direction: "up",
  });
  expect(moved.resolvedId).toBe(draft.targetId);
  expect(await rows(f.db, sql`SELECT id FROM layer ORDER BY position,id`)).toEqual([
    [original[0][0]],
    [top.targetId],
    [draft.targetId],
  ]);
  const child = moved.group.executions[1];
  expect(Object.values(moved.group.generated)).toEqual([{ type: "child-id", value: child.id }]);
  const history = await readActionHistoryRoot(f.db, moved.group.invocation.id);
  expect(history!.root.input).toEqual({
    args: {},
    body: {
      children: [
        {
          id: child.id,
          path: ["reorder"],
          kind: "layers.reorder",
          input: { args: { namespaceId: namespace.id }, body: { layerIds: moved.reordered } },
        },
      ],
    },
  });
  expect(await manifest(f.db, moved.group.invocation.id)).toEqual({ version: 1, entries: [] });
  const before = await state(f.db);
  await expect(
    moveLayerWithActions({ db: f.db, context, layer: "Draft", direction: "up" }),
  ).rejects.toThrow("already at the top");
  expect(await state(f.db)).toEqual(before);
  await moveLayerWithActions({ db: f.db, context, layer: draft.targetId, direction: "down" });
  expect(await rows(f.db, sql`SELECT id FROM layer ORDER BY position,id`)).toEqual(original);
});

it.each(["raw", "unenrolled"] as const)(
  "refuses CLI layer movement through a %s connection before reference reads",
  async (mode) => {
    const f = await fixture(false);
    const raw =
      mode === "raw" ? await openRawDb(fileDbUrl(join(f.root, ".kozane", "kozane.db"))) : undefined;
    if (raw) connections.push(raw);
    const before = await state(f.db);
    await expect(
      moveLayerWithActions({ db: raw?.db ?? f.db, context, layer: "Draft", direction: "up" }),
    ).rejects.toThrow(
      mode === "raw"
        ? "Managed CLI writes require an enrolled action host"
        : "Managed service writes require workspace enrollment",
    );
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures CLI scope creation, memberships and workspace deletion through the native host", async () => {
  const f = await fixture();
  const { namespace } = await seedNamespaceWithActions({ db: f.db, name: "main" });
  const card = await createCardWithActions({ db: f.db, context, content: "Scoped" });
  const created = await createScopeWithActions({ db: f.db, context, name: "  CLI scope  " });
  expect(created.name).toBe("CLI scope");
  expect(
    Object.values(created.group.generated).filter((binding) => binding.type === "entity-id"),
  ).toEqual([{ type: "entity-id", value: created.id }]);
  const beforeConflict = await state(f.db);
  await expect(createScopeWithActions({ db: f.db, context, name: "CLI scope" })).rejects.toThrow(
    'A scope named "CLI scope" already exists',
  );
  expect(await state(f.db)).toEqual(beforeConflict);
  const groups = [created.group];
  for (const operation of ["add", "remove", "add"] as const) {
    const changed = await changeScopeWithActions({
      db: f.db,
      context,
      operation,
      scope: created.id,
      cards: [card.id],
      namespace: namespace.id,
    });
    groups.push(changed.group);
    expect(changed.cardIds).toEqual([card.id]);
    expect(
      await rows(f.db, sql`SELECT card_id FROM scope_rel WHERE scope_id=${created.id}`),
    ).toEqual(operation === "remove" ? [] : [[card.id]]);
  }
  groups.push(
    (
      await changeScopeWithActions({
        db: f.db,
        context,
        operation: "delete",
        scope: created.id,
        namespace: "unused",
      })
    ).group,
  );
  expect(await rows(f.db, sql`SELECT id FROM scope`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT card_id FROM scope_rel`)).toEqual([]);
  for (const group of groups) {
    const history = await readActionHistoryRoot(f.db, group.invocation.id);
    expect(history!.root.input).toEqual(group.invocation.input);
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
    expect(Object.values(group.generated).filter((binding) => binding.type === "clock")).toEqual(
      [],
    );
  }
});

it.each(["create", "change"] as const)(
  "refuses unenrolled CLI scope %s before shared work",
  async (kind) => {
    const f = await fixture(false),
      before = await state(f.db);
    const attempt =
      kind === "create"
        ? createScopeWithActions({ db: f.db, context, name: "New" })
        : changeScopeWithActions({
            db: f.db,
            context,
            operation: "add",
            scope: "missing",
            cards: ["missing"],
          });
    await expect(attempt).rejects.toThrow("Managed service writes require workspace enrollment");
    expect(await state(f.db)).toEqual(before);
  },
);

it.each(["warp", "inventory"] as const)(
  "captures CLI %s creation with bound identities and original coordinates",
  async (kind) => {
    const f = await fixture();
    const { namespace } = await seedNamespaceWithActions({ db: f.db, name: "main" });
    await f.db.run(
      sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9223372036854775807)`,
    );
    const local = await rows(
      f.db,
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
    );
    const limits = createServiceContext({ canvasWidth: 800, canvasHeight: 600 });
    const options = { db: f.db, context: limits, namespace: namespace.id, x: 999.5, y: -10 };
    const result =
      kind === "warp"
        ? await createWarpWithActions(options)
        : await createInventoryWithActions({ ...options, name: "  Native inventory  " });
    const row = "warp" in result ? result.warp : result.inventory;
    expect(row).toMatchObject({ namespaceId: namespace.id, posX: 800, posY: 0 });
    if ("name" in row) expect(row.name).toBe("Native inventory");
    const child = result.group.executions[1];
    expect(Object.values(result.group.generated)).toHaveLength(2);
    expect(Object.values(result.group.generated)).toEqual(
      expect.arrayContaining([
        { type: "child-id", value: child.id },
        { type: "entity-id", value: row.id },
      ]),
    );
    expect(new Set([result.group.invocation.id, child.id, row.id]).size).toBe(3);
    const history = await readActionHistoryRoot(f.db, result.group.invocation.id);
    expect(history!.root.input).toEqual({
      args: {},
      body: {
        children: [
          {
            id: child.id,
            path: ["create"],
            kind: kind === "warp" ? "warps.create" : "inventories.create",
            input: {
              args: { namespaceId: namespace.id },
              body: {
                posX: 999.5,
                posY: -10,
                ...(kind === "inventory" ? { name: "Native inventory" } : {}),
              },
            },
          },
        ],
      },
    });
    expect(await manifest(f.db, result.group.invocation.id)).toEqual({ version: 1, entries: [] });
    expect(
      await rows(
        f.db,
        sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
      ),
    ).toEqual(local);
  },
);

it.each(["warp", "inventory"] as const)(
  "refuses unenrolled CLI %s creation before namespace reads",
  async (kind) => {
    const f = await fixture(false),
      before = await state(f.db),
      options = { db: f.db, context, x: 1, y: 2 };
    await expect(
      kind === "warp" ? createWarpWithActions(options) : createInventoryWithActions(options),
    ).rejects.toThrow("Managed service writes require workspace enrollment");
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures CLI warp deletion and inventory rename and release through the native host", async () => {
  const f = await fixture();
  const { namespace } = await seedNamespaceWithActions({ db: f.db, name: "main" });
  const { warp } = await createWarpWithActions({ db: f.db, context, x: 10, y: 20 });
  const { inventory } = await createInventoryWithActions({
    db: f.db,
    context,
    x: 30,
    y: 40,
    name: "Tray",
  });
  const batch = await createCardBatchWithActions({ db: f.db, context, contents: ["One", "Two"] });
  await transferInventoryWithActions({
    db: f.db,
    context,
    operation: "put",
    inventory: inventory.id,
    cards: batch.ids,
  });
  const stored = await rows(
    f.db,
    sql`SELECT id,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
  );
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9223372036854775807)`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
  );
  const removedWarp = await deleteWarpWithActions({ db: f.db, context, warp: warp.id });
  expect(removedWarp.warpId).toBe(warp.id);
  expect(await rows(f.db, sql`SELECT id FROM warp`)).toEqual([]);
  const renamed = await changeInventoryWithActions({
    db: f.db,
    context,
    operation: "rename",
    inventory: inventory.id,
    name: "  Renamed  ",
  });
  expect(renamed.inventory.name).toBe("Renamed");
  expect(renamed.releasedCardIds).toEqual([]);
  const otherInventories = await rows(
    f.db,
    sql`SELECT * FROM inventory WHERE id<>${inventory.id} ORDER BY id`,
  );
  const removed = await changeInventoryWithActions({
    db: f.db,
    context,
    operation: "delete",
    inventory: inventory.id,
  });
  expect(removed.releasedCardIds).toEqual(expect.arrayContaining(batch.ids));
  expect(removed.releasedCardIds).toHaveLength(batch.ids.length);
  expect(await rows(f.db, sql`SELECT id FROM inventory WHERE id=${inventory.id}`)).toEqual([]);
  expect(
    await rows(f.db, sql`SELECT * FROM inventory WHERE id<>${inventory.id} ORDER BY id`),
  ).toEqual(otherInventories);
  expect(
    await rows(
      f.db,
      sql`SELECT id,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
  ).toEqual(stored.map((row) => [row[0], null, null, ...row.slice(3)]));
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
  const groups = [removedWarp.group, renamed.group, removed.group];
  expect(groups.map((group) => group.executions[1].kind)).toEqual([
    "warps.remove",
    "inventories.update",
    "inventories.remove",
  ]);
  for (const [index, group] of groups.entries()) {
    const child = group.executions[1];
    expect(child.input).toMatchObject({
      args: {
        namespaceId: namespace.id,
        [index === 0 ? "warpId" : "inventoryId"]: index === 0 ? warp.id : inventory.id,
      },
    });
    expect(Object.values(group.generated)).toEqual([{ type: "child-id", value: child.id }]);
    const history = await readActionHistoryRoot(f.db, group.invocation.id);
    expect(history!.root.input).toEqual(group.invocation.input);
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
  }
});

it.each(["warp", "rename", "delete"] as const)(
  "refuses unenrolled CLI %s management before reference reads",
  async (mode) => {
    const f = await fixture(false),
      before = await state(f.db);
    const attempt =
      mode === "warp"
        ? deleteWarpWithActions({ db: f.db, context, warp: "missing" })
        : mode === "rename"
          ? changeInventoryWithActions({
              db: f.db,
              context,
              operation: "rename",
              inventory: "missing",
              name: "New",
            })
          : changeInventoryWithActions({
              db: f.db,
              context,
              operation: "delete",
              inventory: "missing",
            });
    await expect(attempt).rejects.toThrow("Managed service writes require workspace enrollment");
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures managed CLI resource changes from fresh processes", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const { warp } = await createWarpWithActions({ db: f.db, context, x: 10, y: 20 });
  const { inventory } = await createInventoryWithActions({
    db: f.db,
    context,
    x: 30,
    y: 40,
    name: "Tray",
  });
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  const entry = resolve("packages/kozane/src/cli/index.ts");
  for (const args of [
    ["warp", "delete", warp.id],
    ["inventory", "rename", inventory.id, "Renamed"],
    ["inventory", "delete", inventory.id],
  ]) {
    const result = spawnSync(process.execPath, ["--import", loader, entry, ...args], {
      cwd: f.root,
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  }
  expect(await rows(f.db, sql`SELECT id FROM warp`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT id FROM inventory`)).toEqual([]);
  const actions = await rows(
    f.db,
    sql`SELECT root_id,kind FROM action WHERE parent_id IS NOT NULL ORDER BY seq DESC LIMIT 3`,
  );
  expect(actions.map((row) => row[1])).toEqual([
    "inventories.remove",
    "inventories.update",
    "warps.remove",
  ]);
  for (const [rootId] of actions)
    expect(await manifest(f.db, String(rootId))).toEqual({ version: 1, entries: [] });
});

it("captures CLI inventory transfers with displacement, glue cleanup and retained timestamps", async () => {
  const f = await fixture();
  const { namespace } = await seedNamespaceWithActions({ db: f.db, name: "main" });
  const { inventory } = await createInventoryWithActions({ db: f.db, context, x: 30, y: 40 });
  const first = await createCardWithActions({ db: f.db, context, content: "First", x: 50, y: 60 });
  const second = await createCardWithActions({
    db: f.db,
    context,
    content: "Second",
    x: 70,
    y: 80,
  });
  const partner = await createCardWithActions({
    db: f.db,
    context,
    content: "Partner",
    x: 90,
    y: 100,
  });
  await glueCardsWithActions({ db: f.db, context, cards: [first.id, partner.id] });
  await transferInventoryWithActions({
    db: f.db,
    context,
    operation: "put",
    inventory: inventory.id,
    cards: [second.id],
  });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9223372036854775807)`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
  );
  const before = await rows(
    f.db,
    sql`SELECT id,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
  );
  const stowed = await transferInventoryWithActions({
    db: f.db,
    context,
    operation: "put",
    inventory: inventory.id,
    cards: [first.id],
    slot: 0,
  });
  expect(stowed.result.placements).toEqual(
    expect.arrayContaining([
      { cardId: first.id, inventoryId: inventory.id, slot: 0 },
      { cardId: second.id, inventoryId: inventory.id, slot: 1 },
    ]),
  );
  expect(new Set(stowed.result.clearedCardIds)).toEqual(new Set([first.id, partner.id]));
  expect(await rows(f.db, sql`SELECT * FROM glue`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT * FROM glue_rel`)).toEqual([]);
  expect(
    await rows(
      f.db,
      sql`SELECT id,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
  ).toEqual(before);
  const returned = await transferInventoryWithActions({
    db: f.db,
    context,
    operation: "take",
    cards: [first.id],
  });
  const limits = createServiceContext({ canvasWidth: 800, canvasHeight: 600 });
  const positioned = await transferInventoryWithActions({
    db: f.db,
    context: limits,
    operation: "take",
    cards: [second.id],
    x: -10.5,
    y: 900,
  });
  expect(positioned.position).toEqual({ posX: 0, posY: 600 });
  expect(
    await rows(
      f.db,
      sql`SELECT id,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
  ).toEqual(before.map((row) => (row[0] === second.id ? [row[0], 0, 600, ...row.slice(3)] : row)));
  expect(await rows(f.db, sql`SELECT inventory_id,inventory_slot FROM card`)).toEqual([
    [null, null],
    [null, null],
    [null, null],
  ]);
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
  const groups = [stowed.group, returned.group, positioned.group];
  expect(groups.map((group) => group.executions[1].kind)).toEqual([
    "inventories.stow",
    "inventories.take",
    "inventories.take",
  ]);
  for (const group of groups) {
    const child = group.executions[1];
    expect(child.input).toMatchObject({ args: { namespaceId: namespace.id } });
    expect(Object.values(group.generated)).toEqual([{ type: "child-id", value: child.id }]);
    expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
      group.invocation.input,
    );
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
  }
});

it.each(["put", "take"] as const)(
  "refuses unenrolled CLI inventory %s before reference reads",
  async (mode) => {
    const f = await fixture(false),
      before = await state(f.db);
    const common = { db: f.db, context, cards: ["missing"] };
    const attempt =
      mode === "put"
        ? transferInventoryWithActions({ ...common, operation: "put", inventory: "missing" })
        : transferInventoryWithActions({ ...common, operation: "take" });
    await expect(attempt).rejects.toThrow("Managed service writes require workspace enrollment");
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures CLI inventory put and take from fresh processes", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const { inventory } = await createInventoryWithActions({ db: f.db, context, x: 30, y: 40 });
  const first = await createCardWithActions({ db: f.db, context, content: "First", x: 50, y: 60 });
  const second = await createCardWithActions({
    db: f.db,
    context,
    content: "Second",
    x: 70,
    y: 80,
  });
  const before = await rows(
    f.db,
    sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
  );
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  const entry = resolve("packages/kozane/src/cli/index.ts");
  for (const args of [
    ["inventory", "put", inventory.id, first.id, second.id, "--slot", "0"],
    ["inventory", "take", first.id],
    ["inventory", "take", second.id, "--x", "-10", "--y", "900"],
  ]) {
    const result = spawnSync(process.execPath, ["--import", loader, entry, ...args], {
      cwd: f.root,
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  }
  expect(
    await rows(f.db, sql`SELECT id,inventory_id,inventory_slot,pos_x,pos_y FROM card ORDER BY id`),
  ).toEqual([
    [first.id, null, null, 50, 60],
    [second.id, null, null, 0, 900],
  ]);
  expect(
    await rows(
      f.db,
      sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
  ).toEqual(before);
  const actions = await rows(
    f.db,
    sql`SELECT root_id,kind FROM action WHERE parent_id IS NOT NULL ORDER BY seq DESC LIMIT 3`,
  );
  expect(actions.map((row) => row[1])).toEqual([
    "inventories.take",
    "inventories.take",
    "inventories.stow",
  ]);
  for (const [rootId] of actions)
    expect(await manifest(f.db, String(rootId))).toEqual({ version: 1, entries: [] });
});

it.each([false, true])(
  "captures CLI batch targets with a shared clock and scope=%s",
  async (scoped) => {
    const f = await fixture();
    const seeded = await seedNamespaceWithActions({ db: f.db, name: "main" });
    const layer = await changeStructureWithActions({
      db: f.db,
      context,
      kind: "layer",
      operation: "create",
      name: "Review",
    });
    const partition = await changeStructureWithActions({
      db: f.db,
      context,
      kind: "partition",
      operation: "create",
      name: "Archive",
    });
    const scope = await createScopeWithActions({ db: f.db, context, name: "Alpha" });
    await f.db.run(
      sql`INSERT INTO taskspace_local VALUES('orphan','local/batch','workspace_relative',9223372036854775807)`,
    );
    const local = await rows(
      f.db,
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
    );
    const contents = [" one ", "two", "三"];
    const batch = await createCardBatchWithActions({
      db: f.db,
      context: createServiceContext({ canvasWidth: 800, canvasHeight: 600 }),
      contents,
      x: 999,
      y: -5,
      ...(scoped
        ? {
            namespace: seeded.namespace.id,
            layer: "review",
            partition: partition.targetId,
            scope: scope.id,
          }
        : {}),
    });
    expect(batch.namespaceId).toBe(seeded.namespace.id);
    if (scoped)
      expect(batch).toMatchObject({
        layerId: layer.targetId,
        partitionId: partition.targetId,
        scopeId: scope.id,
      });
    expect(batch.inventory.name).toBe("Squash 1");
    expect(batch.inventory.posX).toBe(800);
    expect(batch.inventory.posY).toBe(0);
    const generated = Object.values(batch.group.generated),
      clock = generated.find((binding) => binding.type === "clock")!.value;
    expect(generated).toHaveLength(6);
    expect(generated).toEqual(
      expect.arrayContaining([
        { type: "child-id", value: batch.group.executions[1].id },
        { type: "entity-id", value: batch.inventory.id },
        ...batch.ids.map((id) => ({ type: "entity-id", value: id })),
        { type: "clock", value: clock },
      ]),
    );
    expect(
      await rows(
        f.db,
        sql`SELECT id,partition_id,layer_id,content,pos_x,pos_y,inventory_slot,created_at,updated_at FROM card ORDER BY inventory_slot`,
      ),
    ).toEqual(
      batch.ids.map((id, index) => [
        id,
        batch.partitionId,
        batch.layerId,
        ["one", "two", "三"][index],
        800,
        index * 160,
        index,
        clock,
        clock,
      ]),
    );
    expect(await rows(f.db, sql`SELECT scope_id,card_id FROM scope_rel ORDER BY card_id`)).toEqual(
      scoped ? batch.ids.toSorted().map((id) => [scope.id, id]) : [],
    );
    expect((await readActionHistoryRoot(f.db, batch.group.invocation.id))!.root.input).toEqual(
      batch.group.invocation.input,
    );
    expect(await manifest(f.db, batch.group.invocation.id)).toEqual({ version: 1, entries: [] });
    expect(
      await rows(
        f.db,
        sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
      ),
    ).toEqual(local);
  },
);

it("refuses unenrolled CLI batch creation before namespace reads", async () => {
  const f = await fixture(false),
    before = await state(f.db);
  await expect(
    createCardBatchWithActions({ db: f.db, context, namespace: "missing", contents: ["New"] }),
  ).rejects.toThrow("Managed service writes require workspace enrollment");
  expect(await state(f.db)).toEqual(before);
});

it("captures additive CLI glue alignment, unglue and durable no-ops with retained evidence", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const ids: string[] = [];
  for (const [content, x, y] of [
    ["First", 96, 48],
    ["Second", 500, 400],
    ["Third", 700, 600],
    ["Fourth", 200, 300],
  ] as const)
    ids.push((await createCardWithActions({ db: f.db, context, content, x, y })).id);
  await glueCardsWithActions({ db: f.db, context, cards: ids.slice(0, 2) });
  await glueCardsWithActions({ db: f.db, context, cards: ids.slice(2) });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/glue','workspace_relative',9223372036854775807)`,
  );
  const timestamps = await rows(
      f.db,
      sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
    local = await rows(
      f.db,
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
    );
  const glued = await glueCardsWithActions({
    db: f.db,
    context: createServiceContext({ canvasWidth: 800, canvasHeight: 600 }),
    cards: [ids[1], ids[2], ids[0], ids[1]],
    add: true,
    layout: { defaultCardWidth: 210, defaultFontSize: 11.5 },
  });
  expect(glued.cardIds).toEqual(ids);
  expect(glued.group.executions.map((entry) => entry.kind)).toEqual([
    "system.compose",
    "glues.create",
    "cards.updatePositions",
  ]);
  expect(Object.values(glued.group.generated)).toHaveLength(3);
  expect(Object.values(glued.group.generated)).toEqual(
    expect.arrayContaining([
      { type: "child-id", value: glued.group.executions[1].id },
      { type: "child-id", value: glued.group.executions[2].id },
      { type: "entity-id", value: glued.result.glueId },
    ]),
  );
  expect(await rows(f.db, sql`SELECT id,pos_x,pos_y FROM card ORDER BY id`)).toEqual(
    ids.map((id, index) => [id, 96, 48 + index * 96]),
  );
  expect(await rows(f.db, sql`SELECT glue_id,card_id FROM glue_rel ORDER BY card_id`)).toEqual(
    ids.map((id) => [glued.result.glueId, id]),
  );
  const unglued = await unglueCardsWithActions({ db: f.db, context, cards: [ids[0]] });
  expect(await rows(f.db, sql`SELECT card_id FROM glue_rel ORDER BY card_id`)).toEqual(
    ids.slice(1).map((id) => [id]),
  );
  const removed = await unglueCardsWithActions({ db: f.db, context, cards: ids.slice(1) }),
    noop = await unglueCardsWithActions({ db: f.db, context, cards: [ids[0]] });
  expect(await rows(f.db, sql`SELECT id FROM glue`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT glue_id,card_id FROM glue_rel`)).toEqual([]);
  for (const group of [unglued.group, removed.group, noop.group])
    expect(Object.values(group.generated)).toEqual([
      { type: "child-id", value: group.executions[1].id },
    ]);
  for (const group of [glued.group, unglued.group, removed.group, noop.group]) {
    expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
      group.invocation.input,
    );
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
  }
  expect(
    await rows(
      f.db,
      sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
  ).toEqual(timestamps);
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
});

it.each(["stored", "mixed glue", "mixed unglue"] as const)(
  "retains CLI %s refusals before shared changes",
  async (mode) => {
    const f = await fixture();
    await seedNamespaceWithActions({ db: f.db, name: "main" });
    const first = await createCardWithActions({ db: f.db, context, content: "First" });
    let second: string;
    if (mode === "stored") {
      second = (await createCardWithActions({ db: f.db, context, content: "Stored" })).id;
      const { inventory } = await createInventoryWithActions({ db: f.db, context, x: 0, y: 0 });
      await transferInventoryWithActions({
        db: f.db,
        context,
        operation: "put",
        inventory: inventory.id,
        cards: [second],
      });
    } else {
      const target = await changeNamespaceWithActions({
        db: f.db,
        context,
        operation: "create",
        name: "Other",
      });
      second = (
        await createCardWithActions({ db: f.db, context, namespace: target.id, content: "Foreign" })
      ).id;
    }
    const before = await state(f.db),
      options = { db: f.db, context, cards: [first.id, second] };
    await expect(
      mode === "mixed unglue" ? unglueCardsWithActions(options) : glueCardsWithActions(options),
    ).rejects.toThrow(
      mode === "stored"
        ? "Stored cards cannot be glued. Take them out of their inventory first."
        : "Cards must belong to the same namespace.",
    );
    expect(await state(f.db)).toEqual(before);
  },
);

it.each(["glue", "unglue"] as const)(
  "refuses unenrolled CLI %s before references",
  async (mode) => {
    const f = await fixture(false),
      before = await state(f.db),
      options = { db: f.db, context, cards: ["missing"] };
    await expect(
      mode === "glue" ? glueCardsWithActions(options) : unglueCardsWithActions(options),
    ).rejects.toThrow("Managed service writes require workspace enrollment");
    expect(await state(f.db)).toEqual(before);
  },
);

it("captures CLI namespace moves with exact structure names, storage release and retained evidence", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const layer = await changeStructureWithActions({
      db: f.db,
      context,
      kind: "layer",
      operation: "create",
      name: "Review",
    }),
    partition = await changeStructureWithActions({
      db: f.db,
      context,
      kind: "partition",
      operation: "create",
      name: "Archive",
    });
  const first = await createCardWithActions({
      db: f.db,
      context,
      layer: layer.targetId,
      partition: partition.targetId,
      content: "First",
      x: 10,
      y: 20,
    }),
    second = await createCardWithActions({ db: f.db, context, content: "Second", x: 50, y: 60 }),
    third = await createCardWithActions({ db: f.db, context, content: "Third", x: 90, y: 100 });
  const { inventory } = await createInventoryWithActions({ db: f.db, context, x: 0, y: 0 });
  await transferInventoryWithActions({
    db: f.db,
    context,
    operation: "put",
    inventory: inventory.id,
    cards: [first.id],
  });
  await glueCardsWithActions({ db: f.db, context, cards: [second.id, third.id] });
  const scope = await createScopeWithActions({ db: f.db, context, name: "Alpha" });
  await changeScopeWithActions({
    db: f.db,
    context,
    operation: "add",
    scope: scope.id,
    cards: [first.id, second.id],
  });
  const target = await changeNamespaceWithActions({
    db: f.db,
    context,
    operation: "create",
    name: "Destination",
  });
  const retained = await createCardWithActions({
    db: f.db,
    context,
    namespace: target.id,
    content: "Retained",
    x: 70,
    y: 80,
  });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/namespace-move','workspace_relative',9223372036854775807)`,
  );
  const before = await rows(
      f.db,
      sql`SELECT c.id,p.name,l.name,c.pos_x,c.pos_y,CAST(c.created_at AS TEXT),CAST(c.updated_at AS TEXT) FROM card c JOIN partition p ON p.id=c.partition_id JOIN layer l ON l.id=c.layer_id ORDER BY c.id`,
    ),
    local = await rows(
      f.db,
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
    );
  const moved = await moveCardsWithActions({
    db: f.db,
    context,
    cards: [first.id, second.id, third.id],
    target: target.id,
  });
  expect(moved.cardIds).toEqual([first.id, second.id, third.id]);
  expect(moved.targetNamespaceId).toBe(target.id);
  expect(moved.group.executions.map((entry) => entry.kind)).toEqual([
    "system.compose",
    "cards.move",
  ]);
  expect(
    await rows(
      f.db,
      sql`SELECT DISTINCT p.namespace_id FROM card c JOIN partition p ON p.id=c.partition_id`,
    ),
  ).toEqual([[target.id]]);
  expect(
    await rows(
      f.db,
      sql`SELECT c.id,p.name,l.name,c.pos_x,c.pos_y,CAST(c.created_at AS TEXT),CAST(c.updated_at AS TEXT) FROM card c JOIN partition p ON p.id=c.partition_id JOIN layer l ON l.id=c.layer_id ORDER BY c.id`,
    ),
  ).toEqual(before);
  expect(await rows(f.db, sql`SELECT id FROM card WHERE inventory_id IS NOT NULL`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT id FROM inventory`)).toEqual([[inventory.id]]);
  expect(await rows(f.db, sql`SELECT id FROM glue`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT glue_id,card_id FROM glue_rel`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT card_id FROM scope_rel ORDER BY card_id`)).toEqual(
    [first.id, second.id].toSorted().map((id) => [id]),
  );
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
  const generated = Object.values(moved.group.generated);
  expect(generated).toHaveLength(3);
  expect(generated.filter((binding) => binding.type === "clock")).toEqual([]);
  const identities = (
    await rows(f.db, sql`SELECT partition_id,layer_id FROM card WHERE id=${first.id}`)
  )[0];
  expect(generated).toEqual(
    expect.arrayContaining([
      { type: "child-id", value: moved.group.executions[1].id },
      ...identities.map((value) => ({ type: "entity-id", value })),
    ]),
  );
  expect((await readActionHistoryRoot(f.db, moved.group.invocation.id))!.root.input).toEqual(
    moved.group.invocation.input,
  );
  expect(await manifest(f.db, moved.group.invocation.id)).toEqual({ version: 1, entries: [] });
  expect(await rows(f.db, sql`SELECT id FROM card WHERE id=${retained.id}`)).toEqual([
    [retained.id],
  ]);
});

it.each(["same", "mixed", "duplicate"] as const)(
  "retains CLI namespace-move %s refusals atomically",
  async (mode) => {
    const f = await fixture();
    await seedNamespaceWithActions({ db: f.db, name: "main" });
    const first = await createCardWithActions({ db: f.db, context, content: "First" }),
      target = await changeNamespaceWithActions({
        db: f.db,
        context,
        operation: "create",
        name: "Destination",
      }),
      foreign = await createCardWithActions({
        db: f.db,
        context,
        namespace: target.id,
        content: "Foreign",
      });
    const before = await state(f.db);
    await expect(
      moveCardsWithActions({
        db: f.db,
        context,
        cards:
          mode === "mixed"
            ? [first.id, foreign.id]
            : mode === "duplicate"
              ? [first.id, first.id]
              : [first.id],
        target: mode === "same" ? first.namespaceId : target.id,
      }),
    ).rejects.toThrow(
      mode === "same"
        ? "Target namespace must differ from source"
        : "Cards must belong to the same source namespace.",
    );
    expect(await state(f.db)).toEqual(before);
  },
);

it("refuses unenrolled CLI namespace moves before card or destination reads", async () => {
  const f = await fixture(false),
    before = await state(f.db);
  await expect(
    moveCardsWithActions({ db: f.db, context, cards: ["missing"], target: "missing" }),
  ).rejects.toThrow("Managed service writes require workspace enrollment");
  expect(await state(f.db)).toEqual(before);
});

it("captures version 4 batch creation and version 8 namespace moves through the same host", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const batch = await createCardBatchWithActions({ db: f.db, context, contents: ["One", "Two"] });
  const target = await changeNamespaceWithActions({
    db: f.db,
    context,
    operation: "create",
    name: "Destination",
  });
  const moved = await moveCardsWithActions({
    db: f.db,
    context,
    cards: batch.ids,
    target: target.id,
  });
  expect(batch.group.invocation.contractVersion).toBe(4);
  expect(moved.group.invocation.contractVersion).toBe(8);
  expect(
    await rows(
      f.db,
      sql`SELECT a.kind,a.contract_ver FROM action a WHERE a.root_id=${moved.group.invocation.id} ORDER BY seq`,
    ),
  ).toEqual([
    ["system.compose", 8],
    ["cards.move", 8],
  ]);
  expect(
    await rows(
      f.db,
      sql`SELECT DISTINCT p.namespace_id FROM card c JOIN partition p ON p.id=c.partition_id`,
    ),
  ).toEqual([[target.id]]);
  await manifest(f.db, batch.group.invocation.id);
  await manifest(f.db, moved.group.invocation.id);
});

it("captures CLI card deletion with ordered targets, glue cleanup and retained local evidence", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const first = await createCardWithActions({ db: f.db, context, content: "First" }),
    stored = await createCardWithActions({ db: f.db, context, content: "Stored" }),
    retained = await createCardWithActions({ db: f.db, context, content: "Retained" });
  const { inventory } = await createInventoryWithActions({ db: f.db, context, x: 0, y: 0 });
  await transferInventoryWithActions({
    db: f.db,
    context,
    operation: "put",
    inventory: inventory.id,
    cards: [stored.id],
  });
  const scope = await createScopeWithActions({ db: f.db, context, name: "Alpha" });
  await changeScopeWithActions({
    db: f.db,
    context,
    operation: "add",
    scope: scope.id,
    cards: [first.id, stored.id, retained.id],
  });
  await glueCardsWithActions({ db: f.db, context, cards: [first.id, retained.id] });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/delete','workspace_relative',9223372036854775807)`,
  );
  const local = await rows(
      f.db,
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
    ),
    timestamps = await rows(
      f.db,
      sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id=${retained.id}`,
    );
  const removed = await deleteCardsWithActions({ db: f.db, context, cards: [stored.id, first.id] });
  expect(removed.cardIds).toEqual([stored.id, first.id]);
  expect(removed.group.executions.map((entry) => entry.kind)).toEqual([
    "system.compose",
    "cards.remove",
  ]);
  expect(Object.values(removed.group.generated)).toEqual([
    { type: "child-id", value: removed.group.executions[1].id },
  ]);
  expect(await rows(f.db, sql`SELECT id FROM card`)).toEqual([[retained.id]]);
  expect(await rows(f.db, sql`SELECT scope_id,card_id FROM scope_rel`)).toEqual([
    [scope.id, retained.id],
  ]);
  expect(await rows(f.db, sql`SELECT id FROM glue`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT glue_id,card_id FROM glue_rel`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT id FROM inventory`)).toEqual([[inventory.id]]);
  expect(
    await rows(f.db, sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`),
  ).toEqual(timestamps);
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
  expect((await readActionHistoryRoot(f.db, removed.group.invocation.id))!.root.input).toEqual(
    removed.group.invocation.input,
  );
  expect(await manifest(f.db, removed.group.invocation.id)).toEqual({ version: 1, entries: [] });
});

it.each(["before", "complete"] as const)(
  "rolls back CLI deletion and local SQL after a %s callback refusal",
  async (stage) => {
    const f = await fixture();
    await seedNamespaceWithActions({ db: f.db, name: "main" });
    const card = await createCardWithActions({
      db: f.db,
      context,
      content: "Retained after failure",
    });
    await f.db.run(
      sql`INSERT INTO taskspace_local VALUES('orphan','local/original','workspace_relative',9223372036854775807)`,
    );
    const before = await state(f.db),
      failure = Object.assign(Error("Local unique refusal"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
    await expect(
      deleteCardsWithActions({
        db: f.db,
        context,
        cards: [card.id],
        local: {
          before: async (tx) => {
            await tx.run(
              sql`UPDATE taskspace_local SET path='local/changed' WHERE taskspace_id='orphan'`,
            );
            if (stage === "before") throw failure;
          },
          complete: async () => {
            if (stage === "complete") throw failure;
          },
        },
      }),
    ).rejects.toBe(failure);
    expect(await state(f.db)).toEqual(before);
    const retry = await deleteCardsWithActions({ db: f.db, context, cards: [card.id] });
    expect(await rows(f.db, sql`SELECT id FROM card`)).toEqual([]);
    expect((await readActionHistoryRoot(f.db, retry.group.invocation.id))!.root.input).toEqual(
      retry.group.invocation.input,
    );
    expect(await manifest(f.db, retry.group.invocation.id)).toEqual({ version: 1, entries: [] });
  },
);

it("refuses unenrolled CLI card deletion before references or local callbacks", async () => {
  const f = await fixture(false),
    before = await state(f.db),
    local = { before: vi.fn(async () => {}), complete: vi.fn(async () => {}) };
  await expect(
    deleteCardsWithActions({ db: f.db, context, cards: ["missing"], local }),
  ).rejects.toThrow("Managed service writes require workspace enrollment");
  expect(local.before).not.toHaveBeenCalled();
  expect(local.complete).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("hands off upload pins during batch capture and preserves image history through CLI deletion hooks", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const image = await upload(f);
  const batch = await createCardBatchWithActions({
    db: f.db,
    context,
    contents: [image.content, "Text"],
  });
  expect(await rows(f.db, sql`SELECT state FROM local_image_upload`)).toEqual([["completed"]]);
  const deletion = prepareImageDeletion(f.root, f.db);
  const removed = await deleteCardsWithActions({
    db: f.db,
    context,
    cards: batch.ids,
    local: { before: deletion.capture, complete: deletion.complete },
  });
  await deletion.committed();
  for (const group of [batch.group, removed.group])
    expect((await manifest(f.db, group.invocation.id)).entries.map((entry) => entry.name)).toEqual([
      `.kozane/assets/images/${image.filename}`,
    ]);
  expect(await rows(f.db, sql`SELECT 1 FROM card`)).toEqual([]);
  expect(await fs.readFile(image.path)).toEqual(imageBytes);
});

it("rolls back a CLI completion failure with pending uploads and retries once with fresh bindings", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const image = await upload(f),
    before = await state(f.db);
  const failure = Error("CLI completion refused");
  await expect(
    createCardWithActions({
      db: f.db,
      context,
      content: image.content,
      completeLocal: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  expect(await fs.readFile(image.path)).toEqual(imageBytes);
  const retry = await createCardWithActions({ db: f.db, context, content: image.content });
  expect(await rows(f.db, sql`SELECT state FROM local_image_upload`)).toEqual([["completed"]]);
  expect(await rows(f.db, sql`SELECT 1 FROM card`)).toHaveLength(1);
  expect((await readActionHistoryRoot(f.db, retry.group.invocation.id))!.root.input).toEqual(
    retry.group.invocation.input,
  );
  expect(
    (await manifest(f.db, retry.group.invocation.id)).entries.map((entry) => entry.name),
  ).toEqual([`.kozane/assets/images/${image.filename}`]);
});

it("retains unrelated local metadata while capturing version 6 reattachment and version 5 pruning", async () => {
  const f = await fixture();
  const seeded = await seedNamespaceWithActions({ db: f.db, name: "main" });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/keep','workspace_relative',9223372036854775807)`,
  );
  const completeLocal = vi.fn(async (tx: Tx) => {
    await tx.run(
      sql`INSERT INTO taskspace_local VALUES('attached','local/new','workspace_relative',1)`,
    );
  });
  const attached = await reattachTaskspaceWithActions({
    db: f.db,
    context,
    taskspaceId: "attached",
    input: { namespaceId: seeded.namespace.id, name: " Attached 日本語 " },
    completeLocal,
  });
  expect(completeLocal).toHaveBeenCalledTimes(1);
  expect(attached.invocation.input).toEqual({
    args: { taskspaceId: "attached" },
    body: { namespaceId: seeded.namespace.id, name: " Attached 日本語 " },
  });
  const clock = Object.values(attached.generated).find((binding) => binding.type === "clock")!;
  expect(Object.values(attached.generated)).toEqual([clock]);
  expect(
    await rows(
      f.db,
      sql`SELECT scope_id,name,created_at,updated_at FROM taskspace WHERE id='attached'`,
    ),
  ).toEqual([[null, " Attached 日本語 ", clock.value, clock.value]]);
  expect((await readActionHistoryRoot(f.db, attached.invocation.id))!.root.input).toEqual(
    attached.invocation.input,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local ORDER BY taskspace_id`,
  );
  const pruned = await pruneTaskspaceWithActions({ db: f.db, context, taskspaceId: "attached" });
  const repeated = await pruneTaskspaceWithActions({ db: f.db, context, taskspaceId: "attached" });
  expect(attached.invocation.contractVersion).toBe(6);
  expect(pruned.invocation.contractVersion).toBe(5);
  for (const group of [pruned, repeated]) {
    expect(group.invocation.input).toEqual({ args: { taskspaceId: "attached" } });
    expect(group.executions).toHaveLength(1);
    expect(group.generated).toEqual({});
    expect(group.result).toEqual({ ok: true });
    expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
      group.invocation.input,
    );
    expect(await manifest(f.db, group.invocation.id)).toEqual({ version: 1, entries: [] });
  }
  expect(
    await rows(
      f.db,
      sql`SELECT 1 FROM action_effect WHERE effect_set_id=${repeated.invocation.id}`,
    ),
  ).toEqual([]);
  expect(await rows(f.db, sql`SELECT 1 FROM taskspace`)).toEqual([]);
  expect(
    await rows(
      f.db,
      sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local ORDER BY taskspace_id`,
    ),
  ).toEqual(local);
  expect(local).toContainEqual(["orphan", "local/keep", "9223372036854775807"]);
  await manifest(f.db, attached.invocation.id);
});

it("refuses unenrolled CLI pruning without changing shared or local evidence", async () => {
  const f = await fixture(false),
    before = await state(f.db);
  await expect(
    pruneTaskspaceWithActions({ db: f.db, context, taskspaceId: "missing" }),
  ).rejects.toThrow("Managed service writes require workspace enrollment");
  expect(await state(f.db)).toEqual(before);
});

it("refuses unenrolled CLI reattachment before local completion", async () => {
  const f = await fixture(false),
    before = await state(f.db),
    completeLocal = vi.fn(async () => {});
  await expect(
    reattachTaskspaceWithActions({
      db: f.db,
      context,
      taskspaceId: "missing",
      input: { namespaceId: null, name: "Exact" },
      completeLocal,
    }),
  ).rejects.toThrow("Managed service writes require workspace enrollment");
  expect(completeLocal).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("rolls back CLI reattachment and local observations together before a fresh retry", async () => {
  const f = await fixture();
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('discovered','local/old','absolute',9223372036854775807)`,
  );
  const before = await state(f.db),
    failure = Error("Local reattachment refused");
  const completeLocal = vi.fn(async (tx: Tx) => {
    await tx.run(
      sql`UPDATE taskspace_local SET path='changed',last_seen_at=0 WHERE taskspace_id='discovered'`,
    );
    throw failure;
  });
  const options = {
    db: f.db,
    context,
    taskspaceId: "discovered",
    input: { namespaceId: null, name: "Exact" },
  };
  await expect(reattachTaskspaceWithActions({ ...options, completeLocal })).rejects.toBe(failure);
  expect(completeLocal).toHaveBeenCalledTimes(1);
  expect(await state(f.db)).toEqual(before);
  const retried = await reattachTaskspaceWithActions({
    ...options,
    completeLocal: async (tx) => {
      await tx.run(
        sql`UPDATE taskspace_local SET path='local/discovered',path_kind='workspace_relative',last_seen_at=0 WHERE taskspace_id='discovered'`,
      );
    },
  });
  expect(retried.result).toEqual({ ok: true });
  expect(
    await rows(f.db, sql`SELECT namespace_id,scope_id,name FROM taskspace WHERE id='discovered'`),
  ).toEqual([[null, null, "Exact"]]);
  expect(
    await rows(
      f.db,
      sql`SELECT path,path_kind,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id='discovered'`,
    ),
  ).toEqual([["local/discovered", "workspace_relative", "0"]]);
  expect((await readActionHistoryRoot(f.db, retried.invocation.id))!.root.input).toEqual(
    retried.invocation.input,
  );
  expect(await manifest(f.db, retried.invocation.id)).toEqual({ version: 1, entries: [] });
});

it("refuses unenrolled CLI seeding and repair without changing shared or local evidence", async () => {
  const ordinary = await fixture(false);
  const before = await state(ordinary.db);
  await expect(seedNamespaceWithActions({ db: ordinary.db, name: "main" })).rejects.toThrow(
    "Managed service writes require workspace enrollment",
  );
  await expect(repairInventoriesWithActions({ db: ordinary.db, context })).rejects.toThrow(
    "Managed service writes require workspace enrollment",
  );
  expect(await state(ordinary.db)).toEqual(before);
  expect(await rows(ordinary.db, sql`SELECT 1 FROM action`)).toEqual([]);
});

it("refuses a raw managed CLI write before a host is installed", async () => {
  const f = await fixture(false);
  const raw = await openRawDb(fileDbUrl(join(f.root, ".kozane", "kozane.db")));
  connections.push(raw);
  const before = await state(f.db);
  await expect(seedNamespaceWithActions({ db: raw.db, name: "main" })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  await expect(
    changeNamespaceWithActions({ db: raw.db, context, operation: "create", name: "New" }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(
    changeNamespaceWithActions({ db: raw.db, context, operation: "default", target: "missing" }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(repairInventoriesWithActions({ db: raw.db, context })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  await expect(
    pruneTaskspaceWithActions({ db: raw.db, context, taskspaceId: "missing" }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(
    changeStructureWithActions({
      db: raw.db,
      context,
      kind: "layer",
      operation: "create",
      name: "New",
    }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(
    changeStructureWithActions({
      db: raw.db,
      context,
      kind: "partition",
      operation: "delete",
      target: "missing",
    }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(
    assignCardsWithActions({
      db: raw.db,
      context,
      operation: "layer",
      cards: ["missing"],
      target: "missing",
    }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(
    assignCardsWithActions({
      db: raw.db,
      context,
      operation: "partition",
      cards: ["missing"],
      target: "missing",
    }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(moveCardWithActions({ db: raw.db, context, card: "missing", x: 1 })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  await expect(
    editCardWithActions({ db: raw.db, context, card: "missing", content: "Revised" }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  const local = { before: vi.fn(async () => {}), complete: vi.fn(async () => {}) };
  await expect(glueCardsWithActions({ db: raw.db, context, cards: ["missing"] })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  await expect(unglueCardsWithActions({ db: raw.db, context, cards: ["missing"] })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  await expect(
    moveCardsWithActions({ db: raw.db, context, cards: ["missing"], target: "missing" }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(
    deleteCardsWithActions({ db: raw.db, context, cards: ["missing"], local }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(
    deleteNamespaceWithActions({ db: raw.db, context, target: "missing", local }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  expect(local.before).not.toHaveBeenCalled();
  expect(local.complete).not.toHaveBeenCalled();
  const completeLocal = vi.fn(async () => {});
  await expect(
    createCardBatchWithActions({ db: raw.db, context, namespace: "missing", contents: ["New"] }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(
    createCardWithActions({
      db: raw.db,
      context,
      namespace: "missing",
      content: "New",
      completeLocal,
    }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  await expect(
    reattachTaskspaceWithActions({
      db: raw.db,
      context,
      taskspaceId: "missing",
      input: { namespaceId: null, name: "Exact" },
      completeLocal,
    }),
  ).rejects.toThrow("Managed CLI writes require an enrolled action host");
  expect(completeLocal).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("refuses a CLI recording override without allocating identities or changing capture evidence", async () => {
  const f = await fixture();
  const before = await state(f.db);
  const allocateId = vi.fn(() => "override-child");
  const enter = vi.fn(async () => {});
  const execute = vi.fn(async () => {
    throw Error("Override executed");
  });
  expect(() =>
    runHostedCliAction(
      f.db,
      prepareCliReferenceAction(context, {
        id: "explicit-cli",
        bindings: createActionBindings({
          mode: "record",
          allocateId,
          now: () => 1,
        }),
        persistence: { enter, leave: vi.fn(async () => {}), complete: vi.fn(async () => {}) },
      }),
      execute,
    ),
  ).toThrow("Managed CLI actions do not accept recording overrides");
  expect(allocateId).not.toHaveBeenCalled();
  expect(enter).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("rolls back a repair after missing image bytes and retains exact evidence for a successful retry", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const image = await upload(f);
  const batch = await createCardBatchWithActions({
    db: f.db,
    context,
    contents: ["word ".repeat(40), image.content],
  });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/repair','workspace_relative',9223372036854775807)`,
  );
  const timestamps = await rows(
    f.db,
    sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
  );
  await overlapStoredCard(f.db, batch.ids[1]);
  await fs.unlink(image.path);
  const before = await state(f.db);
  await expect(repairInventoriesWithActions({ db: f.db, context })).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
  await fs.writeFile(image.path, imageBytes);
  const repaired = await repairInventoriesWithActions({ db: f.db, context });
  expect(repaired.repair.moved.map((entry) => entry.cardId)).toEqual([batch.ids[1]]);
  expect(repaired.group.generated).toEqual({});
  expect(repaired.group.executions).toHaveLength(1);
  expect((await readActionHistoryRoot(f.db, repaired.group.invocation.id))!.root.input).toEqual({
    args: {},
    body: { target: "inventories" },
  });
  expect(
    await rows(
      f.db,
      sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
  ).toEqual(timestamps);
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);

  expect(
    (await manifest(f.db, repaired.group.invocation.id)).entries.map((entry) => entry.name),
  ).toEqual([`.kozane/assets/images/${image.filename}`]);
});

it("captures dirty and no-op CLI inventory repair from fresh processes", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const batch = await createCardBatchWithActions({
    db: f.db,
    context,
    contents: ["word ".repeat(40), "Below"],
  });
  await overlapStoredCard(f.db, batch.ids[1]);
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/repair','workspace_relative',9223372036854775807)`,
  );
  const timestamps = await rows(
    f.db,
    sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
  );
  const local = await rows(
    f.db,
    sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`,
  );
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  const entry = resolve("packages/kozane/src/cli/index.ts");
  for (const output of ["Inventories repaired.", "Inventories already consistent."]) {
    const result = spawnSync(process.execPath, ["--import", loader, entry, "inventory", "repair"], {
      cwd: f.root,
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(output);
  }
  expect(
    (await rows(f.db, sql`SELECT inventory_slot FROM card WHERE id=${batch.ids[1]}`))[0][0],
  ).toBeGreaterThan(6);
  expect(
    await rows(
      f.db,
      sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    ),
  ).toEqual(timestamps);
  expect(
    await rows(f.db, sql`SELECT taskspace_id,path,CAST(last_seen_at AS TEXT) FROM taskspace_local`),
  ).toEqual(local);
  const repairs = await rows(
    f.db,
    sql`SELECT id,input,generated FROM action WHERE kind='system.repair' AND parent_id IS NULL ORDER BY seq`,
  );
  expect(repairs).toHaveLength(2);
  for (const [id, input, generated] of repairs) {
    expect(JSON.parse(String(input))).toEqual({ args: {}, body: { target: "inventories" } });
    expect(JSON.parse(String(generated))).toEqual({});
    expect(await manifest(f.db, String(id))).toEqual({ version: 1, entries: [] });
  }
  expect(
    await rows(f.db, sql`SELECT 1 FROM action_effect WHERE effect_set_id=${String(repairs[0][0])}`),
  ).not.toEqual([]);
  expect(
    await rows(f.db, sql`SELECT 1 FROM action_effect WHERE effect_set_id=${String(repairs[1][0])}`),
  ).toEqual([]);
});

it("captures real CLI commands from fresh processes on an enrolled managed workspace", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  const entry = resolve("packages/kozane/src/cli/index.ts");
  for (const args of [
    ["layer", "add", "Process layer"],
    ["layer", "move", "Process layer", "down"],
    ["scope", "add", "Process scope"],
    ["warp", "add", "--x", "10", "--y", "20"],
    ["inventory", "add", "--x", "30", "--y", "40", "--name", "Process inventory"],
    ["inventory", "repair"],
  ]) {
    const result = spawnSync(process.execPath, ["--import", loader, entry, ...args], {
      cwd: f.root,
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  }
  expect(
    await rows(f.db, sql`SELECT kind FROM action WHERE parent_id IS NULL ORDER BY seq`),
  ).toEqual([
    ["system.compose"],
    ["system.compose"],
    ["system.compose"],
    ["system.compose"],
    ["system.compose"],
    ["system.compose"],
    ["system.repair"],
  ]);
  expect(await rows(f.db, sql`SELECT name FROM layer WHERE name='Process layer'`)).toEqual([
    ["Process layer"],
  ]);
  expect(await rows(f.db, sql`SELECT name FROM scope WHERE name='Process scope'`)).toEqual([
    ["Process scope"],
  ]);
  expect(
    await rows(f.db, sql`SELECT owner_kind,state FROM local_asset_manifest ORDER BY rowid`),
  ).toEqual([
    ["baseline", "retained"],
    ["effect-set", "retained"],
    ["effect-set", "retained"],
    ["effect-set", "retained"],
    ["effect-set", "retained"],
    ["effect-set", "retained"],
    ["effect-set", "retained"],
    ["effect-set", "retained"],
  ]);
});
