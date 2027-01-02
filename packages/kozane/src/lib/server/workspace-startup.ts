/** Establish normal authority before a managed workspace is served or mutated. */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { isMissingAsset, parseAssetManifest, type AssetManifest } from "@kozane/core";
import { actionSchemaVersions } from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import {
  stageActionWorkspaceInitializationWithAssets,
  beginActionWorkspaceEpochTransitionWithAssets,
  type ActionWorkspaceInitialization,
  type ActionWorkspaceTransition,
} from "@kozane/core/recovery";
import { openDb, type DB, type OpenedDb } from "../../db/client.js";
import { withReadTx, type Tx } from "../../db/database.js";
import { serviceWorkspaceFile } from "../../db/service-action-host.js";
import { assertImageAssetIdentityInTx } from "../../db/api/asset-manifest.js";
import { lockImageAssetWork } from "../../db/api/image-upload.js";
import { observeRetainedImage, missingImageWarning } from "./image-observation.js";
import {
  automaticEpochId,
  automaticInitializationId,
  isAutomaticTransition,
} from "./automatic-transition.js";
import { admitWorkspaceEnrollment, admittedWorkspaceEnrollment } from "./enrollment-admission.js";
import {
  initializeManagedActionWorkspace,
  completeManagedWorkspaceTransition,
  assertManagedWorkspaceFile,
} from "./workspace-recovery.js";

const starting = new WeakMap<DB, Promise<void>>();

/** A failed attempt leaves its committed transition blocked. Resume only on an explicit command. */
export async function ensureManagedWorkspaceEnrollment(db: DB, resume = false): Promise<void> {
  const pending = starting.get(db);
  if (pending) return pending;
  const work = initialize(db, resume);
  starting.set(db, work);
  try {
    await work;
  } finally {
    starting.delete(db);
  }
}

async function initialize(db: DB, resume: boolean) {
  const file = serviceWorkspaceFile(db);
  if (!file) return;
  await assertManagedWorkspaceFile(db, file);
  // Every request and change poll arrives here, so a verified workspace needs only one read.
  if (await admittedWorkspaceEnrollment(db)) return;
  const state = await withReadTx(db, async (tx) => {
    const hasSchema = await tx.values(
      sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='action_workspace_transition'`,
    );
    if (!hasSchema.length)
      throw Error("Workspace enrollment requires current migrations. Run 'kozane db migrate'.");
    const enrollment = await tx.values(sql`SELECT descriptor FROM action_workspace_enrollment`);
    const source = enrollment.length ? JSON.parse(String(enrollment[0][0])) : null;
    if (source?.schemaId === migrations.at(-1)!.id) {
      await admitWorkspaceEnrollment(db, tx);
      return null;
    }
    return {
      source,
      activation: await tx.values(sql`SELECT descriptor FROM recovery_epoch_activation`),
      recovery: await tx.values(
        sql`SELECT 1 FROM recovery_write_block UNION ALL SELECT 1 FROM local_recovery_installation UNION ALL SELECT 1 FROM shared_recovery_installation UNION ALL SELECT 1 FROM shared_only_recovery_installation LIMIT 1`,
      ),
      transitions: await tx.values(
        sql`SELECT request,source FROM action_workspace_transition WHERE state<>'completed'`,
      ),
    };
  });
  if (!state) return;
  let source = state.source;
  // Staged recovery has its own resume flow. Older activated recovery can adopt a normal epoch.
  if (state.recovery.length && !source) {
    if (state.activation.length !== 1) return;
    source = JSON.parse(String(state.activation[0][0])).destinationIdentity;
    if (source?.schemaId === migrations.at(-1)!.id) return;
  }
  if (source) {
    const known = migrations.find((migration) => migration.id === source.schemaId);
    if (!known || !actionSchemaVersions.includes(known.idx))
      throw Error("Unsupported workspace source epoch schema. Recreate this development database.");
  }
  if (source && !resume)
    throw Error("Workspace epoch requires migration. Run 'kozane db migrate'.");
  let initialization: ActionWorkspaceInitialization | undefined;
  let request: ActionWorkspaceTransition | undefined;
  let catalog: AssetManifest;
  if (state.transitions.length) {
    if (state.transitions.length !== 1)
      throw Error("Workspace has conflicting pending transitions");
    const text = String(state.transitions[0][0]);
    // Reads stay available. A blocked write waits for this transition or explains how to resume it.
    if (!resume || !isAutomaticTransition(text)) return;
    const stored = JSON.parse(text);
    if (stored.kind === "initialize") initialization = { id: stored.id, identity: stored.identity };
    else request = stored;
    catalog = parseAssetManifest(JSON.parse(String(state.transitions[0][1])).provisional.assets);
  } else {
    let discovered: AssetManifest | undefined;
    const discover = async (tx: Tx, names: readonly string[]) => {
      await assertManagedWorkspaceFile(db, file);
      await lockImageAssetWork(tx);
      const entries = [];
      for (const name of names) entries.push(await observeRetainedImage(file.root, name));
      discovered = await assertImageAssetIdentityInTx(tx, { version: 1, entries });
      await assertManagedWorkspaceFile(db, file);
      return discovered;
    };
    if (source) {
      request = (
        await beginActionWorkspaceEpochTransitionWithAssets(
          db,
          {
            id: automaticEpochId + randomUUID(),
            source: {
              workspaceId: source.workspaceId,
              deviceId: source.deviceId,
              epochId: source.epochId,
            },
            epochId: randomUUID(),
            batches: [],
          },
          discover,
        )
      ).request;
    } else {
      initialization = {
        id: automaticInitializationId + randomUUID(),
        identity: { workspaceId: randomUUID(), deviceId: randomUUID(), epochId: randomUUID() },
      };
      await stageActionWorkspaceInitializationWithAssets(db, initialization, discover);
    }
    if (!discovered) throw Error("Workspace initialization did not reserve an image catalog");
    catalog = discovered;
    const warning = missingImageWarning(catalog.entries.filter(isMissingAsset));
    if (warning) console.warn(warning);
  }
  const validation: OpenedDb[] = [];
  try {
    const createValidationDatabase = async () => {
      const opened = await openDb(":memory:");
      validation.push(opened);
      return opened.db;
    };
    if (initialization)
      await initializeManagedActionWorkspace({
        db,
        initialization,
        catalog,
        createValidationDatabase,
      });
    else if (request)
      await completeManagedWorkspaceTransition({ db, request, catalog, createValidationDatabase });
    else throw Error("Workspace startup did not own its transition");
  } catch (cause) {
    throw Error(
      "Workspace initialization is pending. Review the failure, then run 'kozane db migrate' to resume.",
      { cause },
    );
  } finally {
    for (const opened of validation) opened.close();
  }
}
