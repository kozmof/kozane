/** Journal namespace corrections to an existing taskspace marker. Never replay disk work. */
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DB, ReadTx, Tx } from "../../../db/database.js";
import { withReadTx } from "../../../db/database.js";
import { getTaskspace } from "../../../db/api/taskspace.js";
import { isPlainObject } from "../../plain-object.js";
import { TASKSPACE_MARKER_FILE, TASKSPACE_MARKER_KIND } from "../../taskspace-marker.js";
import { writeFileAtomic } from "../atomic-write.js";
import { readingOnlyAsync } from "../disk-unchanged.js";
import { sameFileState } from "../fs-paths.js";
import { contentHash } from "../local-file-operations.js";
import { storedLocation } from "../taskspace-path.js";
import { taskspaceFileOutcomeIssue } from "./file-outcome.js";
import { journalLocalOperation } from "./journal-operation.js";
import { oneAtATime } from "./queue.js";

function readMarker(path: string) {
  const directories: { path: string; stat: BigIntStats }[] = [];
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    directories.unshift({ path: parent, stat: lstatSync(parent, { bigint: true }) });
    if (dirname(parent) === parent) break;
  }
  const checkDirectories = () => {
    for (const original of directories) {
      const current = lstatSync(original.path, { bigint: true });
      if (
        !original.stat.isDirectory() ||
        original.stat.isSymbolicLink() ||
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== original.stat.dev ||
        current.ino !== original.stat.ino
      )
        throw Error("Taskspace marker directory changed or is unsafe");
    }
  };
  checkDirectories();
  const original = lstatSync(path, { bigint: true });
  if (!original.isFile() || original.isSymbolicLink() || original.size > 65536n)
    throw Error("Taskspace marker is not a bounded regular file");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const bytes = Buffer.alloc(65537);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, null);
      if (!count) break;
      size += count;
    }
    checkDirectories();
    if (
      size > 65536 ||
      BigInt(size) !== original.size ||
      !sameFileState(original, fstatSync(fd, { bigint: true })) ||
      !sameFileState(original, lstatSync(path, { bigint: true }))
    )
      throw Error("Taskspace marker changed while reading");
    return { bytes: bytes.subarray(0, size), stat: original, checkDirectories };
  } finally {
    closeSync(fd);
  }
}

export function rewriteTaskspaceMarkerNamespace(
  db: DB,
  root: string,
  dir: string,
  taskspaceId: string,
  namespaceId: string,
) {
  const directory = resolve(dir);
  return oneAtATime(taskspaceId, async () => {
    // The user may have attached the directory through a symlink. The record names the real file.
    const path = join(realpathSync(directory), TASKSPACE_MARKER_FILE);
    const attachment = storedLocation(root, directory);
    const requireAttachment = async (tx: ReadTx | Tx) => {
      const current = await getTaskspace({ db: tx, taskspaceId });
      if (
        !current ||
        current.namespaceId !== namespaceId ||
        current.path !== attachment.storedPath ||
        current.pathKind !== attachment.pathKind
      )
        throw Error("Taskspace marker attachment changed or is missing");
    };
    await withReadTx(db, requireAttachment);
    const original = readMarker(path);
    const marker: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(original.bytes),
    );
    if (
      !isPlainObject(marker) ||
      marker.kind !== TASKSPACE_MARKER_KIND ||
      marker.taskspaceId !== taskspaceId
    )
      throw Error("It is not this taskspace's marker");
    marker.namespaceId = namespaceId;
    const contents = JSON.stringify(marker, null, 2) + "\n";
    if (Buffer.byteLength(contents) > 65536) throw Error("Updated taskspace marker is too large");
    const location = storedLocation(root, path);
    const evidence = {
      kind: "taskspace.file" as const,
      version: 1,
      namespaceId,
      taskspaceId,
      path: location.storedPath,
      pathKind: location.pathKind,
      intent: JSON.stringify({
        operation: "rewrite-marker",
        requestedPath: TASKSPACE_MARKER_FILE,
        beforeHash: contentHash(original.bytes),
        contentHash: contentHash(contents),
      }),
    };
    return journalLocalOperation(
      db,
      evidence,
      async () => {
        await readingOnlyAsync(async () => {
          await withReadTx(db, requireAttachment);
          const current = readMarker(path);
          original.checkDirectories();
          if (!sameFileState(original.stat, current.stat) || !current.bytes.equals(original.bytes))
            throw Error("Taskspace marker changed before writing");
        });
        writeFileAtomic(path, contents);
      },
      () => undefined,
      requireAttachment,
      async (tx) => {
        await requireAttachment(tx);
        original.checkDirectories();
        const issue = await taskspaceFileOutcomeIssue(tx, root, evidence);
        if (issue !== null) throw Error(issue);
      },
    );
  });
}
