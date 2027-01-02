/** Observe referenced images whose files may be gone. The caller holds the image writer lock. */
import { lstat, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { isMissingAsset, missingAssetEntry, type AssetManifestEntry } from "@kozane/core";
import type { Tx } from "../../db/database.js";
import { cardTable } from "../../db/schema.js";
import { pinnedImageNames } from "../../db/api/image-upload.js";
import { errorCode } from "./fs-paths.js";
import { describeRetainedImage } from "./image-manifest-discovery.js";

const prefix = ".kozane/assets/images/";

/** True when neither a live nor an archived entry exists under real managed directories. */
async function isAbsent(root: string, name: string): Promise<boolean> {
  const exists = async (path: string, directory: boolean) => {
    try {
      const stat = await lstat(path);
      // An unsafe directory is not evidence that the image is gone.
      if (directory && (!stat.isDirectory() || stat.isSymbolicLink()))
        throw new Error("Import image directory is unsafe");
      return true;
    } catch (error) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
  };
  let images = await realpath(resolve(root));
  for (const component of [".kozane", "assets", "images"]) {
    images = join(images, component);
    if (!(await exists(images, true))) return true;
  }
  const filename = name.slice(prefix.length);
  if (await exists(join(images, filename), false)) return false;
  const archive = join(images, ".retained");
  return !(await exists(archive, true)) || !(await exists(join(archive, filename), false));
}

/**
 * Describe the image's bytes, or record it as missing when it has no file. A card can outlive its
 * image, and that must not stop its workspace from opening. Unsafe or unreadable entries throw.
 */
export async function observeRetainedImage(
  root: string,
  name: string,
): Promise<AssetManifestEntry> {
  try {
    return await describeRetainedImage(root, name);
  } catch (error) {
    if (errorCode(error) !== "ENOENT" || !(await isAbsent(root, name))) throw error;
    return missingAssetEntry(name);
  }
}

/** An unfinished upload promises its file, so losing that file is an error and not an old absence. */
async function isLostUpload(tx: Tx, entry: AssetManifestEntry): Promise<boolean> {
  return isMissingAsset(entry) && (await pinnedImageNames(tx)).has(entry.name.slice(prefix.length));
}
const lostUpload = (name: string) =>
  new Error(`Uploaded image file is missing: ${name.slice(prefix.length)}`);

/** Observe an image that an import refers to. */
export async function observeImportedImage(
  tx: Tx,
  root: string,
  name: string,
): Promise<AssetManifestEntry> {
  const entry = await observeRetainedImage(root, name);
  if (await isLostUpload(tx, entry)) throw lostUpload(name);
  return entry;
}

/**
 * Observe an image that a captured action refers to. Removing or editing a card away from a lost
 * upload stays possible. Only a card that still links the upload refuses the action.
 */
export async function observeCapturedImage(
  tx: Tx,
  root: string,
  name: string,
): Promise<AssetManifestEntry> {
  const entry = await observeRetainedImage(root, name);
  if (await isLostUpload(tx, entry)) {
    const linked = await tx
      .select({ id: cardTable.id })
      .from(cardTable)
      .where(eq(cardTable.content, `kozane-image:/api/images/${name.slice(prefix.length)}`))
      .get();
    if (linked) throw lostUpload(name);
  }
  return entry;
}

/** One line for the terminal. Cards keep their references, and the board shows a broken image. */
export function missingImageWarning(entries: readonly AssetManifestEntry[]): string | null {
  if (!entries.length) return null;
  const names = entries.slice(0, 5).map(({ name }) => name.slice(prefix.length));
  const more = entries.length > names.length ? ` and ${entries.length - names.length} more` : "";
  return `Image files are missing for ${entries.length} referenced ${
    entries.length === 1 ? "image" : "images"
  }: ${names.join(", ")}${more}`;
}
