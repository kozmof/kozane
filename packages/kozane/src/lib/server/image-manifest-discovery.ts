/** Observe existing image identity without installing bytes. The caller holds the image writer lock. */
import * as fs from "node:fs/promises";
import { constants, type BigIntStats } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { IMAGE_MAX_BYTES, imagePath, type AssetManifestEntry } from "@kozane/core";

const prefix = ".kozane/assets/images/";
const absent = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";
async function optionalStat(path: string) {
  try {
    return await fs.lstat(path, { bigint: true });
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}
function sameFile(a: BigIntStats, b: BigIntStats) {
  return (
    a.isFile() &&
    !a.isSymbolicLink() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

/** Live files take precedence. A nonregular or unreadable live entry cannot fall back to an archive. */
export async function describeRetainedImage(
  root: string,
  name: string,
): Promise<AssetManifestEntry> {
  if (
    typeof name !== "string" ||
    !name.startsWith(prefix) ||
    imagePath("kozane-image:/api/images/" + name.slice(prefix.length)) === null
  )
    throw new Error("Invalid import image name");
  const base = await fs.realpath(resolve(root));
  const parents: { path: string; stat: BigIntStats }[] = [];
  const directory = async (path: string) => {
    const stat = await fs.lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Import image directory is unsafe");
    parents.push({ path, stat });
    return path;
  };
  let images = await directory(base);
  for (const component of [".kozane", "assets", "images"])
    images = await directory(join(images, component));
  const live = join(images, name.slice(prefix.length));
  let path = live;
  let entry = await optionalStat(live);
  if (!entry) {
    const archive = await directory(join(images, ".retained"));
    path = join(archive, name.slice(prefix.length));
    entry = await fs.lstat(path, { bigint: true });
  }
  if (
    !entry.isFile() ||
    entry.isSymbolicLink() ||
    entry.size < 1n ||
    entry.size > BigInt(IMAGE_MAX_BYTES)
  )
    throw new Error("Import image must be a bounded regular file");
  const handle = await fs.open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const original = await handle.stat({ bigint: true });
    if (!sameFile(original, entry)) throw new Error("Import image changed before reading");
    const length = Number(original.size);
    const bytes = Buffer.alloc(length + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const sha256 = createHash("sha256").update(bytes.subarray(0, size)).digest("hex");
    if (
      size !== length ||
      !sameFile(await handle.stat({ bigint: true }), original) ||
      !sameFile(await fs.lstat(path, { bigint: true }), original)
    )
      throw new Error("Import image changed during reading");
    if (path !== live && (await optionalStat(live)))
      throw new Error("Live import image appeared during archive reading");
    for (const parent of [...parents].reverse()) {
      const current = await fs.lstat(parent.path, { bigint: true });
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== parent.stat.dev ||
        current.ino !== parent.stat.ino
      )
        throw new Error("Import image directory changed during reading");
    }
    return Object.freeze({ name, byteLength: length, sha256 });
  } finally {
    await handle.close();
  }
}
