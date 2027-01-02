/** Explain why a workspace whose files are symlinks cannot be opened, and how to repair it. */
import { lstatSync, readlinkSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { dbPathFromUrl } from "../db-url.js";
import { errorCode } from "./fs-paths.js";

export function workspaceLinkError(path: string, directory: boolean): Error {
  let target = "another location";
  try {
    target = resolve(dirname(path), readlinkSync(path));
  } catch {
    // The link changed meanwhile. Its own path is enough to find it.
  }
  return new Error(
    `${path} is a symlink to ${target}. Kozane writes only to real workspace files. ` +
      (directory
        ? "Stop Kozane, remove the symlink and move that directory to its place."
        : "Stop Kozane, remove the symlink and move that file to its place, together with any " +
          "-wal and -shm files beside it."),
  );
}

/** Refuse before anything is backed up or migrated, since opening the result would be refused. */
export function assertNoWorkspaceLinks(databaseUrl: string): void {
  const database = dbPathFromUrl(databaseUrl);
  if (!database) return;
  const path = resolve(database);
  const managed = dirname(path);
  const isLink = (entry: string) => {
    try {
      return lstatSync(entry).isSymbolicLink();
    } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return false;
      throw error;
    }
  };
  if (basename(managed) === ".kozane" && isLink(managed)) throw workspaceLinkError(managed, true);
  if (isLink(path)) throw workspaceLinkError(path, false);
}
