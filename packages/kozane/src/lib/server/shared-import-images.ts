/** Durable protection for existing incoming images before a shared import executes. */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import {
  parseAssetManifest,
  prepareSharedImportInput,
  sharedImportAssetNames,
  type ActionInputsV3,
  type AssetManifest,
} from "@kozane/core";
import { withTx, type DB, type Tx } from "../../db/database.js";
import { localAssetManifestTable } from "../../db/schema.js";
import {
  readImageProtectionStateInTx,
  assertImageProtectionStateInTx,
} from "../../db/api/image-protection-state.js";
import { lockImageAssetWork } from "../../db/api/image-upload.js";
import {
  reserveAssetManifest,
  reserveAssetManifestInTx,
  readAssetManifest,
  releaseAssetManifestInTx,
  type AssetManifestOwner,
} from "../../db/api/asset-manifest.js";
import {
  retainImageManifestInTx,
  verifyRetainedImageManifestInTx,
} from "./image-manifest-retention.js";
import { readAssetManifestReceipt } from "../../db/api/asset-manifest-state.js";
import { describeRetainedImage } from "./image-manifest-discovery.js";

export interface StagedSharedImportImages {
  readonly id: string;
  readonly root: string;
  readonly contractVersion: 3;
  readonly kind: "system.import";
  readonly input: ActionInputsV3["system.import"];
  readonly requiredImages: readonly string[];
  readonly owner: AssetManifestOwner;
  readonly manifest: AssetManifest;
  readonly changed: boolean;
}

function importOwner(id: string, input: ActionInputsV3["system.import"]): AssetManifestOwner {
  return Object.freeze({
    kind: "pending-work",
    id:
      "shared-import:v1:" +
      createHash("sha256")
        .update(JSON.stringify([id, input]))
        .digest("hex"),
  });
}

/** Own a staged request and verify its input, owner binding and exact incoming coverage without I/O. */
export function ownSharedImportImageStage(
  staged: StagedSharedImportImages,
): StagedSharedImportImages {
  const {
    id,
    root,
    input,
    owner: source,
    manifest: incoming,
    contractVersion,
    kind,
    changed,
  } = staged;
  const requiredImages = sharedImportAssetNames(input);
  const prepared = prepareSharedImportInput(input.body.tables);
  const owner = importOwner(id, prepared);
  if (
    contractVersion !== 3 ||
    kind !== "system.import" ||
    source.kind !== owner.kind ||
    source.id !== owner.id
  )
    throw new Error("Import image staging identity changed");
  if (typeof root !== "string" || !root || root.includes("\0"))
    throw new Error("Import image publication requires a workspace root");
  const manifest = parseAssetManifest(incoming);
  if (JSON.stringify(manifest.entries.map(({ name }) => name)) !== JSON.stringify(requiredImages))
    throw new Error("Import staging manifest does not cover the prepared input");
  return Object.freeze({
    id,
    root: resolve(root),
    input: prepared,
    owner,
    manifest,
    requiredImages,
    contractVersion: 3,
    kind: "system.import",
    changed,
  });
}

/** Known catalogs reserve before byte reads. Discovery locks observation through reservation commit. */
export async function stageSharedImportImages(options: {
  readonly db: DB;
  readonly root: string;
  readonly id: string;
  readonly tables: unknown;
  readonly catalog?: unknown;
}): Promise<StagedSharedImportImages> {
  const { db, root, id, tables, catalog } = options;
  if (typeof root !== "string" || !root || root.includes("\0"))
    throw new Error("Import image staging requires a workspace root");
  if (
    typeof id !== "string" ||
    !id.trim() ||
    id.length > 1000 ||
    id.includes("\0") ||
    !id.isWellFormed()
  )
    throw new Error("Import image staging requires a valid root action ID");
  const requestedRoot = resolve(root);
  const input = prepareSharedImportInput(tables);
  const requiredImages = sharedImportAssetNames(input);
  const parsed = catalog === undefined ? null : parseAssetManifest(catalog);
  const entries = new Map(parsed?.entries.map((entry) => [entry.name, entry]));
  const supplied =
    parsed === null
      ? null
      : parseAssetManifest({
          version: 1,
          entries: requiredImages.map((name) => {
            const entry = entries.get(name);
            if (!entry)
              throw new Error(`Required import image is missing from the catalog: ${name}`);
            return entry;
          }),
        });
  const owner = importOwner(id, input);
  const base = await realpath(requestedRoot);
  const original = await lstat(base, { bigint: true });
  if (!original.isDirectory() || original.isSymbolicLink())
    throw new Error("Import workspace root is not a directory");
  const assertRoot = async () => {
    const current = await lstat(base, { bigint: true });
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== original.dev ||
      current.ino !== original.ino
    )
      throw new Error("Import workspace root changed during image staging");
  };
  const reserved = supplied
    ? await reserveAssetManifest(db, owner, supplied)
    : await withTx(db, async (tx) => {
        await lockImageAssetWork(tx);
        await assertRoot();
        const existing = await tx
          .select({ manifest: localAssetManifestTable.manifest })
          .from(localAssetManifestTable)
          .where(
            and(
              eq(localAssetManifestTable.ownerKind, owner.kind),
              eq(localAssetManifestTable.ownerId, owner.id),
            ),
          )
          .get();
        let manifest: AssetManifest;
        if (existing) {
          manifest = parseAssetManifest(JSON.parse(existing.manifest));
          if (
            JSON.stringify(manifest.entries.map(({ name }) => name)) !==
            JSON.stringify(requiredImages)
          )
            throw new Error("Existing import reservation has different image requirements");
        } else {
          const protection = await readImageProtectionStateInTx(tx, null);
          const discovered = [];
          for (const name of requiredImages)
            discovered.push(await describeRetainedImage(base, name));
          await assertImageProtectionStateInTx(tx, null, protection);
          manifest = parseAssetManifest({ version: 1, entries: discovered });
        }
        await assertRoot();
        const result = await reserveAssetManifestInTx(tx, owner, manifest);
        await assertRoot();
        return result;
      });
  const manifest = reserved.manifest;
  const retained = await withTx(db, async (tx) => {
    await lockImageAssetWork(tx);
    await assertRoot();
    const current = await readAssetManifest(tx, owner);
    if (JSON.stringify(current.manifest) !== JSON.stringify(manifest))
      throw new Error("Import image reservation changed before verification");
    const result = await retainImageManifestInTx(tx, base, owner);
    await assertRoot();
    if (JSON.stringify(result.manifest) !== JSON.stringify(manifest))
      throw new Error("Import image reservation changed during verification");
    return result;
  });
  return Object.freeze({
    id,
    root: base,
    contractVersion: 3,
    kind: "system.import",
    input,
    requiredImages,
    owner,
    manifest,
    changed: reserved.changed || retained.changed,
  });
}

/** Trusted capture publication. The caller must publish this import's history in the same transaction. */
export async function publishSharedImportImagesInTx(
  tx: Tx,
  staged: StagedSharedImportImages,
  publication: { readonly id: string; readonly manifest: unknown },
) {
  const { root, owner: sourceOwner, manifest: stagedManifest } = ownSharedImportImageStage(staged);
  const manifest = parseAssetManifest(publication.manifest);
  const entries = new Map(manifest.entries.map((entry) => [entry.name, entry]));
  for (const entry of stagedManifest.entries)
    if (JSON.stringify(entries.get(entry.name)) !== JSON.stringify(entry))
      throw new Error("Captured manifest does not cover staged import images");
  const owner: AssetManifestOwner = Object.freeze({ kind: "effect-set", id: publication.id });
  const base = resolve(root);
  await lockImageAssetWork(tx);
  const original = await lstat(base, { bigint: true });
  const assertRoot = async () => {
    const current = await lstat(base, { bigint: true });
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== original.dev ||
      current.ino !== original.ino
    )
      throw new Error("Import workspace root changed during image publication");
  };
  await assertRoot();
  const current = await readAssetManifest(tx, sourceOwner);
  if (
    current.record.state !== "retained" ||
    JSON.stringify(current.manifest) !== JSON.stringify(stagedManifest)
  )
    throw new Error("Import image staging is no longer retained or has changed");
  await reserveAssetManifestInTx(tx, owner, manifest);
  const retained = await retainImageManifestInTx(tx, base, owner);
  const released = await releaseAssetManifestInTx(
    tx,
    sourceOwner,
    "Published captured import image requirements",
  );
  // Release triggers must not invalidate the bytes or receipts accepted above.
  await verifyRetainedImageManifestInTx(tx, base, owner);
  await assertRoot();
  await readAssetManifestReceipt(tx, retained.record);
  await readAssetManifestReceipt(tx, released.record);
  return Object.freeze({ owner, manifest });
}
