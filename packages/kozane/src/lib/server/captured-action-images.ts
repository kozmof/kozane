/** Trusted host boundary for one captured action group and its complete image manifest. */
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { parseAssetManifest, type AssetManifest } from "@kozane/core";
import type { ActionGroupResult, CompositionPersistence } from "@kozane/core/actions";
import type { Tx } from "../../db/database.js";
import { lockImageAssetWork } from "../../db/api/image-upload.js";
import {
  readAssetManifestReceipt,
  type AssetManifestRecord,
} from "../../db/api/asset-manifest-state.js";
import {
  ImageProtectionChangedError,
  readImageProtectionStateInTx,
  assertImageProtectionStateInTx,
  imageWriteCountInTx,
  readManifestContentsInTx,
  readUploadContentsInTx,
  recallManifestContents,
  rememberManifestContents,
  type ImageProtectionState,
} from "../../db/api/image-protection-state.js";

export type ActionImagePublisher = (
  tx: Tx,
  publication: {
    readonly kind: "effect-set";
    readonly id: string;
    readonly manifest: unknown;
  },
) => Promise<void>;
export type ActionCaptureFactory = (
  publish: ActionImagePublisher,
) => Required<CompositionPersistence> | Promise<Required<CompositionPersistence>>;

/** Host callbacks use this transaction only. Capture must await exactly one image publication. */
export async function runWithCapturedActionImages(options: {
  readonly root: string;
  readonly effectSetId: string;
  readonly capture: ActionCaptureFactory;
  readonly beforeEnter?: (tx: Tx) => Promise<void>;
  /** `commitImages` writes no manifest except the one of this effect set. */
  readonly ownManifestOnly?: boolean;
  readonly commitImages: (
    tx: Tx,
    publication: { readonly id: string; readonly manifest: AssetManifest },
  ) => Promise<readonly AssetManifestRecord[]>;
  readonly execute: (persistence: Required<CompositionPersistence>) => Promise<ActionGroupResult>;
}): Promise<ActionGroupResult> {
  const { root, effectSetId, capture, beforeEnter, ownManifestOnly, commitImages, execute } =
    options;
  if (typeof root !== "string" || !root || root.includes("\0"))
    throw Error("Action capture requires a workspace root");
  if (
    typeof capture !== "function" ||
    typeof commitImages !== "function" ||
    typeof execute !== "function" ||
    (beforeEnter !== undefined && typeof beforeEnter !== "function")
  )
    throw Error("Action capture requires trusted host callbacks");
  if (
    typeof effectSetId !== "string" ||
    !effectSetId.trim() ||
    effectSetId.length > 1000 ||
    effectSetId.includes("\0") ||
    !effectSetId.isWellFormed()
  )
    throw Error("Action capture requires a valid effect-set ID");
  const base = resolve(root);
  const original = await lstat(base, { bigint: true });
  if (!original.isDirectory() || original.isSymbolicLink())
    throw Error("Action workspace root is not a directory");
  const assertRoot = async () => {
    const current = await lstat(base, { bigint: true });
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== original.dev ||
      current.ino !== original.ino
    )
      throw Error("Action workspace root changed during execution");
  };
  let phase: "preparing" | "running" | "completing" | "closed" = "preparing";
  let completionTx: Tx | null = null;
  let before: ImageProtectionState | null = null,
    after: ImageProtectionState | null = null;
  // With manifests remembered from the last commit, one comparison at the end covers the whole
  // operation. Uploads are few, so they are still compared around every step.
  let remembered: string | undefined;
  let uploads: Awaited<ReturnType<typeof readUploadContentsInTx>> | null = null;
  const assertUploads = async (tx: Tx) => {
    if ((await imageWriteCountInTx(tx)) === uploads!.count) return;
    if ((await readUploadContentsInTx(tx)).contents !== uploads!.contents)
      throw new ImageProtectionChangedError();
  };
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
  const publish: ActionImagePublisher = (tx, publication) => {
    try {
      check();
      if (phase !== "completing" || tx !== completionTx || admitted)
        throw Error("Image publication requires its owning completion transaction and one call");
      admitted = true;
      const { kind, id, manifest } = publication;
      if (kind !== "effect-set" || id !== effectSetId)
        throw Error("Capture must publish its declared effect set");
      const copied = Object.freeze({ id, manifest: parseAssetManifest(manifest) });
      check();
      pending = Promise.resolve().then(async () => {
        check();
        await assertRoot();
        if (uploads) await assertUploads(tx);
        else await assertImageProtectionStateInTx(tx, null, before!);
        receipts = await commitImages(tx, copied);
        await assertRoot();
        if (uploads) uploads = await readUploadContentsInTx(tx);
        else after = await readImageProtectionStateInTx(tx, null);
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
      throw Error("Capture requires enter, leave and complete hooks");
    return await execute({
      enter: async (tx, entry) => {
        check();
        if (entry.parentId === null) {
          phase = "running";
          await assertRoot();
          await lockImageAssetWork(tx);
          await beforeEnter?.(tx);
          remembered = ownManifestOnly ? await recallManifestContents(tx) : undefined;
          if (remembered !== undefined) uploads = await readUploadContentsInTx(tx);
          else before = await readImageProtectionStateInTx(tx, null);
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
          if (!published) throw Error("Capture completion must await image publication");
        } catch (cause) {
          fail(cause);
        } finally {
          // Drain admitted SQL before the action boundary can commit or roll back.
          await pending?.catch(fail);
          phase = "running";
          completionTx = null;
        }
        check();
        await assertRoot();
        let manifests: string | undefined;
        if (uploads) {
          await assertUploads(tx);
          const actual = await readManifestContentsInTx(tx, {
            kind: "effect-set",
            id: effectSetId,
          });
          if (actual.others !== remembered) throw new ImageProtectionChangedError();
          manifests = actual.all;
        } else await assertImageProtectionStateInTx(tx, null, after!);
        for (const receipt of receipts!) await readAssetManifestReceipt(tx, receipt);
        await rememberManifestContents(tx, manifests);
      },
    });
  } finally {
    phase = "closed";
  }
}
