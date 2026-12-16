/** Capture ordinary Node service calls for explicitly enrolled managed workspaces. */
import { lstat } from "node:fs/promises";
import { sql } from "drizzle-orm";
import {
  readActionWorkspaceEnrollment,
  type CompositionPersistence,
  type ActionGroupResult,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { withReadTx, type DB, type Tx } from "../../db/database.js";
import {
  bindServiceActionHost,
  type ServiceWorkspaceFile,
  type ServiceFileIdentity,
} from "../../db/service-action-host.js";
import { reserveAssetManifestInTx } from "../../db/api/asset-manifest.js";
import { createDiscoveredActionHistoryImageCapture } from "./discovered-action-history-image-capture.js";
import { retainImageManifestInTx } from "./image-manifest-retention.js";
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
  bindServiceActionHost(
    db,
    async ({ id, execute, withoutCapture, prepare, beforeLocal, completeLocal, publishImages }) => {
      const hasEnrollment = await withReadTx(db, (tx) =>
        tx.values(
          sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='action_workspace_enrollment'`,
        ),
      );
      if (!hasEnrollment.length) return withoutCapture();
      const enrollment = await readActionWorkspaceEnrollment(db);
      if (!enrollment) return withoutCapture();
      await assertFiles();
      if (prepare) {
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
