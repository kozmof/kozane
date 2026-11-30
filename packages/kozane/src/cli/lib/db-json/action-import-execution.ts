/** Opt-in shared JSON import execution with a trusted capture adapter and atomic image handoff. */
import { lstat } from "node:fs/promises";
import { parseAssetManifest } from "@kozane/core";
import {
  createServiceActionRegistryV3,
  composeActionsV3,
  runActionGroup,
  type ActionBindings,
  type ActionGroupResult,
  type CompositionPersistence,
  type LocalRecoveryHandlersV3,
} from "@kozane/core/actions";
import {
  createServiceContext,
  type DB,
  type Tx,
  type ServiceContext,
} from "../../../db/database.js";
import {
  readAssetManifestReceipt,
  type AssetManifestRecord,
} from "../../../db/api/asset-manifest-state.js";
import { readAssetManifest } from "../../../db/api/asset-manifest.js";
import {
  readImageProtectionStateInTx,
  assertImageProtectionStateInTx,
  type ImageProtectionState,
} from "../../../db/api/image-protection-state.js";
import { verifyRetainedImageManifestInTx } from "../../../lib/server/image-manifest-retention.js";
import {
  ownSharedImportImageStage,
  publishSharedImportImagesInTx,
} from "../../../lib/server/shared-import-images.js";
import type { StagedDbJsonSharedActionImport } from "./action-import-staging.js";

export type SharedImportImagePublisher = (
  tx: Tx,
  publication: {
    readonly kind: "effect-set";
    readonly id: string;
    readonly manifest: unknown;
  },
) => Promise<void>;
export type SharedImportCaptureFactory = (
  publish: SharedImportImagePublisher,
) => Required<CompositionPersistence> | Promise<Required<CompositionPersistence>>;

/** The factory opens existing capture state. Its completion hook must await exactly one publication. */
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
    throw new Error("Unsupported shared import repair target");
  if (staged.localPolicy !== "preserve-existing")
    throw new Error("Shared JSON imports preserve existing local metadata");
  const owned = ownSharedImportImageStage(staged);
  const value = createServiceContext(context);
  const registry = createServiceActionRegistryV3(recoveryHandlers);
  if (!registry.supportsSchema(schemaVersion))
    throw new Error("Unsupported shared import action schema");
  if (bindings.mode !== "record") throw new Error("New JSON imports require recording bindings");
  if (typeof capture !== "function")
    throw new Error("Shared import execution requires a capture factory");
  if (
    typeof effectSetId !== "string" ||
    !effectSetId.trim() ||
    effectSetId.length > 1000 ||
    effectSetId.includes("\0") ||
    !effectSetId.isWellFormed()
  )
    throw new Error("Shared import execution requires a valid effect-set ID");
  const originalRoot = await lstat(owned.root, { bigint: true });
  if (!originalRoot.isDirectory() || originalRoot.isSymbolicLink())
    throw new Error("Import workspace root is not a directory");
  const assertRoot = async () => {
    const current = await lstat(owned.root, { bigint: true });
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== originalRoot.dev ||
      current.ino !== originalRoot.ino
    )
      throw new Error("Import workspace root changed during execution");
  };

  let phase: "preparing" | "running" | "completing" | "closed" = "preparing";
  let completionTx: Tx | null = null;
  let before: ImageProtectionState | null = null;
  let after: ImageProtectionState | null = null;
  let receipts: readonly AssetManifestRecord[] | null = null;
  let pending: Promise<void> | null = null;
  let admitted = false,
    published = false,
    failed = false;
  let failure: unknown;
  const fail = (cause: unknown) => {
    if (!failed) {
      failed = true;
      failure = cause;
    }
    return failure;
  };
  const check = () => {
    if (failed) throw failure;
  };
  const publish: SharedImportImagePublisher = (tx, publication) => {
    try {
      check();
      if (phase !== "completing" || tx !== completionTx || admitted)
        throw new Error(
          "Import image publication requires its owning completion transaction and one call",
        );
      admitted = true;
      const { kind, id, manifest } = publication;
      if (kind !== "effect-set" || id !== effectSetId)
        throw new Error("Import capture must publish its declared effect set");
      const copied = Object.freeze({ id, manifest: parseAssetManifest(manifest) });
      check();
      pending = Promise.resolve().then(async () => {
        check();
        await assertRoot();
        await assertImageProtectionStateInTx(tx, null, before!);
        await publishSharedImportImagesInTx(tx, owned, copied);
        await assertRoot();
        const effect = await readAssetManifest(tx, { kind: "effect-set", id: copied.id });
        const stage = await readAssetManifest(tx, owned.owner);
        receipts = [effect.record, stage.record];
        after = await readImageProtectionStateInTx(tx, null);
        published = true;
      });
      void pending.catch(fail);
      return pending;
    } catch (cause) {
      const rejected = Promise.reject<void>(fail(cause));
      void rejected.catch(() => {});
      return rejected;
    }
  };

  try {
    const { enter, leave, complete } = await capture(publish);
    await assertRoot();
    check();
    if ([enter, leave, complete].some((hook) => typeof hook !== "function"))
      throw new Error("Shared import capture requires enter, leave and complete hooks");
    const persistence: Required<CompositionPersistence> = {
      enter: async (tx, entry) => {
        check();
        if (entry.parentId === null) {
          phase = "running";
          await assertRoot();
          const verified = await verifyRetainedImageManifestInTx(tx, owned.root, owned.owner);
          if (JSON.stringify(verified.manifest) !== JSON.stringify(owned.manifest))
            throw new Error("Import staging manifest changed before execution");
          before = await readImageProtectionStateInTx(tx, null);
        }
        await enter(tx, entry);
        check();
      },
      leave: async (tx, id, parentId) => {
        await leave(tx, id, parentId);
        check();
      },
      complete: async (tx, group) => {
        phase = "completing";
        completionTx = tx;
        try {
          await complete(tx, group);
          if (!published) throw new Error("Import capture completion must await image publication");
        } catch (cause) {
          fail(cause);
        } finally {
          // Settle admitted SQL before the root can commit or roll back, even if capture throws.
          await pending?.catch(fail);
          phase = "running";
          completionTx = null;
        }
        check();
        await assertRoot();
        await assertImageProtectionStateInTx(tx, null, after!);
        for (const receipt of receipts!) await readAssetManifestReceipt(tx, receipt);
      },
    };
    if (repair === "inventories") {
      return await composeActionsV3({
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
    }
    return await runActionGroup({
      db,
      registry,
      schemaVersion,
      bindings,
      invocation: { id: owned.id, kind: owned.kind, contractVersion: 3, input: owned.input },
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence,
    });
  } finally {
    phase = "closed";
  }
}
