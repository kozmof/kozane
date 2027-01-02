/** Native subprocess coverage for canonical action history and image protection handoff. */
import { eq } from "drizzle-orm";
import type { DB, Tx } from "../db/database.js";
import { withTx, withReadTx } from "../db/database.js";
import { cardTable, localImageUploadTable, namespaceTable, partitionTable } from "../db/schema.js";
import { storeImage, readImage } from "../lib/server/image-assets.js";
import { abandonImageUpload } from "../lib/server/image-upload-recovery.js";
import { completeImageUploadsInTx } from "../db/api/image-upload.js";
import {
  reserveAssetManifest,
  reserveAssetManifestInTx,
  releaseAssetManifestInTx,
  readAssetManifest,
} from "../db/api/asset-manifest.js";
import {
  retainImageManifestInTx,
  verifyRetainedImageManifestInTx,
} from "../lib/server/image-manifest-retention.js";
import { seedCard } from "./card-fixture.js";
import { createServiceContext } from "../services/context.js";
import {
  createDatabaseAdapter,
  type DatabaseHandle,
  type Tx as SourceTx,
} from "../../../core/src/database.js";
import { buildAssetManifest } from "../../../core/src/actions/asset-manifest.js";
import { defineActionRegistry } from "../../../core/src/actions/registry.js";
import { runActionGroup } from "../../../core/src/actions/execution.js";
import { createActionBindings } from "../../../core/src/actions/bindings.js";
import { nativeValidationDatabase } from "./native-validation-database.js";
import { updateInTx, removeInTx } from "../../../core/src/services/internal/cards.js";
import {
  createCapturedWorkspace,
  openCapturedWorkspace,
  type CaptureAssetPublisher,
} from "./captured-workspace.js";

const staging = { kind: "pending-work" as const, id: "crash-action-staging" };
const baseline = { kind: "baseline" as const, id: "crash-baseline" };
const effect = { kind: "effect-set" as const, id: "crash-action" };
const local = (tx: SourceTx) => tx as unknown as Tx;

export async function runImageActionCrash(
  db: DB,
  root: string,
  operation: string,
  boundary: (name: string) => Promise<void>,
) {
  // Node subprocesses load packaged and source core modules as separate
  // core instances. Delegate their boundaries to the same native transaction owner.
  const core = createDatabaseAdapter(new Proxy(db, {}) as unknown as DatabaseHandle, {
    write: (work) =>
      withTx(db, async (tx) => {
        const result = await work(tx as unknown as DatabaseHandle);
        if (operation === "capture-action") await boundary("action-before-commit");
        return result;
      }),
    read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
  });
  const publish: CaptureAssetPublisher = async (tx, publication) => {
    const owner = publication.kind === "baseline" ? baseline : effect;
    await reserveAssetManifestInTx(local(tx), owner, publication.manifest);
    await retainImageManifestInTx(local(tx), root, owner);
    if (publication.kind === "effect-set") {
      await boundary("action-owner-retained");
      await releaseAssetManifestInTx(local(tx), staging, "Captured action published");
      await boundary("action-staging-released");
    }
  };
  if (operation === "capture-setup") {
    const urls: string[] = [];
    for (let index = 0; index < 3; index++)
      urls.push(
        await storeImage(
          root,
          db,
          "image.svg",
          new TextEncoder().encode(`<svg><text>${index}</text></svg>`),
        ),
      );
    const [namespace] = await db.select().from(namespaceTable);
    const [partition] = await db.select().from(partitionTable);
    await seedCard(db, createServiceContext(), namespace.id, {
      partitionId: partition.id,
      content: "kozane-image:" + urls[0],
    });
    const names = urls.map((url) => ".kozane/assets/images/" + url.split("/").pop());
    const catalog = await buildAssetManifest(names, (name) =>
      readImage(root, name.split("/").pop()!),
    );
    await reserveAssetManifest(db, staging, catalog);
    // This image is needed only by the recorded invocation. Its durable staging
    // owner protects it after explicit abandonment of the original upload pin.
    await abandonImageUpload(db, urls[2].split("/").pop()!, "Archived invocation input", true);
    const validation = await nativeValidationDatabase(root);
    try {
      await createCapturedWorkspace(core, catalog, publish, {
        createDatabase: async () => validation.db,
        readAsset: (name) => readImage(root, name.split("/").pop()!),
      });
    } finally {
      validation.close();
    }
    return;
  }
  if (operation === "capture-verify") {
    const capture = await openCapturedWorkspace(core);
    await capture.verify();
    const committed = (await capture.runs()).length > 0;
    await withTx(db, async (tx) => {
      await verifyRetainedImageManifestInTx(tx, root, baseline);
      if (committed) await verifyRetainedImageManifestInTx(tx, root, effect);
    });
    return;
  }
  if (operation !== "capture-action")
    throw new Error(`Unknown captured image operation ${operation}`);
  const catalog = (await readAssetManifest(db, staging)).manifest;
  const capture = await openCapturedWorkspace(core, catalog, publish);
  const [namespace] = await db.select().from(namespaceTable);
  const [card] = await db.select().from(cardTable);
  const replacement = await db
    .select()
    .from(localImageUploadTable)
    .where(eq(localImageUploadTable.state, "installed"))
    .get();
  const invocationOnly = await db
    .select()
    .from(localImageUploadTable)
    .where(eq(localImageUploadTable.state, "abandoned"))
    .get();
  if (!card || !replacement || !invocationOnly)
    throw new Error("Captured action fixture is incomplete");
  type Input = { namespaceId: string; cardId: string; content: string; archivedInput: string };
  const registry = defineActionRegistry<{ replace: Input }, { db: SourceTx }>({
    contractVersion: 1,
    schemaVersions: [39],
    definitions: {
      replace: {
        eligibility: "syncable",
        prepare: (value) => value as Input,
        replay: async (input, { context }) => {
          await updateInTx(context.db, createServiceContext(), input.namespaceId, input.cardId, {
            content: input.content,
          });
          await completeImageUploadsInTx(local(context.db));
          await removeInTx(context.db, createServiceContext(), input.namespaceId, {
            cardIds: [input.cardId],
          });
          await boundary("action-body-complete");
        },
      },
    },
  });
  await runActionGroup({
    db: core,
    registry,
    schemaVersion: 39,
    invocation: {
      id: "crash-action",
      kind: "replace",
      contractVersion: 1,
      input: {
        namespaceId: namespace.id,
        cardId: card.id,
        content: "kozane-image:/api/images/" + replacement.filename,
        archivedInput: "kozane-image:/api/images/" + invocationOnly.filename,
      },
    },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => {
        throw new Error("Unexpected action allocation");
      },
      now: () => 100000,
    }),
    createContext: (_frame, tx) => ({ db: tx }),
    ...capture.hooks("crash-action"),
  });
  await boundary("action-committed");
}
