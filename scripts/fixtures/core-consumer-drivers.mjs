import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle as libsqlDrizzle } from "drizzle-orm/libsql";
import { drizzle as proxyDrizzle } from "drizzle-orm/sqlite-proxy";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { prepareSharedImportInput } from "@kozane/core";
import {
  captureActionHistoryCheckpoint,
  captureActionHistoryArchives,
  requireSharedRecoveryRunArchiveCheckpoint,
  describeActionHistoryCheckpointAssets,
  describeActionHistoryArchiveAssets,
  requireRunArchiveAssetCheckpoint,
  parseRecoveryBundleSources,
  describeRecoveryBundleIndex,
  requireRecoveryBundleCheckpoint,
  installSharedOnlyRecoverySnapshot,
  installRecoveryActionHistory,
  inspectRecoveryMaterialization,
  inspectRecoveryActivationProgress,
  installRecoveryMaterialization,
  verifyRecoveryActivation,
  blockRecoveryWrites,
  activateRecoveryEpoch,
  readRecoveryEpochActivation,
  readActiveRecoveryMaterialization,
  captureActiveRecoveryCheckpoint,
  readRecoveryWriteBlock,
  readRecoveryMaterializationInstallation,
  rememberActionHistoryCheckpoint,
  requireStoredSharedRecoveryActionCheckpoint,
  parseSharedRecoveryProjection,
  requireSharedRecoveryActionCheckpoint,
} from "@kozane/core/recovery";
import {
  createActionBindings,
  actionBindingPath,
  createServiceActionRegistryV8,
  composeActionsV8,
  createActionHistoryCaptureHooks,
  enrollEmptyActionWorkspace,
  readActionWorkspaceEnrollment,
  readActionHistoryRoot,
  inspectActionHistoryOrigin,
  effectAssetNames,
  selectAssetManifest,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  createServiceActionRegistryV6,
  createServiceActionRegistryV7,
  composeActionsV7,
  composeActionsV3,
  composeActionsV4,
  composeActionsV5,
  composeActionsV6,
  runActionGroup,
  withActionReplayTransaction,
  withActionRecordingTransaction,
} from "@kozane/core/actions";
import {
  createDatabaseAdapter,
  createServiceContext,
  withTx,
  withReadTx,
  records,
} from "@kozane/core/database";
import {
  applyMigrations,
  validateDatabaseSchema,
  validateDatabaseMigrationHistory,
  migrations,
} from "@kozane/core/migrations";
import { namespaces, cards, snapshot, taskspaces } from "@kozane/core/services";
import * as schema from "@kozane/core/schema";

const schemaVersion = migrations.at(-1).idx;
const wasm = await sqlite3InitModule();
let databaseId = 0;
function openDatabase(driver) {
  const engine =
    driver === "libsql"
      ? createClient({ url: pathToFileURL(resolve(`public-driver-${++databaseId}.sqlite3`)).href })
      : new wasm.oo1.DB(":memory:", "c");
  let handle;
  async function query(sql, args = []) {
    const rows = [];
    engine.exec({ sql, bind: args, rowMode: "array", resultRows: rows });
    return rows;
  }
  async function transaction(mode, operation) {
    if (driver === "libsql") {
      const tx = await engine.transaction(mode);
      try {
        const value = await operation(libsqlDrizzle(tx, { schema }));
        await tx.commit();
        return value;
      } catch (error) {
        await tx.rollback();
        throw error;
      } finally {
        tx.close();
      }
    }
    engine.exec(mode === "write" ? "BEGIN IMMEDIATE" : "BEGIN DEFERRED");
    try {
      const value = await operation(handle);
      engine.exec("COMMIT");
      return value;
    } catch (error) {
      engine.exec("ROLLBACK");
      throw error;
    }
  }
  handle =
    driver === "libsql"
      ? libsqlDrizzle(engine, { schema })
      : proxyDrizzle(
          async (sql, args, method) => {
            const rows = await query(sql, args);
            return { rows: method === "get" ? rows[0] : rows };
          },
          { schema },
        );
  const db = createDatabaseAdapter(handle, {
    read: (operation) => transaction("read", operation),
    write: (operation) => transaction("write", operation),
    migrate: async (prepare) => {
      const plan = await prepare(handle);
      if (driver === "libsql") {
        await engine.migrate(plan.map(({ sql, args }) => ({ sql, args: [...args] })));
        return;
      }
      engine.exec("PRAGMA foreign_keys=OFF; BEGIN DEFERRED");
      try {
        for (const { sql, args } of plan) await query(sql, args);
        engine.exec("COMMIT");
      } catch (error) {
        engine.exec("ROLLBACK");
        throw error;
      } finally {
        engine.exec("PRAGMA foreign_keys=ON");
      }
    },
  });
  return { db, engine };
}
for (const driver of ["libsql", "wasm"]) {
  const { db, engine } = openDatabase(driver);
  const validationEngines = [];
  const createValidationDatabase = async () => {
    const validation = openDatabase(driver);
    validationEngines.push(validation.engine);
    if (driver === "libsql") await validation.engine.execute("PRAGMA foreign_keys=ON");
    else validation.engine.exec("PRAGMA foreign_keys=ON");
    await applyMigrations(validation.db);
    return validation.db;
  };
  try {
    if (driver === "libsql") await engine.execute("PRAGMA foreign_keys=ON");
    else engine.exec("PRAGMA foreign_keys=ON");
    await applyMigrations(db);
    await validateDatabaseMigrationHistory(db, "complete");
    assert.equal((await validateDatabaseSchema(db)).matches, true);
    const context = createServiceContext();
    const recover = async () => {
      throw Error("File recovery is unavailable in this fixture");
    };
    const registry = createServiceActionRegistryV3({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    let allocated = 0;
    const bindings = () =>
      createActionBindings({
        mode: "record",
        allocateId: () => `public-child-${++allocated}`,
        now: () => 12345,
      });
    const createContext = (actions, db) => ({ actions, db, value: context });
    const recordRoot = (session, id, kind, input) =>
      session.record({
        registry,
        schemaVersion,
        bindings: bindings(),
        createContext,
        invocation: { id, kind, contractVersion: 3, input },
      });
    const ns = await namespaces.create(db, context, { name: `Packed ${driver}` });
    const initial = await snapshot.get(db, context, ns.id);
    const partitionId = initial.snapshot.partitions[0].id;
    assert.ok(
      (await withReadTx(db, (tx) => records.namespace.getAllNamespaces({ db: tx }))).some(
        (row) => row.id === ns.id,
      ),
    );
    const card = await withActionRecordingTransaction(db, async (session) => {
      const partition = await records.partition.getDefaultPartition({
        db: session.db,
        namespaceId: ns.id,
      });
      assert.equal(partition.id, partitionId);
      return (
        await recordRoot(session, "packed-card-create", "cards.create", {
          args: { namespaceId: ns.id },
          body: { partitionId: partition.id, content: "Public driver 日本語" },
        })
      ).result;
    });
    await cards.update(db, context, ns.id, card.id, { width: 240 });
    await cards.update(db, context, ns.id, card.id, { width: null });
    const failure = new Error("intentional rollback");
    await assert.rejects(
      withActionRecordingTransaction(db, async (session) => {
        await recordRoot(session, "packed-card-rollback", "cards.create", {
          args: { namespaceId: ns.id },
          body: { partitionId, content: "Must roll back" },
        });
        throw failure;
      }),
      (error) => error === failure,
    );
    const result = await snapshot.get(db, context, ns.id);
    assert.equal(result.snapshot.cards.length, 1);
    assert.equal(result.snapshot.cards[0].content, "Public driver 日本語");
    assert.equal(result.snapshot.cards[0].width, null);
    assert.equal(await snapshot.get(db, context, "00000000-0000-4000-8000-000000000000"), null);
    const recovered = await cards.create(db, context, ns.id, {
      partitionId,
      content: "Committed after rollback",
    });
    assert.ok(
      (await snapshot.get(db, context, ns.id)).snapshot.cards.some(
        (row) => row.id === recovered.id,
      ),
    );
    await cards.removeOne(db, context, ns.id, recovered.id);
    await cards.removeOne(db, context, ns.id, card.id);
    assert.equal((await snapshot.get(db, context, ns.id)).snapshot.cards.length, 0);
    const taskspaceScopeId = (
      await withActionRecordingTransaction(db, (session) =>
        recordRoot(session, "packed-taskspace-scope", "scopes.create", {
          args: { namespaceId: ns.id },
          body: { name: "Packed taskspace scope" },
        }),
      )
    ).result.id;
    const taskspaceId = (
      await withActionRecordingTransaction(db, (session) =>
        recordRoot(session, "packed-taskspace-create", "taskspaces.create", {
          args: { namespaceId: ns.id },
          body: { name: "Label", scopeId: taskspaceScopeId },
        }),
      )
    ).result.id;
    await withActionRecordingTransaction(db, (session) =>
      recordRoot(session, "packed-taskspace-rename", "taskspaces.rename", {
        args: { namespaceId: ns.id, taskspaceId },
        body: { name: "Renamed" },
      }),
    );
    const taskspace = await records.taskspace.getTaskspace({ db, taskspaceId });
    assert.equal(taskspace.name, "Renamed");
    assert.equal(taskspace.path, null);
    await withTx(db, (tx) =>
      records.taskspace.updateTaskspaceLocationInTx({
        db: tx,
        taskspaceId,
        path: "local-only",
        lastSeenAt: new Date(3000000),
      }),
    );
    const attached = await records.taskspace.getTaskspace({ db, taskspaceId });
    assert.equal(attached.path, "local-only");
    assert.equal(attached.lastSeenAt.getTime(), 3000000);
    assert.equal(attached.createdAt.getTime(), taskspace.createdAt.getTime());
    assert.equal(attached.updatedAt.getTime(), taskspace.updatedAt.getTime());
    await assert.rejects(
      withActionRecordingTransaction(db, async (session) => {
        await recordRoot(session, "packed-taskspace-refused-delete", "taskspaces.remove", {
          args: { namespaceId: ns.id, taskspaceId },
        });
        throw failure;
      }),
      (error) => error === failure,
    );
    assert.deepEqual(await records.taskspace.getTaskspace({ db, taskspaceId }), attached);
    await withActionRecordingTransaction(db, (session) =>
      recordRoot(session, "packed-taskspace-delete", "taskspaces.remove", {
        args: { namespaceId: ns.id, taskspaceId },
      }),
    );
    assert.equal(await records.taskspace.getTaskspace({ db, taskspaceId }), undefined);
    const scopeId = await withTx(db, (tx) =>
      records.scope.addScope({ db: tx, name: "Shared lifecycle scope" }),
    );
    const shared = await taskspaces.create(db, context, ns.id, {
      name: "  Shared / label  ",
      scopeId,
    });
    assert.equal(shared.name, "Shared / label");
    assert.equal("path" in shared, false);
    await records.taskspace.updateTaskspaceLocation({
      db,
      taskspaceId: shared.id,
      path: "device-attachment",
      lastSeenAt: new Date(1000),
    });
    const local = await records.taskspace.getAllTaskspaceLocalMetadata({ db });
    const renamed = await taskspaces.rename(db, context, ns.id, shared.id, {
      name: "Renamed / label",
    });
    assert.equal(renamed.name, "Renamed / label");
    assert.equal("lastSeenAt" in renamed, false);
    await taskspaces.remove(db, context, ns.id, shared.id);
    assert.equal(await records.taskspace.getTaskspace({ db, taskspaceId: shared.id }), undefined);
    assert.deepEqual(await records.taskspace.getAllTaskspaceLocalMetadata({ db }), local);

    const tables = {};
    for (const table of [
      schema.namespaceTable,
      schema.scopeTable,
      schema.scopeAreaTable,
      schema.partitionTable,
      schema.layerTable,
      schema.warpTable,
      schema.inventoryTable,
      schema.taskspaceTable,
      schema.cardTable,
      schema.glueTable,
      schema.glueRelTable,
      schema.scopeRelTable,
    ]) {
      const config = getTableConfig(table);
      const rows = await db.values(
        sql`SELECT ${sql.join(
          config.columns.map(({ name }) => sql.identifier(name)),
          sql`, `,
        )} FROM ${table}`,
      );
      tables[config.name] = rows.map((row) =>
        Object.fromEntries(config.columns.map(({ name }, i) => [name, row[i]])),
      );
    }
    tables.card.push({
      ...Object.fromEntries(
        getTableConfig(schema.cardTable).columns.map(({ name }) => [name, null]),
      ),
      id: "public-import-card",
      partition_id: partitionId,
      layer_id: initial.snapshot.layers[0].id,
      content: "Public action import",
      pos_x: 0,
      pos_y: 0,
      z_index: 0,
      created_at: 0,
      updated_at: 0,
    });
    const input = prepareSharedImportInput(tables);
    const group = await composeActionsV3({
      db,
      id: "public-import-composition",
      schemaVersion,
      registry,
      bindings: bindings(),
      value: context,
      readers: {},
      operation: async (access) => {
        await access.dispatch(["import"], "system.import", input);
        await access.dispatch(["repair"], "system.repair", {
          args: {},
          body: { target: "inventories" },
        });
      },
    });
    assert.deepEqual(
      group.executions.map(({ kind }) => kind),
      ["system.compose", "system.import", "system.repair"],
    );
    const imported = await db.select().from(schema.cardTable).get();
    assert.equal(imported.content, "Public action import");
    assert.equal(imported.createdAt.getTime(), 12345000);
    assert.equal(imported.updatedAt.getTime(), imported.createdAt.getTime());
    const invalid = structuredClone(input);
    invalid.body.tables.card[0].partition_id = "missing-partition";
    invalid.body.tables.card[0].created_at = 12345;
    invalid.body.tables.card[0].updated_at = 12345;
    const beforeRecording = await db.select().from(schema.cardTable);
    let recordingSession;
    const recordingResult = await withActionRecordingTransaction(db, async (session) => {
      recordingSession = session;
      const repairOptions = (id) => ({
        schemaVersion,
        registry,
        bindings: bindings(),
        createContext,
        invocation: {
          id,
          kind: "system.repair",
          contractVersion: 3,
          input: { args: {}, body: { target: "inventories" } },
        },
      });
      const first = await session.record(repairOptions(`packed-record-first-${driver}`));
      const taskspaceOptions = (id, kind, input) => ({
        ...repairOptions(id),
        invocation: { id, kind, contractVersion: 3, input },
      });
      const createdTaskspace = await session.record(
        taskspaceOptions(`packed-record-taskspace-create-${driver}`, "taskspaces.create", {
          args: { namespaceId: ns.id },
          body: { name: "Caller-owned taskspace", scopeId },
        }),
      );
      const created = createdTaskspace.result;
      assert.equal(created.name, "Caller-owned taskspace");
      assert.equal("path" in created, false);
      await assert.rejects(
        session.record({
          ...repairOptions(`packed-record-failed-${driver}`),
          invocation: {
            id: `packed-record-failed-${driver}`,
            kind: "system.import",
            contractVersion: 3,
            input: invalid,
          },
        }),
      );
      assert.deepEqual(await session.db.select().from(schema.cardTable), beforeRecording);
      assert.equal(
        (
          await session.db
            .select()
            .from(schema.taskspaceTable)
            .where(sql`${schema.taskspaceTable.id}=${created.id}`)
            .get()
        ).name,
        created.name,
      );
      const renamedTaskspace = await session.record(
        taskspaceOptions(`packed-record-taskspace-rename-${driver}`, "taskspaces.rename", {
          args: { namespaceId: ns.id, taskspaceId: created.id },
          body: { name: "Caller-owned rename" },
        }),
      );
      assert.equal(renamedTaskspace.result.name, "Caller-owned rename");
      assert.equal("lastSeenAt" in renamedTaskspace.result, false);
      await session.record(
        taskspaceOptions(`packed-record-taskspace-remove-${driver}`, "taskspaces.remove", {
          args: { namespaceId: ns.id, taskspaceId: created.id },
        }),
      );
      assert.equal(
        await records.taskspace.getTaskspace({ db: session.db, taskspaceId: created.id }),
        undefined,
      );
      await session.record(repairOptions(`packed-record-last-${driver}`));
      return first.invocation.id;
    });
    assert.equal(recordingResult, `packed-record-first-${driver}`);
    assert.deepEqual(await db.select().from(schema.cardTable), beforeRecording);
    await assert.rejects(
      recordingSession.record({
        schemaVersion,
        registry,
        bindings: bindings(),
        createContext,
        invocation: {
          id: "closed-recording",
          kind: "system.repair",
          contractVersion: 3,
          input: { args: {}, body: { target: "inventories" } },
        },
      }),
      /closed/,
    );
    await withActionReplayTransaction(db, async (session) => {
      await assert.rejects(
        session.replay({
          schemaVersion,
          registry,
          invocation: {
            id: "failed-import",
            kind: "system.import",
            contractVersion: 3,
            input: invalid,
          },
          bindings: createActionBindings({ mode: "replay", bindings: {} }),
          createContext,
        }),
      );
      assert.deepEqual(await session.db.select().from(schema.cardTable).get(), imported);
      await session.replay({
        schemaVersion,
        registry,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext,
      });
    });
    await assert.rejects(
      runActionGroup({
        db,
        schemaVersion,
        registry,
        invocation: {
          id: "refused-public-import",
          kind: "system.import",
          contractVersion: 3,
          input,
        },
        bindings: bindings(),
        createContext,
        complete: async () => {
          throw failure;
        },
      }),
      (error) => error === failure,
    );
    assert.deepEqual(await db.select().from(schema.cardTable).get(), imported);
    assert.deepEqual(await records.taskspace.getAllTaskspaceLocalMetadata({ db }), local);
    const batchRegistry = createServiceActionRegistryV4({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    assert.throws(() => registry.assertSyncable("cards.createBatch"));
    const batchGroup = await composeActionsV4({
      db,
      id: "public-batch-composition",
      schemaVersion,
      registry: batchRegistry,
      bindings: bindings(),
      value: context,
      readers: {},
      operation: async (access) => {
        const batch = await access.dispatch(["create"], "cards.createBatch", {
          args: { namespaceId: ns.id },
          body: {
            partitionId,
            layerId: initial.snapshot.layers[0].id,
            contents: [" First batch card ", "Second batch card"],
          },
        });
        assert.equal(batch.ids.length, 2);
        assert.equal(batch.inventory.name, "Squash 1");
      },
    });
    assert.equal(batchGroup.invocation.contractVersion, 4);
    assert.deepEqual(
      batchGroup.executions.map(({ kind }) => kind),
      ["system.compose", "cards.createBatch"],
    );
    const batchCards = await db.select().from(schema.cardTable).orderBy(schema.cardTable.id);
    assert.equal(batchCards.length, 3);
    for (const card of batchCards) {
      assert.equal(card.createdAt.getTime(), 12345000);
      assert.equal(card.updatedAt.getTime(), card.createdAt.getTime());
    }
    await runActionGroup({
      db,
      schemaVersion,
      registry,
      invocation: { id: "restore-import", kind: "system.import", contractVersion: 3, input },
      bindings: bindings(),
      createContext,
    });
    await withActionReplayTransaction(db, (session) =>
      session.replay({
        schemaVersion,
        registry: batchRegistry,
        invocation: batchGroup.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: batchGroup.generated }),
        createContext,
      }),
    );
    assert.deepEqual(
      await db.select().from(schema.cardTable).orderBy(schema.cardTable.id),
      batchCards,
    );
    assert.deepEqual(await records.taskspace.getAllTaskspaceLocalMetadata({ db }), local);
    const prunable = await taskspaces.create(db, context, ns.id, { name: "Prunable", scopeId });
    await records.taskspace.updateTaskspaceLocation({
      db,
      taskspaceId: prunable.id,
      path: "local/retained-prune",
      lastSeenAt: new Date(2000),
    });
    await withTx(db, (tx) =>
      tx
        .update(schema.cardTable)
        .set({ taskspaceId: prunable.id })
        .where(sql`${schema.cardTable.id}='public-import-card'`),
    );
    const retainedLocal = await records.taskspace.getAllTaskspaceLocalMetadata({ db });
    const pruneRegistry = createServiceActionRegistryV5({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    assert.throws(() => batchRegistry.assertSyncable("taskspaces.prune"));
    await assert.rejects(
      runActionGroup({
        db,
        schemaVersion,
        registry: pruneRegistry,
        invocation: {
          id: "refused-prune",
          kind: "taskspaces.prune",
          contractVersion: 5,
          input: { args: { taskspaceId: prunable.id } },
        },
        bindings: bindings(),
        createContext,
        complete: async () => {
          throw failure;
        },
      }),
      (error) => error === failure,
    );
    assert.ok(
      await db
        .select()
        .from(schema.taskspaceTable)
        .where(sql`${schema.taskspaceTable.id}=${prunable.id}`)
        .get(),
    );
    const pruneGroup = await composeActionsV5({
      db,
      id: "public-prune-composition",
      schemaVersion,
      registry: pruneRegistry,
      bindings: bindings(),
      value: context,
      readers: {},
      operation: async (access) => {
        await access.dispatch(["prune"], "taskspaces.prune", {
          args: { taskspaceId: prunable.id },
        });
      },
    });
    assert.equal(pruneGroup.invocation.contractVersion, 5);
    assert.deepEqual(
      pruneGroup.executions.map(({ kind }) => kind),
      ["system.compose", "taskspaces.prune"],
    );
    assert.equal(
      await db
        .select()
        .from(schema.taskspaceTable)
        .where(sql`${schema.taskspaceTable.id}=${prunable.id}`)
        .get(),
      undefined,
    );
    const unlinked = await db
      .select()
      .from(schema.cardTable)
      .where(sql`${schema.cardTable.id}='public-import-card'`)
      .get();
    assert.equal(unlinked.taskspaceId, null);
    assert.equal(unlinked.updatedAt.getTime(), imported.updatedAt.getTime());
    await withTx(db, async (tx) => {
      await tx.insert(schema.taskspaceTable).values(prunable);
      await tx
        .update(schema.cardTable)
        .set({ taskspaceId: prunable.id })
        .where(sql`${schema.cardTable.id}='public-import-card'`);
    });
    await withActionReplayTransaction(db, (session) =>
      session.replay({
        schemaVersion,
        registry: pruneRegistry,
        invocation: pruneGroup.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: pruneGroup.generated }),
        createContext,
      }),
    );
    assert.equal(
      await db
        .select()
        .from(schema.taskspaceTable)
        .where(sql`${schema.taskspaceTable.id}=${prunable.id}`)
        .get(),
      undefined,
    );
    assert.deepEqual(await records.taskspace.getAllTaskspaceLocalMetadata({ db }), retainedLocal);
    const reattachRegistry = createServiceActionRegistryV6({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    assert.throws(() => pruneRegistry.assertSyncable("taskspaces.reattach"));
    const reattachInput = {
      args: { taskspaceId: prunable.id },
      body: { namespaceId: null, name: " Exact discovered name " },
    };
    await assert.rejects(
      runActionGroup({
        db,
        schemaVersion,
        registry: reattachRegistry,
        invocation: {
          id: "refused-reattach",
          kind: "taskspaces.reattach",
          contractVersion: 6,
          input: reattachInput,
        },
        bindings: bindings(),
        createContext,
        complete: async () => {
          throw failure;
        },
      }),
      (error) => error === failure,
    );
    assert.equal(
      await db
        .select()
        .from(schema.taskspaceTable)
        .where(sql`${schema.taskspaceTable.id}=${prunable.id}`)
        .get(),
      undefined,
    );
    const reattachGroup = await composeActionsV6({
      db,
      schemaVersion,
      id: "public-reattach-composition",
      registry: reattachRegistry,
      bindings: bindings(),
      value: context,
      readers: {},
      operation: async (access) => {
        await access.dispatch(["reattach"], "taskspaces.reattach", reattachInput);
      },
    });
    assert.equal(reattachGroup.invocation.contractVersion, 6);
    const restored = await db
      .select()
      .from(schema.taskspaceTable)
      .where(sql`${schema.taskspaceTable.id}=${prunable.id}`)
      .get();
    assert.equal(restored.namespaceId, null);
    assert.equal(restored.scopeId, null);
    assert.equal(restored.name, " Exact discovered name ");
    assert.equal(restored.createdAt.getTime(), restored.updatedAt.getTime());
    assert.deepEqual(await records.taskspace.getAllTaskspaceLocalMetadata({ db }), retainedLocal);
    await taskspaces.prune(db, context, prunable.id);
    await withActionReplayTransaction(db, (session) =>
      session.replay({
        schemaVersion,
        registry: reattachRegistry,
        invocation: reattachGroup.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: reattachGroup.generated }),
        createContext,
      }),
    );
    assert.deepEqual(
      await db
        .select()
        .from(schema.taskspaceTable)
        .where(sql`${schema.taskspaceTable.id}=${prunable.id}`)
        .get(),
      restored,
    );
    assert.deepEqual(await records.taskspace.getAllTaskspaceLocalMetadata({ db }), retainedLocal);

    const moveSource = await namespaces.create(db, context, { name: "Move source" });
    const moveTarget = await namespaces.create(db, context, { name: "Move target" });
    const sourceRows = await snapshot.get(db, context, moveSource.id);
    const sourcePartition = sourceRows.snapshot.partitions[0].id;
    await db.run(sql`UPDATE partition SET name=' Move partition ' WHERE id=${sourcePartition}`);
    await db.run(sql`UPDATE layer SET name=' Move layer ' WHERE namespace_id=${moveSource.id}`);
    const movingCard = await cards.create(db, context, moveSource.id, {
      partitionId: sourcePartition,
      content: "Bound namespace move",
    });
    const moveRegistry = createServiceActionRegistryV8({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    const moveGroup = await composeActionsV8({
      db,
      id: "public-name-bound-move",
      schemaVersion,
      registry: moveRegistry,
      bindings: bindings(),
      value: context,
      readers: {},
      operation: (access) =>
        access.dispatch(["move"], "cards.move", {
          args: { namespaceId: moveSource.id },
          body: { cardIds: [movingCard.id], targetNamespaceId: moveTarget.id },
        }),
    });
    assert.equal(moveGroup.invocation.contractVersion, 8);
    const movePaths = Object.keys(moveGroup.generated).map((key) => JSON.parse(key).at(-1));
    for (const [table, name] of [
      ["partition", " Move partition "],
      ["layer", " Move layer "],
    ])
      assert.ok(
        movePaths.includes(
          actionBindingPath("entity", table, "move", moveTarget.id, JSON.stringify(name)),
        ),
      );
    assert.ok(
      (await snapshot.get(db, context, moveTarget.id)).snapshot.cards.some(
        (row) => row.id === movingCard.id,
      ),
    );
    assert.equal((await snapshot.get(db, context, moveSource.id)).snapshot.cards.length, 0);
    assert.deepEqual(await records.taskspace.getAllTaskspaceLocalMetadata({ db }), retainedLocal);
    await namespaces.remove(db, context, moveTarget.id);
    await namespaces.remove(db, context, moveSource.id);

    const exactRegistry = createServiceActionRegistryV7({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    assert.throws(() => reattachRegistry.assertSyncable("taskspaces.createExact"));
    const exactGroup = await composeActionsV7({
      db,
      schemaVersion,
      id: "public-exact",
      registry: exactRegistry,
      bindings: bindings(),
      value: context,
      readers: {},
      operation: async (access) => {
        await access.dispatch(["exact"], "taskspaces.createExact", {
          args: { namespaceId: ns.id },
          body: { name: " Exact / label ", scopeId: null },
        });
      },
    });
    assert.equal(exactGroup.invocation.contractVersion, 7);
    const exactRows = await db
      .select()
      .from(schema.taskspaceTable)
      .where(sql`${schema.taskspaceTable.name}=' Exact / label '`);
    assert.equal(exactRows.length, 1);
    assert.equal(exactRows[0].scopeId, null);
    assert.equal(exactRows[0].createdAt.getTime(), exactRows[0].updatedAt.getTime());
    await taskspaces.prune(db, context, exactRows[0].id);
    await withActionReplayTransaction(db, (session) =>
      session.replay({
        schemaVersion,
        registry: exactRegistry,
        invocation: exactGroup.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: exactGroup.generated }),
        createContext,
      }),
    );
    assert.deepEqual(
      await db
        .select()
        .from(schema.taskspaceTable)
        .where(sql`${schema.taskspaceTable.id}=${exactRows[0].id}`),
      exactRows,
    );
    assert.deepEqual(await records.taskspace.getAllTaskspaceLocalMetadata({ db }), retainedLocal);
    let publication;
    let captureId = 0;
    const capture = createActionHistoryCaptureHooks(
      {
        id: `packed-capture-${driver}`,
        source: "origin",
        deviceId: "packed-device",
        epochId: "packed-epoch",
        hlc: "1:0",
        schemaVersion,
      },
      async (tx, receipt) => {
        publication = receipt;
        assert.deepEqual(
          (
            await tx.values(
              sql`SELECT root_id,action_id,effect_set_id,phase FROM action_capture_scope`,
            )
          ).map((row) => [row[0], row[1], row[2], row[3]]),
          [[receipt.invocation.id, null, receipt.id, "publication"]],
        );
        assert.equal((await tx.values(sql`SELECT count(*) FROM sqlite_temp_schema`))[0][0], 0);
        assert.ok(Object.isFrozen(receipt.effects));
        const required = effectAssetNames(
          [receipt.invocation, ...receipt.executions],
          receipt.effects,
        );
        assert.deepEqual(selectAssetManifest({ version: 1, entries: [] }, required), {
          version: 1,
          entries: [],
        });
      },
    );
    const captured = await composeActionsV3({
      db,
      id: `packed-capture-root-${driver}`,
      registry,
      schemaVersion,
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => `packed-capture-child-${++captureId}`,
        now: () => 1700000000,
      }),
      value: context,
      readers: {},
      operation: async (actions) => {
        await actions.dispatch(["rename"], "namespaces.rename", {
          args: { namespaceId: ns.id },
          body: { name: `Captured ${driver}` },
        });
      },
      ...capture,
    });
    assert.equal(publication.invocation.id, captured.invocation.id);
    assert.equal((await db.values(sql`SELECT count(*) FROM action_capture_scope`))[0][0], 0);
    assert.equal(publication.executions.length, 2);
    assert.ok(publication.effects.length > 0);
    assert.equal(
      (
        await db.values(
          sql`SELECT count(*) FROM action_effect_set WHERE id=${`packed-capture-${driver}`} AND complete=1`,
        )
      )[0][0],
      1,
    );
    const retained = await readActionHistoryRoot(db, captured.invocation.id);
    assert.equal(retained.actions.length, 2);
    assert.equal(retained.root.seq, "1");
    assert.deepEqual(retained.root.input, captured.invocation.input);
    assert.deepEqual(retained.root.generated, captured.generated);
    assert.equal(retained.effectSets[0].source, "origin");
    assert.ok(retained.effectSets[0].effects.length > 0);
    assert.equal(await readActionHistoryRoot(db, "absent-history-root"), null);
    const originExpected = {
      capture: {
        id: `packed-capture-${driver}`,
        source: "origin",
        deviceId: "packed-device",
        epochId: "packed-epoch",
        hlc: "1:0",
        schemaVersion,
      },
      invocation: captured.invocation,
      generated: captured.generated,
    };
    const originInspection = await inspectActionHistoryOrigin(db, originExpected);
    assert.equal(originInspection.status, "recorded");
    assert.equal(originInspection.origin.id, originExpected.capture.id);
    assert.deepEqual(originInspection.history, retained);
    assert.ok(Object.isFrozen(originInspection));
    await assert.rejects(
      inspectActionHistoryOrigin(db, {
        ...originExpected,
        capture: { ...originExpected.capture, hlc: "different" },
      }),
    );
    await assert.rejects(
      inspectActionHistoryOrigin(db, {
        ...originExpected,
        invocation: { ...originExpected.invocation, id: "absent-history-root" },
      }),
    );
    assert.deepEqual(
      await inspectActionHistoryOrigin(db, {
        ...originExpected,
        capture: { ...originExpected.capture, id: "absent-history-set" },
        invocation: { ...originExpected.invocation, id: "absent-history-root" },
      }),
      { status: "absent" },
    );
    await withActionReplayTransaction(db, (session) =>
      session.replay({
        registry,
        schemaVersion,
        invocation: {
          id: retained.root.id,
          kind: retained.root.kind,
          contractVersion: retained.root.contractVersion,
          input: retained.root.input,
        },
        bindings: createActionBindings({ mode: "replay", bindings: retained.root.generated }),
        createContext,
        ...createActionHistoryCaptureHooks({
          id: `packed-rebase-${driver}`,
          source: "rebase",
          deviceId: retained.root.deviceId,
          epochId: retained.root.epochId,
          hlc: retained.root.hlc,
          schemaVersion,
        }),
      }),
    );
    assert.equal((await readActionHistoryRoot(db, retained.root.id)).effectSets.length, 2);
    const laterInspection = await inspectActionHistoryOrigin(db, originExpected);
    assert.equal(laterInspection.status, "recorded");
    assert.equal(laterInspection.history.effectSets.length, 2);
    assert.deepEqual(laterInspection.origin, originInspection.origin);
    const canonicalCheckpoint = await captureActionHistoryCheckpoint(
      db,
      {
        workspaceId: "packed-workspace",
        deviceId: "packed-device",
        epochId: "packed-epoch",
        checkpointId: `packed-checkpoint-${driver}`,
        schemaId: migrations.at(-1).id,
      },
      async (tx) => {
        const count = (
          await tx.values(
            sql`SELECT (SELECT count(*) FROM action_effect WHERE effect_set_id=${publication.id}),(SELECT count(*) FROM action_execution WHERE effect_set_id=${publication.id})`,
          )
        )[0];
        return {
          baseline: {
            id: "packed-baseline",
            projection: parseSharedRecoveryProjection({
              version: 1,
              rowEncodingVersion: 1,
              schemaId: migrations.at(-1).id,
              tables: [
                "namespace",
                "scope",
                "scope_area",
                "partition",
                "layer",
                "warp",
                "inventory",
                "taskspace",
                "card",
                "glue",
                "glue_rel",
                "scope_rel",
              ].map((name) => ({
                name,
                rows: publication.baseline
                  .filter((entry) => entry.table === name)
                  .map((entry) => entry.row),
              })),
            }),
          },
          effectSets: [
            {
              id: publication.id,
              rootId: retained.root.id,
              effectCount: Number(count[0]),
              executionCount: Number(count[1]),
            },
          ],
        };
      },
    );
    assert.equal(canonicalCheckpoint.actions.payload.actions.length, 2);
    assert.equal(canonicalCheckpoint.executions.payload.effectSets[0].id, publication.id);
    const archivedCheckpoint = await captureActionHistoryArchives(
      db,
      canonicalCheckpoint.local.snapshot.identity,
      async (tx) => ({
        checkpoint: {
          baseline: canonicalCheckpoint.shared.payload.history.baseline,
          effectSets: [
            {
              id: publication.id,
              rootId: retained.root.id,
              effectCount:
                canonicalCheckpoint.shared.checkpoint.selection.effectSets[0].effectCount,
              executionCount:
                canonicalCheckpoint.executions.checkpoint.selection.effectSets[0].executionCount,
            },
          ],
        },
        originals: {
          rootIds: [retained.root.id],
          actionIds: canonicalCheckpoint.actions.payload.selection.actionIds,
        },
        runs: (
          await tx.values(
            sql`SELECT s.id,s.root_id,s.source,(SELECT count(*) FROM action_effect WHERE effect_set_id=s.id),(SELECT count(*) FROM action_execution WHERE effect_set_id=s.id) FROM action_effect_set s WHERE root_id=${retained.root.id} ORDER BY id`,
          )
        ).map((row) => ({
          id: String(row[0]),
          rootId: String(row[1]),
          source: row[2],
          effectCount: Number(row[3]),
          executionCount: Number(row[4]),
          baseline:
            row[2] === "origin"
              ? canonicalCheckpoint.shared.payload.history.baseline
              : { id: "packed-rebase-baseline", projection: canonicalCheckpoint.shared.projection },
        })),
      }),
    );
    assert.deepEqual(archivedCheckpoint.local, canonicalCheckpoint.local);
    assert.deepEqual(archivedCheckpoint.actions, canonicalCheckpoint.actions);
    assert.equal(archivedCheckpoint.runArchive.payload.effectSets.length, 2);
    assert.deepEqual(
      archivedCheckpoint.actionArchive.payload.actions,
      canonicalCheckpoint.actions.payload.actions,
    );
    await requireSharedRecoveryRunArchiveCheckpoint(
      archivedCheckpoint.runArchive.payload,
      archivedCheckpoint.runArchive.checkpoint,
      canonicalCheckpoint.local.snapshot.identity,
      {
        actionArchive: archivedCheckpoint.actionArchive.payload,
        originals: archivedCheckpoint.actions.payload,
        executions: archivedCheckpoint.executions.payload,
        sharedHistory: archivedCheckpoint.shared.payload,
      },
    );
    await requireSharedRecoveryActionCheckpoint(
      canonicalCheckpoint.actions.payload,
      canonicalCheckpoint.actions.checkpoint,
      canonicalCheckpoint.local.snapshot.identity,
      canonicalCheckpoint.executions.payload,
      canonicalCheckpoint.shared.payload,
    );
    const checkpointDescriptors = {
      local: canonicalCheckpoint.local.checkpoint,
      shared: canonicalCheckpoint.shared.checkpoint,
      executions: canonicalCheckpoint.executions.checkpoint,
      actions: canonicalCheckpoint.actions.checkpoint,
    };
    const checkpointAssets = await describeActionHistoryCheckpointAssets(
      {
        localSnapshot: canonicalCheckpoint.local.snapshot,
        sharedHistory: canonicalCheckpoint.shared.payload,
        executions: canonicalCheckpoint.executions.payload,
        actions: canonicalCheckpoint.actions.payload,
        checkpoints: checkpointDescriptors,
      },
      { version: 1, entries: [] },
    );
    assert.deepEqual(checkpointAssets.payload.manifest, { version: 1, entries: [] });
    assert.deepEqual(checkpointAssets.checkpoint.binding.checkpoint, checkpointDescriptors.shared);
    const archiveAssets = await describeActionHistoryArchiveAssets(
      {
        localSnapshot: archivedCheckpoint.local.snapshot,
        sharedHistory: archivedCheckpoint.shared.payload,
        executions: archivedCheckpoint.executions.payload,
        actions: archivedCheckpoint.actions.payload,
        checkpoints: checkpointDescriptors,
        actionArchive: archivedCheckpoint.actionArchive.payload,
        runArchive: archivedCheckpoint.runArchive.payload,
        actionArchiveCheckpoint: archivedCheckpoint.actionArchive.checkpoint,
        runArchiveCheckpoint: archivedCheckpoint.runArchive.checkpoint,
      },
      { version: 1, entries: [] },
    );
    assert.deepEqual(archiveAssets.currentAssets, checkpointAssets);
    assert.deepEqual(archiveAssets.runAssets.payload.manifest, { version: 1, entries: [] });
    assert.equal(archiveAssets.runAssets.payload.history.effectSets.length, 2);
    await requireRunArchiveAssetCheckpoint(
      archiveAssets.runAssets.payload,
      archiveAssets.runAssets.checkpoint,
      archivedCheckpoint.local.snapshot.identity,
      {
        localSnapshot: archivedCheckpoint.local.snapshot,
        sharedHistory: archivedCheckpoint.shared.payload,
        executions: archivedCheckpoint.executions.payload,
        originalActions: archivedCheckpoint.actions.payload,
        actionArchive: archivedCheckpoint.actionArchive.payload,
        runArchive: archivedCheckpoint.runArchive.payload,
        currentAssets: archiveAssets.currentAssets.payload,
      },
    );
    const bundleContents = parseRecoveryBundleSources({
      localSnapshot: archivedCheckpoint.local.snapshot,
      sharedHistory: archivedCheckpoint.shared.payload,
      executions: archivedCheckpoint.executions.payload,
      originalActions: archivedCheckpoint.actions.payload,
      actionArchive: archivedCheckpoint.actionArchive.payload,
      runArchive: archivedCheckpoint.runArchive.payload,
      currentAssets: archiveAssets.currentAssets.payload,
      runAssets: archiveAssets.runAssets.payload,
    });
    const bundle = await describeRecoveryBundleIndex(
      archiveAssets.runAssets.checkpoint,
      bundleContents,
    );
    assert.equal(bundle.index.payloads.length, 8);
    assert.ok(Object.isFrozen(bundleContents));
    assert.deepEqual(bundle.index.manifest, archiveAssets.runAssets.payload.manifest);
    await requireRecoveryBundleCheckpoint(
      bundle.index,
      bundle.checkpoint,
      archivedCheckpoint.local.snapshot.identity,
      bundleContents,
    );
    const destination = await createValidationDatabase(),
      expected = archivedCheckpoint.local.snapshot.identity,
      destinationExpected = { ...expected, deviceId: "packed-receiving-device" },
      mode = "shared-only";
    await installSharedOnlyRecoverySnapshot(
      destination,
      createValidationDatabase,
      bundleContents.sharedHistory,
      bundle.checkpoint,
      expected,
      destinationExpected,
    );
    const cp = bundle.checkpoint,
      digest = new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(
            JSON.stringify([
              mode,
              cp.version,
              cp.byteLength,
              cp.sha256,
              destinationExpected.workspaceId,
              destinationExpected.deviceId,
              destinationExpected.epochId,
              destinationExpected.checkpointId,
              destinationExpected.schemaId,
            ]),
          ),
        ),
      ),
      owner =
        "installed-recovery:v1:" +
        Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    await destination.run(
      sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at,verified_at) VALUES('recovery',${owner},${JSON.stringify(bundle.index.manifest)},'retained',1,1)`,
    );
    const request = {
      index: bundle.index,
      checkpoint: cp,
      expected,
      destinationExpected,
      mode,
      contents: bundleContents,
    };
    assert.equal((await inspectRecoveryActivationProgress(destination, request)).phase, "staged");
    const installed = await installRecoveryActionHistory(
      destination,
      createValidationDatabase,
      request,
    );
    assert.equal(installed.changed, true);
    assert.equal(installed.actionCount, 2);
    assert.equal(installed.executionCount, 4);
    assert.equal(
      (await withReadTx(destination, (tx) => inspectRecoveryActivationProgress(tx, request))).phase,
      "history",
    );
    const inspected = await inspectRecoveryMaterialization(destination, request);
    const materialization = await installRecoveryMaterialization(destination, request);
    assert.equal(materialization.changed, true);
    assert.equal(
      (await inspectRecoveryActivationProgress(destination, request)).phase,
      "materialization",
    );
    assert.deepEqual(
      (await verifyRecoveryActivation(destination, request)).selection,
      inspected.selection,
    );
    assert.deepEqual(
      (await readRecoveryMaterializationInstallation(destination)).selection,
      inspected.selection,
    );
    assert.equal((await installRecoveryMaterialization(destination, request)).changed, false);
    assert.deepEqual(inspected.selection.baseline, bundleContents.sharedHistory.history.baseline);
    assert.deepEqual(
      inspected.selection.effectSets.map((set) => set.id),
      [publication.id],
    );
    assert.deepEqual(
      await readActionHistoryRoot(destination, retained.root.id),
      await readActionHistoryRoot(db, retained.root.id),
    );
    assert.equal(
      (
        await installRecoveryActionHistory(
          destination,
          async () => {
            throw Error("Unexpected retry allocation");
          },
          request,
        )
      ).changed,
      false,
    );
    assert.deepEqual(await rememberActionHistoryCheckpoint(db, checkpointDescriptors), {
      checkpoints: checkpointDescriptors,
      changed: true,
    });
    assert.equal((await rememberActionHistoryCheckpoint(db, checkpointDescriptors)).changed, false);
    await requireStoredSharedRecoveryActionCheckpoint(
      db,
      canonicalCheckpoint.actions.payload,
      canonicalCheckpoint.local.snapshot.identity,
      canonicalCheckpoint.executions.payload,
      canonicalCheckpoint.shared.payload,
    );
    assert.equal((await blockRecoveryWrites(destination, request)).changed, true);
    assert.equal((await inspectRecoveryActivationProgress(destination, request)).phase, "blocked");
    assert.deepEqual((await readRecoveryWriteBlock(destination)).selection, inspected.selection);
    await assert.rejects(destination.run(sql`UPDATE namespace SET name='Blocked'`));
    assert.equal((await blockRecoveryWrites(destination, request)).changed, false);
    assert.equal((await activateRecoveryEpoch(destination, request)).changed, true);
    assert.equal((await inspectRecoveryActivationProgress(destination, request)).phase, "active");
    assert.equal(
      (await readRecoveryEpochActivation(destination)).destinationIdentity.deviceId,
      destinationExpected.deviceId,
    );
    await composeActionsV7({
      db: destination,
      id: `packed-active-root-${driver}`,
      registry: exactRegistry,
      schemaVersion,
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => `packed-active-child-${driver}`,
        now: () => 1700000000,
      }),
      value: context,
      readers: {},
      operation: async (actions) => {
        await actions.dispatch(["rename"], "namespaces.rename", {
          args: { namespaceId: ns.id },
          body: { name: `Activated ${driver}` },
        });
      },
      ...createActionHistoryCaptureHooks({
        id: `packed-active-set-${driver}`,
        source: "origin",
        deviceId: destinationExpected.deviceId,
        epochId: destinationExpected.epochId,
        hlc: "active",
        schemaVersion,
      }),
    });
    assert.equal((await activateRecoveryEpoch(destination, request)).changed, false);
    const current = await readActiveRecoveryMaterialization(destination, destinationExpected);
    const progress = await inspectRecoveryActivationProgress(destination, request);
    assert.equal(progress.phase, "active");
    assert.deepEqual(progress.selection, current);
    assert.deepEqual(
      current.effectSets.map((set) => set.id),
      [publication.id, `packed-active-set-${driver}`],
    );
    const currentCheckpoint = await captureActiveRecoveryCheckpoint(
      destination,
      destinationExpected,
      `packed-current-${driver}`,
    );
    assert.equal(currentCheckpoint.executions.payload.effectSets.length, 2);
    assert.deepEqual(currentCheckpoint.local.snapshot.identity, {
      ...destinationExpected,
      checkpointId: `packed-current-${driver}`,
    });
    await assert.rejects(destination.run(sql`UPDATE namespace SET name='Uncaptured'`));
    const enrolledDb = await createValidationDatabase();
    const enrolledIdentity = {
      workspaceId: `packed-workspace-${driver}`,
      deviceId: `packed-device-${driver}`,
      epochId: `packed-epoch-${driver}`,
    };
    const enrollment = await enrollEmptyActionWorkspace(enrolledDb, enrolledIdentity);
    assert.deepEqual(await readActionWorkspaceEnrollment(enrolledDb), enrollment);
    await assert.rejects(enrolledDb.run(sql`INSERT INTO namespace VALUES('raw','Raw',0)`));
    await composeActionsV7({
      db: enrolledDb,
      id: `packed-enrolled-root-${driver}`,
      registry: exactRegistry,
      schemaVersion,
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => `packed-enrolled-id-${driver}-${++allocated}`,
        now: () => 1700000000,
      }),
      value: context,
      readers: {},
      operation: (actions) =>
        actions.dispatch(["namespace"], "namespaces.create", {
          args: {},
          body: { name: `Enrolled ${driver}` },
        }),
      ...createActionHistoryCaptureHooks({
        ...enrolledIdentity,
        id: `packed-enrolled-set-${driver}`,
        source: "origin",
        hlc: "enrolled",
        schemaVersion,
      }),
    });
    assert.ok(await readActionHistoryRoot(enrolledDb, `packed-enrolled-root-${driver}`));
    assert.equal(
      (await enrolledDb.values(sql`SELECT count(*) FROM action_capture_scope`))[0][0],
      0,
    );
    await assert.rejects(enrolledDb.run(sql`UPDATE namespace SET name='Uncaptured'`));
    assert.deepEqual(await enrollEmptyActionWorkspace(enrolledDb, enrolledIdentity), enrollment);
    assert.deepEqual(await taskspaces.prune(db, context, "already-absent"), { ok: true });
  } finally {
    for (const validation of validationEngines) validation.close();
    engine.close();
  }
}
console.log(
  "Packed public libsql and wasm adapters passed migrations, services, version 3 imports, version 4 batches, version 5 pruning, version 6 reattachment, version 7 exact creation, composition, replay, durable SQL capture, retained-history reading and replay, canonical recovery checkpoint and archive capture, current and broader image manifests, complete bundle indexes, atomic registration, and rollback checks.",
);
