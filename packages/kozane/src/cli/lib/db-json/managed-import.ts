/**
 * Import shared rows through enrolled capture while retaining destination-local authority. Only
 * taskspaces without an attachment on this device take one from the dump.
 */
import { isMissingAsset } from "@kozane/core";
import { composeActions, runActionGroup } from "@kozane/core/actions";
import { createServiceContext, type DB } from "../../../db/database.js";
import { type InventoryRepair } from "../../../db/api/inventory.js";
import { serviceActionHost, serviceWorkspaceFile } from "../../../db/service-action-host.js";
import { readAssetManifest } from "../../../db/api/asset-manifest.js";
import { completeImageUploadsInTx } from "../../../db/api/image-upload.js";
import { verifyRetainedImageManifestInTx } from "../../../lib/server/image-manifest-retention.js";
import { publishSharedImportImagesInTx } from "../../../lib/server/shared-import-images.js";
import { prepareCliReferenceAction } from "../reference-action.js";
import { prepareDbJsonActionImport } from "./action-import.js";
import {
  stageDbJsonSharedActionImport,
  type StagedDbJsonSharedActionImport,
} from "./action-import-staging.js";
import { attachImportedTaskspacesInTx, importedAttachments } from "./attach-imported.js";
import { missingImageWarning } from "../../../lib/server/image-observation.js";
import { parseDump } from "./parse.js";
import { type TableName } from "./format.js";
import { type ImportDbJsonOptions } from "./import.js";

export interface ManagedDbJsonImportResult {
  readonly counts: Readonly<Record<TableName, number>>;
  readonly localPolicy: "preserve-existing";
  /** Incoming device-local rows that were left out, without the attachments restored below. */
  readonly ignoredLocalCounts: Readonly<Partial<Record<TableName, number>>>;
  /** Taskspaces that took their directory from the dump. */
  readonly attachedTaskspaces: number;
  /** Names the referenced images that have no file in this workspace. */
  readonly missingImages: string | null;
  readonly repair?: InventoryRepair;
}

/** Own the dump and options before opening or waiting on the destination. */
export function prepareManagedDbJsonImport(input: unknown, options: ImportDbJsonOptions = {}) {
  const permission = { allowAbsolutePaths: options.allowAbsolutePaths === true };
  const repair = options.repair;
  if (repair !== undefined && repair !== "inventories")
    throw Error("Unsupported import repair target");
  const dump = parseDump(input);
  const prepared = prepareDbJsonActionImport(dump, permission);
  const attachments = importedAttachments(dump.tables.taskspace, dump.tables.taskspace_local);
  const runtime = prepareCliReferenceAction(createServiceContext());
  return async (db: DB): Promise<ManagedDbJsonImportResult> => {
    const host = serviceActionHost(db),
      workspace = serviceWorkspaceFile(db);
    if (!host || !workspace)
      throw Error("Managed imports require an enrolled workspace action host");
    let staged: StagedDbJsonSharedActionImport | undefined;
    let attachedTaskspaces = 0;
    const group = await host({
      id: runtime.id,
      prepare: async () => {
        staged = await stageDbJsonSharedActionImport({
          db,
          root: workspace.root,
          id: runtime.id,
          input: dump,
          importOptions: permission,
        });
      },
      beforeLocal: async (tx) => {
        const current = await verifyRetainedImageManifestInTx(tx, workspace.root, staged!.owner);
        if (JSON.stringify(current.manifest) !== JSON.stringify(staged!.manifest))
          throw Error("Import staging manifest changed before execution");
      },
      completeLocal: async (tx) => {
        await completeImageUploadsInTx(tx);
        attachedTaskspaces = await attachImportedTaskspacesInTx(tx, attachments);
      },
      publishImages: async (tx, publication) => {
        await publishSharedImportImagesInTx(tx, staged!, publication);
        return [(await readAssetManifest(tx, staged!.owner)).record];
      },
      execute: (persistence) => {
        if (repair === "inventories")
          return composeActions({
            db,
            ...runtime,
            ...persistence,
            readers: {},
            operation: async (actions) => {
              await actions.dispatch(["import"], "system.import", prepared.input);
              return actions.dispatch(["repair"], "system.repair", {
                args: {},
                body: { target: repair },
              });
            },
          });
        return runActionGroup({
          db,
          ...runtime,
          ...persistence,
          invocation: {
            id: runtime.id,
            kind: "system.import",
            contractVersion: 1,
            input: prepared.input,
          },
          createContext: (actions, db) => ({ actions, db, value: runtime.value }),
        });
      },
    });
    if (!staged) throw Error("Managed import requires completed staging");
    return {
      counts: Object.freeze(
        Object.fromEntries(
          Object.keys(prepared.counts).map((name) => [
            name,
            staged!.sharedCounts[name as TableName] ?? 0,
          ]),
        ) as Record<TableName, number>,
      ),
      localPolicy: "preserve-existing",
      ignoredLocalCounts: Object.freeze({
        ...staged.ignoredLocalCounts,
        taskspace_local: (staged.ignoredLocalCounts.taskspace_local ?? 0) - attachedTaskspaces,
      }),
      attachedTaskspaces,
      missingImages: missingImageWarning(staged.manifest.entries.filter(isMissingAsset)),
      ...(repair ? { repair: group.result as InventoryRepair } : {}),
    };
  };
}
