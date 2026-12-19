/** Opt-in shared JSON import execution with trusted capture and atomic image handoff. */
import {
  createServiceActionRegistryV3,
  composeActionsV3,
  runActionGroup,
  type ActionBindings,
  type ActionGroupResult,
  type LocalRecoveryHandlersV3,
} from "@kozane/core/actions";
import { createServiceContext, type DB, type ServiceContext } from "../../../db/database.js";
import { readAssetManifest } from "../../../db/api/asset-manifest.js";
import { verifyRetainedImageManifestInTx } from "../../../lib/server/image-manifest-retention.js";
import {
  ownSharedImportImageStage,
  publishSharedImportImagesInTx,
} from "../../../lib/server/shared-import-images.js";
import {
  runWithCapturedActionImages,
  type ActionImagePublisher,
  type ActionCaptureFactory,
} from "../../../lib/server/captured-action-images.js";
import type { StagedDbJsonSharedActionImport } from "./action-import-staging.js";

export type SharedImportImagePublisher = ActionImagePublisher;
export type SharedImportCaptureFactory = ActionCaptureFactory;

/** The factory opens existing capture state. Completion must await exactly one publication. */
export async function runStagedDbJsonSharedActionImport(options: {
  readonly db: DB;
  readonly staged: StagedDbJsonSharedActionImport;
  readonly schemaVersion: number;
  readonly effectSetId: string;
  readonly bindings: ActionBindings;
  readonly recoveryHandlers: LocalRecoveryHandlersV3;
  readonly context?: ServiceContext;
  readonly repair?: "inventories";
  readonly capture: SharedImportCaptureFactory;
}): Promise<ActionGroupResult> {
  const {
    db,
    staged,
    schemaVersion,
    effectSetId,
    bindings,
    recoveryHandlers,
    context,
    repair,
    capture,
  } = options;
  if (repair !== undefined && repair !== "inventories")
    throw Error("Unsupported shared import repair target");
  if (staged.localPolicy !== "preserve-existing")
    throw Error("Shared JSON imports preserve existing local metadata");
  const owned = ownSharedImportImageStage(staged);
  const value = createServiceContext(context);
  const registry = createServiceActionRegistryV3(recoveryHandlers);
  if (!registry.supportsSchema(schemaVersion))
    throw Error("Unsupported shared import action schema");
  if (bindings.mode !== "record") throw Error("New JSON imports require recording bindings");
  return runWithCapturedActionImages({
    root: owned.root,
    effectSetId,
    capture,
    beforeEnter: async (tx) => {
      const verified = await verifyRetainedImageManifestInTx(tx, owned.root, owned.owner);
      if (JSON.stringify(verified.manifest) !== JSON.stringify(owned.manifest))
        throw Error("Import staging manifest changed before execution");
    },
    commitImages: async (tx, publication) => {
      await publishSharedImportImagesInTx(tx, owned, publication);
      const effect = await readAssetManifest(tx, { kind: "effect-set", id: publication.id });
      const stage = await readAssetManifest(tx, owned.owner);
      return [effect.record, stage.record];
    },
    execute: (persistence) => {
      if (repair === "inventories")
        return composeActionsV3({
          db,
          id: owned.id,
          registry,
          schemaVersion,
          bindings,
          value,
          readers: {},
          ...persistence,
          operation: async (actions) => {
            await actions.dispatch(["import"], "system.import", owned.input);
            return actions.dispatch(["repair"], "system.repair", {
              args: {},
              body: { target: repair },
            });
          },
        });
      return runActionGroup({
        db,
        registry,
        schemaVersion,
        bindings,
        invocation: { id: owned.id, kind: owned.kind, contractVersion: 3, input: owned.input },
        createContext: (actions, db) => ({ actions, db, value }),
        ...persistence,
      });
    },
  });
}
