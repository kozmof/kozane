/** Capture ordinary Node service calls after managed workspace enrollment. */
import { lstat } from "node:fs/promises";
import { sql } from "drizzle-orm";
import type { CompositionPersistence, ActionGroupResult } from "@kozane/core/actions";
import { migrations, validateDatabaseSchema } from "@kozane/core/migrations";
import { readRecoveryEpochActivation } from "@kozane/core/recovery";
import { withReadTx, type DB, type Tx, type ReadTx } from "../../db/database.js";
import {
  bindServiceActionHost,
  type ServiceWorkspaceFile,
  type ServiceFileIdentity,
} from "../../db/service-action-host.js";
import { reserveAssetManifestInTx } from "../../db/api/asset-manifest.js";
import { createDiscoveredActionHistoryImageCapture } from "./discovered-action-history-image-capture.js";
import { retainImageManifestInTx } from "./image-manifest-retention.js";
import { admitWorkspaceEnrollment, admittedWorkspaceEnrollment } from "./enrollment-admission.js";
import {
  createPreparationWait,
  isAutomaticTransition,
  WorkspacePreparationPendingError,
} from "./automatic-transition.js";
import { runWithCapturedActionImages } from "./captured-action-images.js";

// Other callers' clock strings stay opaque. Only this host owns this versioned format.
const clockPrefix = "node-service-v1:";
async function nextClock(tx: Tx, deviceId: string, epochId: string): Promise<string> {
  const rows = await tx.values(sql`SELECT hlc FROM action WHERE parent_id IS NULL
    AND device_id=${deviceId} AND epoch_id=${epochId} AND substr(hlc,1,${clockPrefix.length})=${clockPrefix}
    ORDER BY seq DESC LIMIT 1`);
  const now = Date.now();
  if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid service action clock");
  let physical = BigInt(now),
    counter = 0n;
  if (rows.length) {
    const prior = /^node-service-v1:(0|[1-9][0-9]*):(0|[1-9][0-9]*)$/.exec(String(rows[0][0]));
    if (!prior) throw Error("Invalid persisted service action clock");
    if (BigInt(prior[1]) >= physical) {
      physical = BigInt(prior[1]);
      counter = BigInt(prior[2]) + 1n;
    }
  }
  return `${clockPrefix}${physical}:${counter}`;
}

function sameIdentity(expected: ServiceFileIdentity, actual: ServiceFileIdentity): boolean {
  return (
    expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    expected.birthtimeNs === actual.birthtimeNs
  );
}

/** Bind the opened file and its managed directories, never an ambient workspace root. */
export function bindEnrolledServiceActions(db: DB, workspace: ServiceWorkspaceFile): void {
  const { path, managed, root, rootIdentity, managedIdentity, fileIdentity } = workspace;
  const assertFiles = async () => {
    const currentRoot = await lstat(root, { bigint: true });
    const currentManaged = await lstat(managed, { bigint: true });
    const currentFile = await lstat(path, { bigint: true });
    if (
      !currentRoot.isDirectory() ||
      currentRoot.isSymbolicLink() ||
      !sameIdentity(rootIdentity, currentRoot) ||
      !currentManaged.isDirectory() ||
      currentManaged.isSymbolicLink() ||
      !sameIdentity(managedIdentity, currentManaged) ||
      !currentFile.isFile() ||
      currentFile.isSymbolicLink() ||
      !sameIdentity(fileIdentity, currentFile)
    )
      throw Error("Enrolled service workspace changed after opening");
  };
  const admitWhenPrepared = createPreparationWait();
  bindServiceActionHost(
    db,
    async ({ id, execute, prepare, beforeLocal, completeLocal, publishImages }) => {
      const inspectAdmission = async (tx: ReadTx) => {
        const exists = async (table: string) =>
          (await tx.values(sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name=${table}`))
            .length !== 0;
        if (!(await exists("action_workspace_enrollment")))
          throw Error("Managed service writes require workspace enrollment migrations");
        if (await exists("action_workspace_transition")) {
          const pending = await tx.values(
            sql`SELECT request FROM action_workspace_transition WHERE state<>'completed'`,
          );
          if (pending.length) {
            if (pending.every((row) => isAutomaticTransition(String(row[0]))))
              throw new WorkspacePreparationPendingError();
            throw Error("Workspace writes are blocked by a transition");
          }
        }
        const identity =
          (await admitWorkspaceEnrollment(db, tx)) ??
          (await readRecoveryEpochActivation(tx))?.destinationIdentity;
        if (identity) return identity;
        if (
          (
            await tx.values(
              sql`SELECT 1 FROM recovery_write_block UNION ALL SELECT 1 FROM local_recovery_installation UNION ALL SELECT 1 FROM shared_recovery_installation UNION ALL SELECT 1 FROM shared_only_recovery_installation LIMIT 1`,
            )
          ).length
        )
          throw Error("Recovery writes are blocked");
        throw Error("Managed service writes require workspace enrollment");
      };
      const enrollment = await admitWhenPrepared(
        async () =>
          (await admittedWorkspaceEnrollment(db)) ?? (await withReadTx(db, inspectAdmission)),
      );
      await assertFiles();
      if (prepare) {
        try {
          await validateDatabaseSchema(db);
        } catch (cause) {
          throw Error("Service capture requires the canonical destination schema", { cause });
        }
        await prepare();
        await assertFiles();
      }
      let hooks: Required<CompositionPersistence> | undefined;
      let completing: ActionGroupResult | undefined;
      return runWithCapturedActionImages({
        root,
        effectSetId: id,
        beforeEnter: async (tx) => {
          await assertFiles();
          await beforeLocal?.(tx);
          await assertFiles();
        },
        capture: (publish) => ({
          enter: async (tx, entry) => {
            if (!hooks) {
              if (entry.parentId !== null) throw Error("Service capture requires its root entry");
              const capture = createDiscoveredActionHistoryImageCapture(
                {
                  workspaceId: enrollment.workspaceId,
                  deviceId: enrollment.deviceId,
                  epochId: enrollment.epochId,
                  id,
                  source: "origin",
                  schemaVersion: migrations.at(-1)!.idx,
                  hlc: await nextClock(tx, enrollment.deviceId, enrollment.epochId),
                },
                root,
              );
              hooks = await capture(publish);
            }
            await hooks.enter(tx, entry);
          },
          leave: async (tx, actionId, parentId) => {
            if (!hooks) throw Error("Service capture has not entered");
            await hooks.leave(tx, actionId, parentId);
          },
          complete: async (tx, group) => {
            if (!hooks) throw Error("Service capture has not entered");
            completing = group;
            await hooks.complete(tx, group);
            await assertFiles();
          },
        }),
        // Only an import publishes other manifests together with its own.
        ownManifestOnly: !publishImages,
        commitImages: async (tx, publication) => {
          if (!completing) throw Error("Service image publication requires completion");
          await assertFiles();
          await completeLocal?.(tx, completing);
          await assertFiles();
          const owner = { kind: "effect-set" as const, id: publication.id };
          await reserveAssetManifestInTx(tx, owner, publication.manifest);
          const retained = (await retainImageManifestInTx(tx, root, owner)).record;
          const receipts = (await publishImages?.(tx, publication)) ?? [];
          await assertFiles();
          return [retained, ...receipts];
        },
        execute,
      });
    },
  );
}
