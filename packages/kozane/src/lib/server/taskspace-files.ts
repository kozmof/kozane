import {
  type Dirent,
  type Stats,
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { createHash } from "node:crypto";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { TASKSPACE_DIR_ENTRIES_MAX, TASKSPACE_FILE_BYTES_MAX } from "../constants.js";
import type { TaskspaceEntry, TaskspaceEntryKind, TaskspaceListing } from "../types.js";
import { writeFileAtomic } from "./atomic-write.js";
import { diskUnchanged, readingOnly, singleChange, translated } from "./disk-unchanged.js";
import { fileSignature } from "./file-signature.js";
import { errorCode, isWithin, sameEntry } from "./fs-paths.js";
import { entryNameIssue } from "../entry-name.js";

export type TaskspaceFilesReason =
  | "invalid-path"
  | "not-found"
  | "forbidden"
  | "exists"
  | "too-large"
  | "not-text"
  | "stale";

/**
 * Map every file-error reason to an HTTP status shared by listing and file endpoints.
 * Exhaustive typing makes a missing mapping a compile error.
 */
export const TASKSPACE_FILES_STATUS: Record<TaskspaceFilesReason, number> = {
  "invalid-path": 400,
  forbidden: 403,
  "not-found": 404,
  // Creating never replaces an existing entry. Report a conflict when the name is already
  // taken.
  exists: 409,
  // Report a conflict if the file changed since the editor read it.
  stale: 409,
  "too-large": 413,
  "not-text": 415,
};

/**
 * Filesystem failure with a reason the route can map to an HTTP status. Keep this error
 * independent of SvelteKit.
 */
export class TaskspaceFilesError extends Error {
  constructor(
    readonly reason: TaskspaceFilesReason,
    message: string,
  ) {
    super(message);
    this.name = "TaskspaceFilesError";
  }
}

/**
 * True when a resolved path inside `realBase` passes through a dot-entry. Checking only the
 * requested segments would let a visible symlink such as `docs -> .secrets` reach a hidden
 * directory, so callers check the resolved path as well.
 */
function resolvesThroughDotEntry(realBase: string, real: string): boolean {
  const rel = relative(realBase, real);
  return rel !== "" && rel.split(sep).some((segment) => segment.startsWith("."));
}

/**
 * Translate filesystem errors with a client-facing meaning. Return any other error, such as
 * ENOSPC, EIO, or EROFS, unchanged so the route reports a server failure rather than a
 * missing file.
 */
function mapFsError(e: unknown, whatIsMissing: string): unknown {
  const code = errorCode(e);
  if (code === "EACCES" || code === "EPERM")
    return new TaskspaceFilesError("forbidden", "Permission denied");
  if (code === "ELOOP")
    return new TaskspaceFilesError("invalid-path", "Path resolves through a symlink loop");
  if (code === "ENAMETOOLONG") return new TaskspaceFilesError("invalid-path", "Path is too long");
  if (code === "ENOENT" || code === "ENOTDIR")
    return new TaskspaceFilesError("not-found", whatIsMissing);
  return e;
}

function entryKind(dirent: Dirent): TaskspaceEntryKind {
  // Check symlinks first so the listing describes the link itself.
  if (dirent.isSymbolicLink()) return "symlink";
  if (dirent.isDirectory()) return "directory";
  if (dirent.isFile()) return "file";
  return "other";
}

const entryNames = new Intl.Collator(undefined, { sensitivity: "base" });

function compareEntries(a: Dirent, b: Dirent): number {
  const aDir = !a.isSymbolicLink() && a.isDirectory();
  const bDir = !b.isSymbolicLink() && b.isDirectory();
  if (aDir !== bDir) return aDir ? -1 : 1;
  const byName = entryNames.compare(a.name, b.name);
  // Names differing only in case would otherwise order arbitrarily between runs.
  return byName !== 0 ? byName : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

type ListTaskspaceDirectory = {
  /** The taskspace root, already resolved from its database record. */
  baseDir: string;
  /** A `/`-separated path relative to `baseDir`. Empty lists the root itself. */
  subPath?: string;
};

/**
 * List a taskspace directory within the caller-supplied root. Check both the requested path
 * and resolved real path to prevent traversal through `..` or symlinks. Hide dot-prefixed
 * entries.
 */
function resolveListingDirectory({ baseDir, subPath = "" }: ListTaskspaceDirectory): {
  realBase: string;
  real: string;
} {
  let realBase: string;
  try {
    realBase = realpathSync(baseDir);
  } catch (e) {
    throw mapFsError(e, "Taskspace directory not found");
  }

  const requested = listingPath(realBase, subPath);
  let real: string;
  try {
    real = realpathSync(requested);
  } catch (e) {
    throw mapFsError(e, "Directory not found");
  }
  return checkedDirectory(realBase, real);
}

function listingPath(realBase: string, subPath: string) {
  if (subPath.includes("\0"))
    throw new TaskspaceFilesError("invalid-path", "Path must not contain a NUL byte");
  const segments = subPath.split("/");
  const requested = resolve(realBase, segments.join(sep));
  if (!isWithin(realBase, requested))
    throw new TaskspaceFilesError("invalid-path", "Path must stay inside the taskspace");
  // Reject paths inside hidden entries as well as hiding them from listings. The containment
  // check already handles `.` and `..`.
  if (segments.some((segment) => segment.startsWith(".") && segment !== "." && segment !== ".."))
    throw new TaskspaceFilesError("invalid-path", "Dot-entries cannot be opened");

  return requested;
}

function checkedDirectory(realBase: string, real: string) {
  // Check containment and the dot-entry rule again after resolving symlinks.
  if (!isWithin(realBase, real))
    throw new TaskspaceFilesError("invalid-path", "Path must stay inside the taskspace");
  if (resolvesThroughDotEntry(realBase, real))
    throw new TaskspaceFilesError("invalid-path", "Dot-entries cannot be opened");

  return { realBase, real };
}

export function listTaskspaceDirectory(target: ListTaskspaceDirectory): TaskspaceListing {
  const { realBase, real } = resolveListingDirectory(target);
  let dirents: Dirent[];
  try {
    if (!lstatSync(real).isDirectory())
      throw new TaskspaceFilesError("invalid-path", "Not a directory");
    dirents = readdirSync(real, { withFileTypes: true });
  } catch (e) {
    if (e instanceof TaskspaceFilesError) throw e;
    throw mapFsError(e, "Directory not found");
  }

  const visible = dirents.filter((dirent) => !dirent.name.startsWith("."));
  const truncated = visible.length > TASKSPACE_DIR_ENTRIES_MAX;
  // Sort before limiting to return a consistent subset. Read metadata only for that subset
  // to avoid unnecessary filesystem calls in large directories.
  const kept = visible.sort(compareEntries).slice(0, TASKSPACE_DIR_ENTRIES_MAX);

  const entries: TaskspaceEntry[] = [];
  for (const dirent of kept) {
    const kind = entryKind(dirent);
    let stat;
    try {
      stat = lstatSync(resolve(real, dirent.name));
    } catch {
      continue; // Treat an entry deleted or made unreadable after listing as absent.
    }
    entries.push({
      name: dirent.name,
      kind,
      size: kind === "file" ? stat.size : null,
      modifiedAt: stat.mtime.toISOString(),
    });
  }

  return { path: relative(realBase, real).split(sep).join("/"), entries, truncated };
}

/** Select the same sorted prefix without sorting an arbitrarily large directory. */
async function listingPrefix(dirents: Dirent[]) {
  // Keep the largest selected entry at the root of a bounded max heap.
  const kept: Dirent[] = [];
  let visible = 0;
  for (let n = 0; n < dirents.length; n++) {
    if (n > 0 && n % 256 === 0) await yieldToEventLoop();
    const entry = dirents[n];
    if (entry.name.startsWith(".")) continue;
    visible++;
    if (kept.length < TASKSPACE_DIR_ENTRIES_MAX) {
      let index = kept.length;
      kept.push(entry);
      while (index > 0) {
        const parent = (index - 1) >>> 1;
        if (compareEntries(kept[parent], entry) >= 0) break;
        kept[index] = kept[parent];
        index = parent;
      }
      kept[index] = entry;
    } else if (compareEntries(entry, kept[0]) < 0) {
      let index = 0;
      while (index * 2 + 1 < kept.length) {
        let child = index * 2 + 1;
        if (child + 1 < kept.length && compareEntries(kept[child + 1], kept[child]) > 0) child++;
        if (compareEntries(entry, kept[child]) >= 0) break;
        kept[index] = kept[child];
        index = child;
      }
      kept[index] = entry;
    }
  }
  kept.sort(compareEntries);
  return { kept, truncated: visible > TASKSPACE_DIR_ENTRIES_MAX };
}

/** Use asynchronous directory and metadata reads during HTTP tag scans. */
export async function listTaskspaceDirectoryAsync(
  target: ListTaskspaceDirectory,
): Promise<TaskspaceListing> {
  let realBase: string, real: string;
  let dirents: Dirent[];
  try {
    realBase = await realpath(target.baseDir);
    real = await realpath(listingPath(realBase, target.subPath ?? ""));
    checkedDirectory(realBase, real);
    if (!(await lstat(real)).isDirectory())
      throw new TaskspaceFilesError("invalid-path", "Not a directory");
    dirents = await readdir(real, { withFileTypes: true });
  } catch (e) {
    if (e instanceof TaskspaceFilesError) throw e;
    throw mapFsError(e, "Directory not found");
  }
  const { kept, truncated } = await listingPrefix(dirents);
  const entries: TaskspaceEntry[] = [];
  // Limit concurrent metadata requests and retain the exact traversal order.
  const concurrency = 8;
  for (let start = 0; start < kept.length; start += concurrency) {
    const batch = kept.slice(start, start + concurrency);
    const stats = await Promise.all(
      batch.map((entry) => lstat(resolve(real, entry.name)).catch(() => null)),
    );
    for (const [index, dirent] of batch.entries()) {
      const stat = stats[index];
      if (!stat) continue;
      const kind = entryKind(dirent);
      entries.push({
        name: dirent.name,
        kind,
        size: kind === "file" ? stat.size : null,
        modifiedAt: stat.mtime.toISOString(),
      });
    }
  }
  return { path: relative(realBase, real).split(sep).join("/"), entries, truncated };
}

/**
 * Resolve an existing or prospective entry within a trusted taskspace root. Check lexical and
 * real-path containment, and reject dot-prefixed entries so hidden files cannot be accessed
 * by typing their names.
 */
export function resolveTaskspaceEntry(
  baseDir: string,
  subPath: string,
): { real: string; base: string } {
  let realBase: string;
  try {
    realBase = realpathSync(baseDir);
  } catch (e) {
    throw mapFsError(e, "Taskspace directory not found");
  }

  const { requested, name } = entryPath(realBase, subPath);
  let realDir: string;
  try {
    realDir = realpathSync(dirname(requested));
  } catch (e) {
    throw mapFsError(e, "Directory not found");
  }
  checkedDirectory(realBase, realDir);
  return { real: resolve(realDir, name), base: realBase };
}

function entryPath(realBase: string, subPath: string) {
  // Reject NUL before path resolution so the route returns a file error with status 400
  // rather than an unexpected error with status 500.
  if (subPath.includes("\0"))
    throw new TaskspaceFilesError("invalid-path", "Path must not contain a NUL byte");

  const segments = subPath.split("/").filter((segment) => segment !== "");
  if (segments.length === 0) throw new TaskspaceFilesError("invalid-path", "No file named");
  // Checked before the dot rule below, which would otherwise catch `..` too and answer a
  // traversal attempt with a message about dotfiles.
  if (segments.includes("..") || segments.includes("."))
    throw new TaskspaceFilesError("invalid-path", "Path must stay inside the taskspace");
  if (segments.some((segment) => segment.startsWith(".")))
    throw new TaskspaceFilesError("invalid-path", "Dot-entries cannot be opened");

  const requested = resolve(realBase, segments.join(sep));
  if (!isWithin(realBase, requested))
    throw new TaskspaceFilesError("invalid-path", "Path must stay inside the taskspace");

  return { requested, name: segments[segments.length - 1] };
}

/**
 * Validate that `real` is a regular file within the editor's size limit. Use `lstat` to
 * inspect and reject symlinks without following them.
 */
function statRegularFile(real: string): number {
  let stat;
  try {
    stat = lstatSync(real);
  } catch (e) {
    throw mapFsError(e, "File not found");
  }
  return regularSize(stat);
}

function regularSize(stat: Stats) {
  if (stat.isSymbolicLink())
    throw new TaskspaceFilesError("invalid-path", "Symbolic links cannot be opened");
  if (!stat.isFile()) throw new TaskspaceFilesError("invalid-path", "Not a regular file");
  // Check metadata before reading to avoid loading an oversized file into memory.
  if (stat.size > TASKSPACE_FILE_BYTES_MAX)
    throw new TaskspaceFilesError(
      "too-large",
      `File is larger than ${TASKSPACE_FILE_BYTES_MAX} bytes`,
    );
  return stat.size;
}

/**
 * Open flags for reading an editor file. `O_NOFOLLOW` refuses a symlink swapped in after
 * {@link statRegularFile} looked at the path, and `O_NONBLOCK` keeps a FIFO swapped in the
 * same way from blocking the server. Both are absent on Windows.
 */
const READ_FLAGS =
  fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);

/**
 * Read a regular file within the size limit. Check the path first for clear errors, then
 * open it once and check and read through that descriptor, so the file cannot be replaced
 * between the check and the read.
 */
function readRegularFile(real: string): Uint8Array {
  statRegularFile(real);
  let fd: number;
  try {
    fd = openSync(real, READ_FLAGS);
  } catch (e) {
    const code = errorCode(e);
    // With `O_NOFOLLOW`, ELOOP means the final entry became a symlink.
    if (code === "ELOOP")
      throw new TaskspaceFilesError("invalid-path", "Symbolic links cannot be opened");
    throw mapFsError(e, "File not found");
  }
  try {
    if (!fstatSync(fd).isFile())
      throw new TaskspaceFilesError("invalid-path", "Not a regular file");
    const bytes = readFileSync(fd);
    // Check what was read too, in case the file grew after the size check.
    if (bytes.length > TASKSPACE_FILE_BYTES_MAX)
      throw new TaskspaceFilesError(
        "too-large",
        `File is larger than ${TASKSPACE_FILE_BYTES_MAX} bytes`,
      );
    return bytes;
  } catch (e) {
    if (e instanceof TaskspaceFilesError) throw e;
    throw mapFsError(e, "File not found");
  } finally {
    closeSync(fd);
  }
}

/**
 * Decode strict UTF-8 and reject NUL-containing content before editing. Lenient decoding
 * could replace invalid bytes and corrupt the original on save.
 */
function decodeText(bytes: Uint8Array): string {
  if (bytes.includes(0)) throw new TaskspaceFilesError("not-text", "File is not UTF-8 text");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TaskspaceFilesError("not-text", "File is not UTF-8 text");
  }
}

/**
 * Identify one version of an editor file by its metadata and its bytes. The metadata alone
 * misses a same-size write within one timestamp tick (see {@link fileSignature}), and a save
 * checked against it would overwrite that write. The hash closes that gap.
 */
function editorSignature(real: string, bytes: Uint8Array): string | null {
  const stat = fileSignature(real);
  return stat ? `${stat}:${createHash("sha1").update(bytes).digest("base64url")}` : null;
}

export type TaskspaceFile = {
  /** The file read, relative to the taskspace root and always `/`-separated. */
  path: string;
  content: string;
  /**
   * Identity of the bytes that were read, from {@link editorSignature}. Handed back on save
   * so a file changed underneath is refused rather than overwritten.
   */
  signature: string | null;
};

type TaskspaceFileTarget = {
  /** The taskspace root, already resolved from its database record. */
  baseDir: string;
  /** A `/`-separated path relative to `baseDir`. */
  subPath: string;
};

/**
 * Read one taskspace text file for the editor. {@link listTaskspaceDirectory} returns only
 * names and metadata.
 */
export function readTaskspaceFile({ baseDir, subPath }: TaskspaceFileTarget): TaskspaceFile {
  const { real, base } = resolveTaskspaceEntry(baseDir, subPath);
  const bytes = readRegularFile(real);

  return {
    path: relative(base, real).split(sep).join("/"),
    content: decodeText(bytes),
    signature: editorSignature(real, bytes),
  };
}

/** Content-only tag reads share editor containment and file checks, without edit signatures. */
export function readTagText({ baseDir, subPath }: TaskspaceFileTarget) {
  return decodeText(readRegularFile(resolveTaskspaceEntry(baseDir, subPath).real));
}

/** Share directory resolution only within a single concurrent group of tag reads. */
export function createTagTextReader() {
  const directories = new Map<string, Promise<string>>();
  function directory(path: string) {
    let real = directories.get(path);
    if (!real) {
      real = realpath(path);
      directories.set(path, real);
    }
    return real;
  }
  return async ({ baseDir, subPath }: TaskspaceFileTarget, expectedSize?: number) => {
    const base = await directory(baseDir);
    const { requested, name } = entryPath(base, subPath);
    const parent = await directory(dirname(requested));
    checkedDirectory(base, parent);
    return readTagFile(resolve(parent, name), expectedSize);
  };
}

async function readTagFile(path: string, expectedSize?: number) {
  regularSize(await lstat(path));
  const file = await open(path, READ_FLAGS);
  try {
    const size = regularSize(await file.stat());
    if (expectedSize !== undefined && size !== expectedSize)
      throw new TaskspaceFilesError("stale", "File changed before scan");
    // Probe one additional byte to reject growth without an unbounded allocation.
    const bytes = Buffer.allocUnsafe(size + 1);
    let offset = 0;
    while (offset <= size) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new TaskspaceFilesError("stale", "File changed during scan");
    return decodeText(bytes.subarray(0, size));
  } finally {
    await file.close();
  }
}

export type WriteTaskspaceFile = TaskspaceFileTarget & {
  content: string;
  /**
   * The signature the editor last read. A mismatch means the file changed on disk since
   * it was opened, and the write is refused rather than allowed to discard that change.
   */
  signature: string | null;
};

/**
 * Save validated text over an existing taskspace file after size and signature checks. Use
 * atomic replacement so readers do not see a partial write. File creation has a separate
 * empty-file operation.
 */
export function writeTaskspaceFile({
  baseDir,
  subPath,
  content,
  signature,
}: WriteTaskspaceFile): TaskspaceFile {
  const { real, base } = readingOnly(() => {
    const entry = resolveTaskspaceEntry(baseDir, subPath);
    statRegularFile(entry.real);

    if (content.includes("\0"))
      throw new TaskspaceFilesError("not-text", "Content is not UTF-8 text");
    if (Buffer.byteLength(content, "utf-8") > TASKSPACE_FILE_BYTES_MAX)
      throw new TaskspaceFilesError(
        "too-large",
        `Content is larger than ${TASKSPACE_FILE_BYTES_MAX} bytes`,
      );

    // Check the on-disk version immediately before writing to narrow the race window.
    // Another process can still write before the rename and have its change overwritten.
    // Node offers no compare-and-swap rename to prevent this.
    const current = readRegularFile(entry.real);
    if (editorSignature(entry.real, current) !== signature)
      throw new TaskspaceFilesError("stale", "File changed on disk since it was opened");
    return entry;
  });

  try {
    writeFileAtomic(real, content);
  } catch (e) {
    throw translated(e, mapFsError(e, "File not found"));
  }

  return {
    path: relative(base, real).split(sep).join("/"),
    content,
    signature: editorSignature(real, Buffer.from(content, "utf-8")),
  };
}

/**
 * Reject occupied paths using `lstat`, including dangling symlinks. Creators also request
 * kernel-level exclusivity because another process can claim the name after this check.
 */
function assertNothingAt(real: string, what: string): void {
  try {
    lstatSync(real);
  } catch {
    return; // nothing there, which is the whole requirement
  }
  throw new TaskspaceFilesError("exists", `${what} already exists`);
}

/**
 * Create one empty file with exclusive `wx` access. Require an existing parent and apply the
 * shared taskspace path rules. Send all content through {@link writeTaskspaceFile} so first
 * and later saves use the same validation.
 */
export function createTaskspaceFile({ baseDir, subPath }: TaskspaceFileTarget): TaskspaceFile {
  const { real, base } = readingOnly(() => {
    const entry = resolveTaskspaceEntry(baseDir, subPath);
    assertNothingAt(entry.real, "File");
    return entry;
  });

  try {
    singleChange(() => writeFileSync(real, "", { flag: "wx" }));
  } catch (e) {
    const code = errorCode(e);
    if (code === "EEXIST")
      throw diskUnchanged(new TaskspaceFilesError("exists", "File already exists"));
    throw translated(e, mapFsError(e, "Directory not found"));
  }

  return {
    path: relative(base, real).split(sep).join("/"),
    content: "",
    signature: editorSignature(real, new Uint8Array()),
  };
}

/**
 * Create one directory and return its empty listing for the browser tree. Require an existing
 * parent and let exclusive `mkdir` reject a name taken concurrently.
 */
export function createTaskspaceDirectory({
  baseDir,
  subPath,
}: TaskspaceFileTarget): TaskspaceListing {
  const { real, base } = readingOnly(() => {
    const entry = resolveTaskspaceEntry(baseDir, subPath);
    assertNothingAt(entry.real, "Directory");
    return entry;
  });

  try {
    singleChange(() => mkdirSync(real));
  } catch (e) {
    const code = errorCode(e);
    if (code === "EEXIST")
      throw diskUnchanged(new TaskspaceFilesError("exists", "Directory already exists"));
    throw translated(e, mapFsError(e, "Directory not found"));
  }

  return { path: relative(base, real).split(sep).join("/"), entries: [], truncated: false };
}

export type TaskspaceEntryChange = {
  /** The entry after the change, relative to the taskspace root and `/`-separated. */
  path: string;
  kind: TaskspaceEntryKind;
};

function kindOf(stat: Stats): TaskspaceEntryKind {
  if (stat.isSymbolicLink()) return "symlink";
  if (stat.isDirectory()) return "directory";
  if (stat.isFile()) return "file";
  return "other";
}

/** Whether anything, even a dangling symlink, is at `real`. */
function existsAfter(real: string): boolean {
  try {
    lstatSync(real);
    return true;
  } catch {
    return false;
  }
}

function statEntry(real: string): Stats {
  try {
    return lstatSync(real);
  } catch (e) {
    throw mapFsError(e, "Entry not found");
  }
}

/**
 * Rename one entry within its directory. A symlink is renamed itself, never followed. Refuse
 * to replace an entry that exists when checked.
 *
 * Node has no rename that refuses to replace its target, so a file or empty directory that
 * another process creates under `name` between the check and the move is replaced. A
 * nonempty directory, or a mismatch between file and directory, makes the move fail instead.
 */
export function renameTaskspaceEntry({
  baseDir,
  subPath,
  name,
}: TaskspaceFileTarget & { name: string }): TaskspaceEntryChange {
  const { real, base, source, target } = readingOnly(() => {
    const issue = entryNameIssue(name);
    if (issue) throw new TaskspaceFilesError("invalid-path", issue);

    const entry = resolveTaskspaceEntry(baseDir, subPath);
    const source = statEntry(entry.real);
    const parent = dirname(entry.real);
    const target = resolve(parent, name);

    let existing: Stats | null;
    try {
      existing = lstatSync(target);
    } catch (e) {
      if (errorCode(e) !== "ENOENT") throw mapFsError(e, "Directory not found");
      existing = null;
    }
    if (existing) {
      // A case-only rename on a case-insensitive disk finds the entry itself.
      const same = sameEntry(existing, source);
      // The same inode listed under its own name is a hard link, and `rename` between two
      // links to one file quietly does nothing.
      const otherLink = same && name !== basename(entry.real) && readdirSync(parent).includes(name);
      if (!same || otherLink) throw new TaskspaceFilesError("exists", `"${name}" already exists`);
    }
    return { ...entry, source, target };
  });

  try {
    singleChange(() => renameSync(real, target));
  } catch (e) {
    const code = errorCode(e);
    // Something took the name after the check above.
    if (code === "EEXIST" || code === "ENOTEMPTY" || code === "EISDIR")
      throw translated(e, new TaskspaceFilesError("exists", `"${name}" already exists`));
    if (code === "ENOTDIR" && existsAfter(target))
      throw translated(e, new TaskspaceFilesError("exists", `"${name}" already exists`));
    throw translated(e, mapFsError(e, "Entry not found"));
  }
  return { path: relative(base, target).split(sep).join("/"), kind: kindOf(source) };
}

/**
 * Delete one entry. A directory goes with everything under it. Symlinks are removed
 * themselves, never followed, at the top and inside the tree. The taskspace root cannot be
 * named, so it is never removed here.
 */
export function deleteTaskspaceEntry({
  baseDir,
  subPath,
}: TaskspaceFileTarget): TaskspaceEntryChange {
  const { real, base, stat } = readingOnly(() => {
    const entry = resolveTaskspaceEntry(baseDir, subPath);
    return { ...entry, stat: statEntry(entry.real) };
  });
  try {
    // A recursive removal can stop partway, so its failure says nothing about the disk.
    if (!stat.isSymbolicLink() && stat.isDirectory()) rmSync(real, { recursive: true });
    else singleChange(() => unlinkSync(real));
  } catch (e) {
    throw translated(e, mapFsError(e, "Entry not found"));
  }
  return { path: relative(base, real).split(sep).join("/"), kind: kindOf(stat) };
}
