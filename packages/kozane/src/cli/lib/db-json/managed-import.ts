/** Import shared rows through enrolled capture while retaining destination-local authority. */
import { composeActionsV3, runActionGroup } from "@kozane/core/actions";
import { createServiceContext, type DB } from "../../../db/database.js";
import type { InventoryRepair } from "../../../db/api/inventory.js";
import { serviceActionHost, serviceWorkspaceFile } from "../../../db/service-action-host.js";
import { readAssetManifest } from "../../../db/api/asset-manifest.js";
import { completeImageUploadsInTx } from "../../../db/api/image-upload.js";
import { verifyRetainedImageManifestInTx } from "../../../lib/server/image-manifest-retention.js";
import { publishSharedImportImagesInTx } from "../../../lib/server/shared-import-images.js";
import { prepareCliReferenceAction } from "../reference-action.js";
import { prepareDbJsonImportAction } from "./import-action.js";
import { prepareDbJsonActionImport } from "./action-import.js";
import {
  stageDbJsonSharedActionImport,
  type StagedDbJsonSharedActionImport,
} from "./action-import-staging.js";
import { parseDump } from "./parse.js";
import type { TableName } from "./format.js";
import type { ImportDbJsonOptions } from "./import.js";

export interface ManagedDbJsonImportResult {
  readonly counts: Readonly<Record<TableName, number>>;
  readonly localPolicy: "replace" | "preserve-existing";
  readonly ignoredLocalCounts: Readonly<Partial<Record<TableName, number>>>;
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
  const legacy = prepareDbJsonImportAction({ input: dump, importOptions: permission });
  const runtime = prepareCliReferenceAction(createServiceContext());
  return async (db: DB): Promise<ManagedDbJsonImportResult> => {
    const host = serviceActionHost(db),
      workspace = serviceWorkspaceFile(db);
    const withoutCapture = () => legacy(db);
    if (!host || !workspace) {
      const result = await withoutCapture();
      return { counts: result.counts, localPolicy: "replace", ignoredLocalCounts: {} };
    }
    let staged: StagedDbJsonSharedActionImport | undefined;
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
      completeLocal: completeImageUploadsInTx,
      publishImages: async (tx, publication) => {
        await publishSharedImportImagesInTx(tx, staged!, publication);
        return [(await readAssetManifest(tx, staged!.owner)).record];
      },
      withoutCapture: async () => (await withoutCapture()).group,
      execute: (persistence) => {
        if (repair === "inventories")
          return composeActionsV3({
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
            contractVersion: 3,
            input: prepared.input,
          },
          createContext: (actions, db) => ({ actions, db, value: runtime.value }),
        });
      },
    });
    if (!staged) return { counts: prepared.counts, localPolicy: "replace", ignoredLocalCounts: {} };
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
      ignoredLocalCounts: staged.ignoredLocalCounts,
      ...(repair ? { repair: group.result as InventoryRepair } : {}),
    };
  };
}
