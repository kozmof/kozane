import { migrations } from "@kozane/core/migrations";
import { ensureManagedWorkspaceEnrollment } from "./lib/server/workspace-startup.js";
import { afterEach, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import type { OpenedDb } from "./db/client.js";
import { openServiceFixtureDb as openDb } from "./test-utils/service-database.js";
import { migrateNodeDatabase } from "./db/tx.js";
import { createServiceContext, withTx } from "./db/database.js";
import { enrollEmptyActionWorkspace } from "@kozane/core/actions";
import { create as createNamespace } from "./services/namespaces.js";
import { fileDbUrl } from "./lib/db-url.js";
import { captureHistoryWriterState } from "./test-utils/action-history-writer.js";
import type { DB as SourceDB } from "../../core/src/database.js";
import { exportDbJson } from "./cli/lib/db-json/export.js";
import { prepareManagedDbJsonImport } from "./cli/lib/db-json/managed-import.js";
import {
  prepareActionWorkspaceBaseline,
  activateActionWorkspaceBaseline,
  readActionWorkspaceMaterialization,
  stageActionWorkspaceRestoration,
  beginActionWorkspaceEpochTransition,
  runActionWorkspaceMigrationBatch,
  installLocalRecoverySnapshot,
  installSharedRecoverySnapshot,
  installSharedOnlyRecoverySnapshot,
  installRecoveryActionHistory,
  installRecoveryMaterialization,
  blockRecoveryWrites,
  activateRecoveryEpoch,
} from "@kozane/core/recovery";
import { createTestDB } from "./test-utils/db.js";
import { registeredRecoveryDestinationImageOwner } from "./lib/server/recovery-image-installation.js";
import {
  reserveAssetManifestInTx,
  confirmVerifiedAssetManifestInTx,
} from "./db/api/asset-manifest.js";
import { prepareManagedWorkspaceRecoveryBundle } from "./lib/server/workspace-recovery.js";

const identity = { workspaceId: "workspace", deviceId: "device", epochId: "epoch" };
const context = createServiceContext();
const state = (db: OpenedDb["db"]) => captureHistoryWriterState(db as unknown as SourceDB);
const roots: string[] = [];
const connections = new Set<OpenedDb>();
afterEach(async () => {
  for (const connection of connections) connection.close();
  connections.clear();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
async function fixture(enroll = true) {
  const root = await fs.mkdtemp(join(tmpdir(), "kozane-recovered-host-"));
  roots.push(root);
  await fs.mkdir(join(root, ".kozane"));
  const path = join(root, ".kozane", "kozane.db");
  const opened = await openDb(fileDbUrl(path));
  connections.add(opened);
  await migrateNodeDatabase(opened.db, { migrationsFolder: resolve("drizzle") });
  if (enroll) await enrollEmptyActionWorkspace(opened.db, identity);
  return { root, path, db: opened.db };
}
const rows = async (db: OpenedDb["db"], query: ReturnType<typeof sql>) =>
  (await db.values(query)).map((row) => Array.from(row));

it.each(["complete", "shared-only"] as const)(
  "captures ordinary services and complete subsequent archives after %s recovery activation",
  async (mode) => {
    const source = await fixture();
    await createNamespace(source.db, context, { name: "Original workspace" });
    const plan = await prepareManagedWorkspaceRecoveryBundle({
      db: source.db,
      identity,
      checkpointId: "original",
      catalog: { version: 1, entries: [] },
    });
    const target = await fixture(false),
      contents = plan.contents.contents,
      checkpoint = plan.contents.bundle.checkpoint,
      expected = contents.localSnapshot.identity,
      destinationExpected =
        mode === "complete" ? expected : { ...expected, deviceId: "receiving-device" };
    if (mode === "complete") {
      await installLocalRecoverySnapshot(
        target.db,
        createTestDB,
        contents.localSnapshot,
        checkpoint,
        expected,
      );
      await expect(createNamespace(target.db, context, { name: "Not yet active" })).rejects.toThrow(
        "Recovery writes are blocked",
      );
      await expect(
        target.db.run(sql`INSERT INTO namespace VALUES('raw-staging','Blocked',0)`),
      ).rejects.toThrow();
      await withTx(target.db, async (tx) => {
        await tx.run(sql`UPDATE action_context SET mode='restore' WHERE singleton=1`);
        await expect(
          tx.run(sql`INSERT INTO namespace VALUES('forged-mode','Blocked',0)`),
        ).rejects.toThrow();
        await tx.run(sql`UPDATE action_context SET mode='record' WHERE singleton=1`);
      });
      await installSharedRecoverySnapshot(
        target.db,
        createTestDB,
        contents.sharedHistory,
        checkpoint,
        expected,
      );
    } else
      await installSharedOnlyRecoverySnapshot(
        target.db,
        createTestDB,
        contents.sharedHistory,
        checkpoint,
        expected,
        destinationExpected,
      );
    const owner = registeredRecoveryDestinationImageOwner({
      checkpoint,
      destinationIdentity: destinationExpected,
      mode,
    });
    expect(plan.contents.bundle.index.manifest.entries).toHaveLength(0);
    await withTx(target.db, async (tx) => {
      await reserveAssetManifestInTx(tx, owner, plan.contents.bundle.index.manifest);
      await confirmVerifiedAssetManifestInTx(
        tx,
        owner,
        JSON.stringify(plan.contents.bundle.index.manifest),
      );
    });
    const request = {
      index: plan.contents.bundle.index,
      checkpoint,
      expected,
      destinationExpected,
      mode,
      contents,
    };
    await installRecoveryActionHistory(target.db, createTestDB, request);
    await installRecoveryMaterialization(target.db, request);
    await blockRecoveryWrites(target.db, request);
    await activateRecoveryEpoch(target.db, request);
    const authorityTables = [
      "recovery_write_block",
      "recovery_materialization_installation",
      "recovery_epoch_activation",
    ];
    const triggers = (
      await rows(
        target.db,
        sql`SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('recovery_write_block','recovery_materialization_installation','recovery_epoch_activation')`,
      )
    ).map(([name, definition]) => ({ name: String(name), sql: String(definition) }));
    const original = String(
      (await rows(target.db, sql`SELECT descriptor FROM recovery_epoch_activation`))[0][0],
    );
    const setEpoch = async (descriptor: string, version: number) =>
      withTx(target.db, async (tx) => {
        for (const trigger of triggers)
          await tx.run(sql.raw('DROP TRIGGER "' + trigger.name + '"'));
        for (const table of authorityTables)
          await tx.run(sql`UPDATE ${sql.identifier(table)} SET descriptor=${descriptor}`);
        await tx.run(sql`UPDATE recovery_epoch_activation SET schema_ver=${version}`);
        for (const trigger of triggers) await tx.run(sql.raw(trigger.sql!));
      });
    for (const version of [44, 47, 48]) {
      const previous = JSON.parse(original);
      previous.destinationIdentity.schemaId = migrations.find(({ idx }) => idx === version)!.id;
      await setEpoch(JSON.stringify(previous), version);
      const before = await state(target.db);
      const authority = await Promise.all(
        authorityTables.map((table) =>
          rows(target.db, sql`SELECT * FROM ${sql.identifier(table)}`),
        ),
      );
      await expect(ensureManagedWorkspaceEnrollment(target.db, true)).rejects.toThrow(
        "Unsupported workspace source epoch schema",
      );
      await expect(
        beginActionWorkspaceEpochTransition(target.db, {
          id: "unsupported-" + version,
          source: {
            workspaceId: destinationExpected.workspaceId,
            deviceId: destinationExpected.deviceId,
            epochId: destinationExpected.epochId,
          },
          epochId: "refused-epoch",
          batches: [],
        }),
      ).rejects.toThrow("Recovered epoch source identity or schema mismatch");
      expect(await state(target.db)).toEqual(before);
      expect(
        await Promise.all(
          authorityTables.map((table) =>
            rows(target.db, sql`SELECT * FROM ${sql.identifier(table)}`),
          ),
        ),
      ).toEqual(authority);
      expect(await rows(target.db, sql`SELECT * FROM action_workspace_transition`)).toEqual([]);
      await setEpoch(original, migrations.at(-1)!.idx);
    }
    await createNamespace(target.db, context, { name: "Captured after recovery" });
    expect(await rows(target.db, sql`SELECT device_id FROM action ORDER BY seq`)).toEqual([
      [identity.deviceId],
      [destinationExpected.deviceId],
    ]);
    const next = await prepareManagedWorkspaceRecoveryBundle({
      db: target.db,
      identity: {
        workspaceId: destinationExpected.workspaceId,
        deviceId: destinationExpected.deviceId,
        epochId: destinationExpected.epochId,
      },
      checkpointId: "subsequent",
      catalog: { version: 1, entries: [] },
    });
    expect(next.contents.captured.runArchive.payload.effectSets).toHaveLength(2);
    expect(
      next.contents.captured.shared.projection.tables.find((table) => table.name === "namespace")!
        .rows,
    ).toHaveLength(2);
    const adopted = await beginActionWorkspaceEpochTransition(target.db, {
      id: "adopt-recovered",
      source: {
        workspaceId: destinationExpected.workspaceId,
        deviceId: destinationExpected.deviceId,
        epochId: destinationExpected.epochId,
      },
      epochId: "adopted-epoch",
      batches: ["maintenance"],
    });
    const unsupported = JSON.parse(original);
    unsupported.destinationIdentity.schemaId = migrations.find(({ idx }) => idx === 48)!.id;
    await setEpoch(JSON.stringify(unsupported), 48);
    const pendingState = await state(target.db);
    const pending = await rows(target.db, sql`SELECT * FROM action_workspace_transition`);
    let invoked = false;
    await expect(
      runActionWorkspaceMigrationBatch(target.db, adopted.request, 0, async () => {
        invoked = true;
      }),
    ).rejects.toThrow("Unsupported workspace source epoch schema");
    await expect(
      prepareActionWorkspaceBaseline(target.db, adopted.request, async () => {
        invoked = true;
        throw Error("Unexpected validation");
      }),
    ).rejects.toThrow("Unsupported workspace source epoch schema");
    expect(invoked).toBe(false);
    expect(await state(target.db)).toEqual(pendingState);
    expect(await rows(target.db, sql`SELECT * FROM action_workspace_transition`)).toEqual(pending);
    await setEpoch(original, migrations.at(-1)!.idx);
    await runActionWorkspaceMigrationBatch(target.db, adopted.request, 0, async (tx) => {
      await tx.run(sql`UPDATE namespace SET name=name||' migrated'`);
    });
    await prepareActionWorkspaceBaseline(target.db, adopted.request, createTestDB);
    await activateActionWorkspaceBaseline(target.db, adopted.request);
    await createNamespace(target.db, context, { name: "Captured in adopted epoch" });
    const adoptedBackup = await prepareManagedWorkspaceRecoveryBundle({
      db: target.db,
      identity: {
        workspaceId: destinationExpected.workspaceId,
        deviceId: destinationExpected.deviceId,
        epochId: "adopted-epoch",
      },
      checkpointId: "after-adoption",
      catalog: { version: 1, entries: [] },
    });
    expect(adoptedBackup.contents.captured.actions.payload.actions).toHaveLength(1);
    expect(
      adoptedBackup.contents.captured.shared.projection.tables.find(
        (table) => table.name === "namespace",
      )!.rows,
    ).toHaveLength(3);
    const selected = await readActionWorkspaceMaterialization(target.db, {
      workspaceId: destinationExpected.workspaceId,
      deviceId: destinationExpected.deviceId,
      epochId: "adopted-epoch",
    });
    const beforeImport = await state(target.db);
    await prepareManagedDbJsonImport(await exportDbJson(fileDbUrl(source.path)))(target.db);
    const afterImport = await state(target.db);
    for (const table of [
      "local_recovery_installation",
      "shared_recovery_installation",
      "shared_only_recovery_installation",
      "recovery_materialization_installation",
      "recovery_write_block",
      "recovery_epoch_activation",
      "recovery_materialization",
    ])
      expect(afterImport[table], table).toEqual(beforeImport[table]);
    const restoration = await stageActionWorkspaceRestoration(target.db, {
      id: "restore-adopted",
      identity: {
        workspaceId: destinationExpected.workspaceId,
        deviceId: destinationExpected.deviceId,
        epochId: "adopted-epoch",
      },
      selection: selected,
    });
    await prepareActionWorkspaceBaseline(target.db, restoration.request, createTestDB);
    await activateActionWorkspaceBaseline(target.db, restoration.request);
    expect(await rows(target.db, sql`SELECT 1 FROM namespace`)).toHaveLength(3);
    expect(
      await readActionWorkspaceMaterialization(target.db, restoration.request.identity),
    ).toEqual(selected);
  },
  90000,
);
