/** Read-only identity and marker evidence for managed directory moves and removal. */
import {
  closeSync,
  constants,
  lstatSync,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { and, count, eq } from "drizzle-orm";
import type { DB } from "../../db/database.js";
import { localFileOperationTable } from "../../db/schema.js";
import { TASKSPACE_MARKER_FILE, TASKSPACE_MARKER_KIND } from "../taskspace-marker.js";
import { taskspaceNameIssue } from "../constants.js";
import { contentHash } from "./local-file-operations.js";
import { errorCode, isStrictlyInside, pathRemainsAbsent, sameFileState } from "./fs-paths.js";
import { taskspacePathIssue } from "./taskspace-path.js";
import { taskspaceLayoutPaths } from "./taskspace-layout-paths.js";

import type { LocalFileOperationEvidence } from "../local-file-operation-evidence.js";

export type DirectoryIdentity = { dev: string; ino: string; markerHash: string };
type Evidence =
  | { state: "owned"; identity: DirectoryIdentity }
  | { state: "absent" | "unsafe-path" | "foreign-marker" };

export function directoryEvidence(root: string, storedPath: string, taskspaceId: string): Evidence {
  if (taskspacePathIssue(storedPath, "workspace_relative")) return { state: "unsafe-path" };
  const base = realpathSync(root);
  const rootStat = lstatSync(base, { bigint: true });
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return { state: "unsafe-path" };
  const result = readDirectoryEvidence(base, rootStat, storedPath, taskspaceId);
  try {
    if (realpathSync(root) !== base) return { state: "unsafe-path" };
    const current = lstatSync(base, { bigint: true });
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== rootStat.dev ||
      current.ino !== rootStat.ino
    )
      return { state: "unsafe-path" };
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(errorCode(error) ?? ""))
      return { state: "unsafe-path" };
    throw error;
  }
  return result;
}

function readDirectoryEvidence(
  base: string,
  rootStat: BigIntStats,
  storedPath: string,
  taskspaceId: string,
): Evidence {
  const path = resolve(base, storedPath);
  if (
    !isStrictlyInside(base, path) ||
    path === join(base, ".kozane") ||
    isStrictlyInside(join(base, ".kozane"), path)
  )
    return { state: "unsafe-path" };
  let parent = base;
  const directories = [{ path: base, stat: rootStat }];
  for (const part of relative(base, path).split(sep)) {
    parent = join(parent, part);
    try {
      const stat = lstatSync(parent, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink()) return { state: "unsafe-path" };
      directories.push({ path: parent, stat });
    } catch (error) {
      if (errorCode(error) === "ENOENT")
        return { state: pathRemainsAbsent(parent, directories) ? "absent" : "unsafe-path" };
      throw error;
    }
  }
  const directory = directories.at(-1)!.stat;
  const marker = join(path, TASKSPACE_MARKER_FILE);
  let fd: number;
  let markerStat: BigIntStats;
  try {
    markerStat = lstatSync(marker, { bigint: true });
    if (!markerStat.isFile() || markerStat.isSymbolicLink() || markerStat.size > 65536)
      return { state: "foreign-marker" };
    fd = openSync(
      marker,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    if (["ENOENT", "ELOOP"].includes(errorCode(error) ?? "")) return { state: "foreign-marker" };
    throw error;
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!sameFileState(markerStat, stat) || stat.size > 65536) return { state: "foreign-marker" };
    const bytes = Buffer.alloc(65537);
    let size = 0;
    while (size < bytes.length) {
      const read = readSync(fd, bytes, size, bytes.length - size, null);
      if (!read) break;
      size += read;
    }
    if (size > 65536) return { state: "foreign-marker" };
    const after = fstatSync(fd, { bigint: true });
    for (const prior of directories) {
      const current = lstatSync(prior.path, { bigint: true });
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== prior.stat.dev ||
        current.ino !== prior.stat.ino
      )
        return { state: "unsafe-path" };
    }
    let currentMarker: BigIntStats;
    try {
      currentMarker = lstatSync(marker, { bigint: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { state: "foreign-marker" };
      throw error;
    }
    if (
      BigInt(size) !== stat.size ||
      !sameFileState(stat, after) ||
      !sameFileState(after, currentMarker)
    )
      return { state: "foreign-marker" };
    const contents = bytes.subarray(0, size);
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(contents));
    } catch {
      return { state: "foreign-marker" };
    }
    if (
      !value ||
      typeof value !== "object" ||
      !("kind" in value) ||
      value.kind !== TASKSPACE_MARKER_KIND ||
      !("taskspaceId" in value) ||
      value.taskspaceId !== taskspaceId ||
      !("ownsDirectory" in value) ||
      value.ownsDirectory !== true
    )
      return { state: "foreign-marker" };
    const current = lstatSync(path, { bigint: true });
    if (
      current.isSymbolicLink() ||
      !current.isDirectory() ||
      current.dev !== directory.dev ||
      current.ino !== directory.ino
    )
      return { state: "unsafe-path" };
    return {
      state: "owned",
      identity: {
        dev: directory.dev.toString(),
        ino: directory.ino.toString(),
        markerHash: contentHash(contents),
      },
    };
  } finally {
    closeSync(fd);
  }
}

export type DirectoryObservation =
  | "invalid-intent"
  | "unsafe-path"
  | "unreadable"
  | "foreign-marker"
  | "different-directory"
  | "source-present"
  | "source-absent"
  | "source-only"
  | "target-only"
  | "intermediate-only"
  | "both-present"
  | "both-absent";

export function inspectTaskspaceDirectoryOperation(
  operation: LocalFileOperationEvidence,
  root: string,
): DirectoryObservation {
  if (
    operation.kind !== "taskspace.directory" ||
    operation.version !== 1 ||
    operation.pathKind !== "workspace_relative"
  )
    return "invalid-intent";
  try {
    const intent = JSON.parse(operation.intent);
    if (
      !intent ||
      typeof intent !== "object" ||
      Array.isArray(intent) ||
      !["move", "remove", "layout"].includes(intent.operation) ||
      !intent.before ||
      typeof intent.before !== "object" ||
      !intent.directory ||
      typeof intent.directory.dev !== "string" ||
      typeof intent.directory.ino !== "string" ||
      !/^[0-9]+$/.test(intent.directory.dev) ||
      !/^[0-9]+$/.test(intent.directory.ino) ||
      typeof intent.directory.markerHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(intent.directory.markerHash)
    )
      return "invalid-intent";
    if (
      intent.operation === "move" &&
      (typeof intent.name !== "string" ||
        taskspaceNameIssue(intent.name) ||
        typeof intent.targetPath !== "string" ||
        intent.targetPath !== join(dirname(operation.path), intent.name))
    )
      return "invalid-intent";
    if (intent.operation === "layout") {
      if (
        typeof intent.targetPath !== "string" ||
        taskspacePathIssue(intent.targetPath, "workspace_relative") ||
        JSON.stringify(intent.paths) !==
          JSON.stringify(
            taskspaceLayoutPaths(root, operation.path, intent.targetPath, operation.taskspaceId),
          )
      )
        return "invalid-intent";
      const fields = ["operation", "before", "directory", "targetPath", "paths"];
      if (
        Object.keys(intent).length !== fields.length ||
        fields.some((field) => !Object.hasOwn(intent, field))
      )
        return "invalid-intent";
      const states = (intent.paths as string[]).map((path) =>
        directoryEvidence(root, path, operation.taskspaceId),
      );
      if (states.some((evidence) => evidence.state === "unsafe-path")) return "unsafe-path";
      const matches = states.flatMap((evidence, index) =>
        evidence.state === "owned" &&
        evidence.identity.dev === intent.directory.dev &&
        evidence.identity.ino === intent.directory.ino &&
        evidence.identity.markerHash === intent.directory.markerHash
          ? [index]
          : [],
      );
      if (matches.length > 1) return "both-present";
      if (matches.length === 1) {
        const paths = intent.paths as string[];
        for (let index = 0; index < states.length; index++) {
          if (index === matches[0] || states[index].state === "absent") continue;
          if (states[index].state === "owned") return "different-directory";
          // Nested moves recreate unmarked ancestors to contain the destination.
          if (isStrictlyInside(resolve(root, paths[index]), resolve(root, paths[matches[0]]))) {
            try {
              lstatSync(join(root, paths[index], TASKSPACE_MARKER_FILE));
            } catch (error) {
              if (errorCode(error) === "ENOENT") continue;
              throw error;
            }
          }
          return "foreign-marker";
        }
        return matches[0] === 0
          ? "source-only"
          : matches[0] === states.length - 1
            ? "target-only"
            : "intermediate-only";
      }
      if (states.some((evidence) => evidence.state === "owned")) return "different-directory";
      if (states.some((evidence) => evidence.state === "foreign-marker")) return "foreign-marker";
      return "both-absent";
    }
    const fields =
      intent.operation === "move"
        ? ["operation", "before", "directory", "name", "targetPath"]
        : ["operation", "before", "directory"];
    if (
      Object.keys(intent).length !== fields.length ||
      fields.some((field) => !Object.hasOwn(intent, field))
    )
      return "invalid-intent";
    const states = [directoryEvidence(root, operation.path, operation.taskspaceId)];
    if (intent.operation === "move")
      states.push(directoryEvidence(root, intent.targetPath, operation.taskspaceId));
    for (const evidence of states) {
      if (evidence.state !== "owned" && evidence.state !== "absent") return evidence.state;
      if (
        evidence.state === "owned" &&
        (evidence.identity.dev !== intent.directory.dev ||
          evidence.identity.ino !== intent.directory.ino ||
          evidence.identity.markerHash !== intent.directory.markerHash)
      )
        return "different-directory";
    }
    const source = states[0].state === "owned";
    if (intent.operation === "remove") return source ? "source-present" : "source-absent";
    const target = states[1].state === "owned";
    return source
      ? target
        ? "both-present"
        : "source-only"
      : target
        ? "target-only"
        : "both-absent";
  } catch (error) {
    return error instanceof SyntaxError ? "invalid-intent" : "unreadable";
  }
}

export async function pendingTaskspaceDirectoryOperations(db: DB, root: string) {
  const pending = and(
    eq(localFileOperationTable.kind, "taskspace.directory"),
    eq(localFileOperationTable.state, "pending"),
  );
  const [row] = await db.select({ total: count() }).from(localFileOperationTable).where(pending);
  const rows = await db
    .select()
    .from(localFileOperationTable)
    .where(pending)
    .orderBy(localFileOperationTable.createdAt, localFileOperationTable.id)
    .limit(5);
  return {
    total: row?.total ?? 0,
    named: rows.map((operation) => ({
      id: operation.id,
      taskspaceId: operation.taskspaceId,
      observation: inspectTaskspaceDirectoryOperation(operation, root),
    })),
  };
}
