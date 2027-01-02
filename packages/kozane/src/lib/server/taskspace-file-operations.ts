/** Immutable local intent and read-only disk evidence for taskspace file mutations. */
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { and, count, eq } from "drizzle-orm";
import type { DB } from "../../db/database.js";
import { localFileOperationTable } from "../../db/schema.js";
import { TASKSPACE_FILE_BYTES_MAX } from "../constants.js";
import { entryNameIssue } from "../entry-name.js";
import { contentHash } from "./local-file-operations.js";
import { resolveTaskspaceEntry, TaskspaceFilesError } from "./taskspace-files.js";
import { resolveTaskspacePath, storedLocation } from "./taskspace-path.js";
import { errorCode, pathRemainsAbsent, sameFileState } from "./fs-paths.js";
import { TASKSPACE_MARKER_FILE } from "../taskspace-marker.js";

import type { LocalFileOperationEvidence } from "../local-file-operation-evidence.js";

export type TaskspaceFileChange = { subPath: string } & (
  | { operation: "create-file" | "create-directory" | "remove-entry" }
  | { operation: "save-file"; content: string; signature: string | null }
  | { operation: "rename-entry"; name: string }
);
export type TaskspaceFileIntent = { requestedPath: string } & (
  | { operation: "create-file"; contentHash: string }
  | { operation: "save-file"; contentHash: string; signature: string | null }
  | { operation: "create-directory" }
  | { operation: "remove-entry" }
  /** `linkText` is what a renamed symlink holds. Any other entry has none. */
  | { operation: "rename-entry"; name: string; targetPath: string; linkText?: string }
  | { operation: "rewrite-marker"; contentHash: string; beforeHash: string }
);

/** What the symlink at `path` holds, unresolved. Undefined for any other entry and for none. */
function symlinkText(path: string): string | undefined {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : undefined;
  } catch {
    // The change itself reports an entry that is missing or cannot be read.
    return undefined;
  }
}

export function prepareTaskspaceFileChange(
  root: string,
  baseDir: string,
  change: TaskspaceFileChange,
) {
  const location = resolveTaskspaceEntry(baseDir, change.subPath);
  const stored = storedLocation(root, location.real);
  const intent = { operation: change.operation, requestedPath: change.subPath } as {
    operation: TaskspaceFileChange["operation"];
    requestedPath: string;
    contentHash?: string;
    signature?: string | null;
    name?: string;
    targetPath?: string;
    linkText?: string;
  };
  if (change.operation === "create-file") intent.contentHash = contentHash("");
  if (change.operation === "save-file") {
    intent.contentHash = contentHash(change.content);
    intent.signature = change.signature;
  }
  if (change.operation === "rename-entry") {
    const issue = entryNameIssue(change.name);
    if (issue) throw new TaskspaceFilesError("invalid-path", issue);
    intent.name = change.name;
    intent.targetPath = join(dirname(stored.storedPath), change.name);
    // JSON leaves the field out when the entry is not a symlink.
    intent.linkText = symlinkText(location.real);
  }
  return { ...location, ...stored, intent: JSON.stringify(intent) };
}

export type FileObservation =
  | "invalid-intent"
  | "unsafe-path"
  | "unreadable"
  | "entry-absent"
  | "entry-present"
  | "matching-content"
  | "different-content"
  | "directory-present"
  | "source-only"
  | "target-only"
  | "both-present"
  | "both-absent";

/** Validate relative rename destinations before any path from an imported intent is read. */
export function parseTaskspaceFileIntent(
  operation: LocalFileOperationEvidence,
): TaskspaceFileIntent | null {
  if (operation.kind !== "taskspace.file" || operation.version !== 1) return null;
  try {
    const intent = JSON.parse(operation.intent);
    if (
      !intent ||
      typeof intent !== "object" ||
      Array.isArray(intent) ||
      typeof intent.requestedPath !== "string"
    )
      return null;
    const fields = ["operation", "requestedPath"];
    switch (intent.operation) {
      case "create-file":
        fields.push("contentHash");
        if (intent.contentHash !== contentHash("")) return null;
        break;
      case "save-file":
        fields.push("contentHash", "signature");
        if (
          typeof intent.contentHash !== "string" ||
          !/^[a-f0-9]{64}$/.test(intent.contentHash) ||
          (intent.signature !== null && typeof intent.signature !== "string")
        )
          return null;
        break;
      case "rewrite-marker":
        fields.push("contentHash", "beforeHash");
        if (
          intent.requestedPath !== TASKSPACE_MARKER_FILE ||
          typeof intent.contentHash !== "string" ||
          !/^[a-f0-9]{64}$/.test(intent.contentHash) ||
          typeof intent.beforeHash !== "string" ||
          !/^[a-f0-9]{64}$/.test(intent.beforeHash)
        )
          return null;
        break;
      case "rename-entry":
        fields.push("name", "targetPath");
        if (
          typeof intent.name !== "string" ||
          entryNameIssue(intent.name) ||
          intent.targetPath !== join(dirname(operation.path), intent.name)
        )
          return null;
        if (Object.hasOwn(intent, "linkText")) {
          fields.push("linkText");
          if (typeof intent.linkText !== "string") return null;
        }
        break;
      case "create-directory":
      case "remove-entry":
        break;
      default:
        return null;
    }
    if (
      Object.keys(intent).length !== fields.length ||
      fields.some((field) => !Object.hasOwn(intent, field))
    )
      return null;
    return intent as TaskspaceFileIntent;
  } catch {
    return null;
  }
}

/** Observe an entry without following any symlink in its parent directories. */
function entry(path: string) {
  const parents: string[] = [];
  const checked: { path: string; stat: BigIntStats }[] = [];
  for (let parent = dirname(resolve(path)); ; parent = dirname(parent)) {
    parents.unshift(parent);
    if (dirname(parent) === parent) break;
  }
  for (const parent of parents) {
    try {
      const stat = lstatSync(parent, { bigint: true });
      if (stat.isSymbolicLink() || !stat.isDirectory()) return "unsafe-path" as const;
      checked.push({ path: parent, stat });
    } catch (error) {
      if (errorCode(error) === "ENOENT")
        return pathRemainsAbsent(parent, checked) ? null : ("unsafe-path" as const);
      throw error;
    }
  }
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT")
      return pathRemainsAbsent(path, checked) ? null : ("unsafe-path" as const);
    throw error;
  }
}

/**
 * Observe both ends of a rename. On a case-insensitive disk the old and new names can reach the
 * same entry, so the directory listing decides which name it has. Two hard links to one file are
 * listed under both names and stay `both-present`.
 */
function renameObservation(
  sourcePath: string,
  targetPath: string,
  linkText: string | undefined,
): FileObservation {
  const source = entry(sourcePath);
  if (source === "unsafe-path") return source;
  const target = entry(targetPath);
  if (target === "unsafe-path") return target;
  if (!target) return source ? "source-only" : "both-absent";
  if (source) {
    if (source.dev !== target.dev || source.ino !== target.ino) return "both-present";
    const names = readdirSync(dirname(targetPath));
    const renamed = names.includes(basename(targetPath));
    if (sourcePath !== targetPath && names.includes(basename(sourcePath)))
      return renamed ? "both-present" : "source-only";
    if (!renamed) return "both-present";
  }
  // A symlink is compared with the recorded one and never followed.
  const found = target.isSymbolicLink() ? readlinkSync(targetPath) : undefined;
  return found === linkText ? "target-only" : "unsafe-path";
}

export function inspectTaskspaceFileOperation(
  operation: LocalFileOperationEvidence,
  root: string,
): FileObservation {
  const intent = parseTaskspaceFileIntent(operation);
  if (!intent) return "invalid-intent";
  const path = resolveTaskspacePath(operation.path, operation.pathKind, root);
  if (!path) return "unsafe-path";
  try {
    if (intent.operation === "rename-entry") {
      const target = resolveTaskspacePath(intent.targetPath, operation.pathKind, root);
      return target ? renameObservation(path, target, intent.linkText) : "unsafe-path";
    }
    const source = entry(path);
    if (source === "unsafe-path") return source;
    if (!source) return "entry-absent";
    if (intent.operation === "remove-entry") return "entry-present";
    if (intent.operation === "create-directory")
      return source.isDirectory() ? "directory-present" : "entry-present";
    if (source.isSymbolicLink()) return "unsafe-path";
    if (!source.isFile() || source.size > TASKSPACE_FILE_BYTES_MAX) return "different-content";
    const fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!sameFileState(source, stat) || stat.size > TASKSPACE_FILE_BYTES_MAX)
        return "different-content";
      const bytes = Buffer.alloc(65536);
      const hash = createHash("sha256");
      let size = 0;
      while (size <= TASKSPACE_FILE_BYTES_MAX) {
        const read = readSync(
          fd,
          bytes,
          0,
          Math.min(bytes.length, TASKSPACE_FILE_BYTES_MAX + 1 - size),
          null,
        );
        if (!read) break;
        size += read;
        hash.update(bytes.subarray(0, read));
      }
      const after = fstatSync(fd, { bigint: true });
      const current = entry(path);
      if (current === "unsafe-path" || current?.isSymbolicLink()) return "unsafe-path";
      return size <= TASKSPACE_FILE_BYTES_MAX &&
        BigInt(size) === stat.size &&
        sameFileState(stat, after) &&
        current &&
        sameFileState(after, current) &&
        hash.digest("hex") === intent.contentHash
        ? "matching-content"
        : "different-content";
    } finally {
      closeSync(fd);
    }
  } catch {
    return "unreadable";
  }
}

/** Bind recorded evidence to the current attachment before inspecting affected entries. */
export function inspectTaskspaceFileRecovery(
  operation: LocalFileOperationEvidence,
  root: string,
  baseDir: string,
) {
  const intent = parseTaskspaceFileIntent(operation);
  if (!intent) return "invalid-intent" as const;
  try {
    // An attachment may pass through a symlink. The recorded path is real and must match below,
    // so a symlink that now leads elsewhere is refused.
    const realBase = realpathSync(baseDir);
    const base = entry(realBase);
    if (!base || base === "unsafe-path" || !base.isDirectory()) return "unsafe-path" as const;
    // Only the trusted marker journal can write this hidden file. Explicit recovery
    // observes its exact hash without opening hidden paths through the editor API.
    const location =
      intent.operation === "rewrite-marker"
        ? { real: join(realBase, TASKSPACE_MARKER_FILE) }
        : resolveTaskspaceEntry(baseDir, intent.requestedPath);
    const stored = storedLocation(root, location.real);
    if (stored.storedPath !== operation.path || stored.pathKind !== operation.pathKind)
      return "attachment-mismatch" as const;
    // Creation and removal observations alone do not establish entry identity. Refuse symbolic
    // links during explicit confirmation rather than following them. A renamed symlink is checked
    // against the recorded one below.
    if (intent.operation !== "rename-entry") {
      const source = entry(location.real);
      if (source === "unsafe-path" || source?.isSymbolicLink()) return "unsafe-path" as const;
    }
    return inspectTaskspaceFileOperation(operation, root);
  } catch {
    return "unreadable" as const;
  }
}

export async function pendingTaskspaceFileOperations(db: DB, root: string) {
  const pending = and(
    eq(localFileOperationTable.kind, "taskspace.file"),
    eq(localFileOperationTable.state, "pending"),
  );
  const [row] = await db.select({ total: count() }).from(localFileOperationTable).where(pending);
  const operations = await db
    .select()
    .from(localFileOperationTable)
    .where(pending)
    .orderBy(localFileOperationTable.createdAt, localFileOperationTable.id)
    .limit(5);
  return {
    total: row?.total ?? 0,
    named: operations.map((operation) => ({
      id: operation.id,
      taskspaceId: operation.taskspaceId,
      observation: inspectTaskspaceFileOperation(operation, root),
    })),
  };
}
