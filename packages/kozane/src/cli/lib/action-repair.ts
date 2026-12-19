/** Opt-in standalone inventory repair with trusted capture and atomic image ownership. */
import { resolve } from "node:path";
import {
  createServiceActionRegistryV3,
  runActionGroup,
  type ActionBindings,
  type ActionGroupResult,
  type ActionFrameAccess,
  type ActionRecordingSession,
  type LocalRecoveryHandlersV3,
} from "@kozane/core/actions";
import { createServiceContext, type DB, type Tx, type ServiceContext } from "../../db/database.js";
import { reserveAssetManifestInTx } from "../../db/api/asset-manifest.js";
import { retainImageManifestInTx } from "../../lib/server/image-manifest-retention.js";
import {
  runWithCapturedActionImages,
  type ActionCaptureFactory,
} from "../../lib/server/captured-action-images.js";

type CapturedInventoryRepairOptions = {
  readonly root: string;
  readonly id: string;
  readonly schemaVersion: number;
  readonly effectSetId: string;
  readonly bindings: ActionBindings;
  readonly recoveryHandlers: LocalRecoveryHandlersV3;
  readonly context?: ServiceContext;
  readonly capture: ActionCaptureFactory;
};

export function runCapturedInventoryRepair(
  options: CapturedInventoryRepairOptions & { readonly db: DB },
): Promise<ActionGroupResult> {
  return runRepair(options);
}

/** The caller awaits the recording session's outer commit before reporting success. */
export function runCapturedInventoryRepairInSession(
  options: CapturedInventoryRepairOptions & { readonly session: ActionRecordingSession },
): Promise<ActionGroupResult> {
  return runRepair(options);
}

async function runRepair(
  options: CapturedInventoryRepairOptions &
    (
      | { readonly db: DB; readonly session?: never }
      | { readonly session: ActionRecordingSession; readonly db?: never }
    ),
): Promise<ActionGroupResult> {
  const {
    db,
    session,
    root,
    id,
    schemaVersion,
    effectSetId,
    bindings,
    recoveryHandlers,
    context,
    capture,
  } = options;
  const record = session?.record.bind(session);
  if (typeof root !== "string" || !root || root.includes("\0"))
    throw Error("Repair requires a workspace root");
  const base = resolve(root);
  if (
    typeof id !== "string" ||
    !id.trim() ||
    id.length > 1000 ||
    id.includes("\0") ||
    !id.isWellFormed()
  )
    throw Error("Repair requires a valid action ID");
  const value = createServiceContext(context);
  const registry = createServiceActionRegistryV3(recoveryHandlers);
  if (!registry.supportsSchema(schemaVersion)) throw Error("Unsupported repair action schema");
  if (bindings.mode !== "record") throw Error("New repairs require recording bindings");
  return runWithCapturedActionImages({
    root: base,
    effectSetId,
    capture,
    commitImages: async (tx, publication) => {
      const owner = { kind: "effect-set" as const, id: publication.id };
      await reserveAssetManifestInTx(tx, owner, publication.manifest);
      const retained = await retainImageManifestInTx(tx, base, owner);
      return [retained.record];
    },
    execute: (persistence) => {
      const group = {
        registry,
        schemaVersion,
        bindings,
        invocation: {
          id,
          kind: "system.repair" as const,
          contractVersion: 3,
          input: { args: {}, body: { target: "inventories" } },
        },
        createContext: (actions: ActionFrameAccess, db: Tx) => ({ actions, db, value }),
        ...persistence,
      };
      return record ? record(group) : runActionGroup({ ...group, db: db! });
    },
  });
}
