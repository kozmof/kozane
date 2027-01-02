import { lstatSync, type BigIntStats, type Stats } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";

/** True when `child` sits strictly underneath `parent`. Compares whole path segments. */
export function isStrictlyInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** True when `child` is `parent` itself or sits underneath it. */
export function isWithin(parent: string, child: string): boolean {
  return relative(parent, child) === "" || isStrictlyInside(parent, child);
}

/** The `code` of a Node filesystem error, such as `ENOENT`, or undefined. */
export function errorCode(e: unknown): string | undefined {
  return e && typeof e === "object" && "code" in e && typeof e.code === "string"
    ? e.code
    : undefined;
}

/** True when two `lstat` results describe the same entry on disk. */
export function sameEntry(a: Stats, b: Stats): boolean {
  return a.ino === b.ino && a.dev === b.dev;
}

/** Require the same regular file, size and exact modification metadata across a read. */
export function sameFileState(a: BigIntStats, b: BigIntStats): boolean {
  return (
    b.isFile() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

/** Accept absence only through unchanged directories and a second missing-path check. */
export function pathRemainsAbsent(
  path: string,
  parents: readonly { readonly path: string; readonly stat: BigIntStats }[],
): boolean {
  try {
    for (const parent of parents) {
      const current = lstatSync(parent.path, { bigint: true });
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== parent.stat.dev ||
        current.ino !== parent.stat.ino
      )
        return false;
    }
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(errorCode(error) ?? "")) return false;
    throw error;
  }
  try {
    lstatSync(path, { bigint: true });
    return false;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return true;
    throw error;
  }
}
