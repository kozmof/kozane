import { prepareTaskspaceRemovalAction } from "../../../db/taskspace-removal-action.js";
import { createServiceContext } from "../../../db/database.js";
import type { DB } from "../../../db/database.js";
import { TaskspaceServiceError } from "./errors.js";
import { getAllNamespaces, getNamespace } from "../../../db/api/namespace.js";
import { getTaskspacePlacementConfig, getWorkspaceRoot } from "../../../db/internal/config.js";
import type { PathKind } from "../../constants.js";
import { taskspacePathIssue } from "../taskspace-path.js";
import {
  holdsOtherTaskspaces,
  isManagedTaskspaceDirectory,
  removeTaskspaceDirectory,
  directoryRemovalError,
  taskspaceDirectoryClaim,
  type DirectoryClaim,
} from "../taskspace-directory.js";
import type { TaskspaceDirectoryOutcome } from "../../types.js";
import { rethrowFilesError } from "./base-dir.js";
import { oneAtATime } from "./queue.js";
import { journalTaskspaceDirectoryChange } from "./directory-operation.js";
import { LocalOperationError } from "./journal-operation.js";
import { readDirectoryTaskspace } from "./directory-state.js";
import { readTaskspaceAttachments } from "./attachment.js";
/** The taskspace visible on this board, or 404. */
async function visibleTaskspace(locals: { db: DB }, namespaceId: string, taskspaceId: string) {
  const { db } = locals;
  if (!(await getNamespace({ db, namespaceId })))
    throw new TaskspaceServiceError(404, "Namespace not found");
  const taskspace = await readDirectoryTaskspace(db, taskspaceId, namespaceId);
  if (!taskspace) throw new TaskspaceServiceError(404, "Taskspace not found");
  return taskspace;
}
type TaskspaceRow = {
  id: string;
  path: string | null;
  pathKind: PathKind;
};
/**
 * Where the browser may change this taskspace's directory on disk, with who owns what is
 * there, or null when the path is not where Kozane creates taskspaces.
 */
async function managedDirectory(db: DB, taskspace: TaskspaceRow) {
  const { path: storedPath, pathKind } = taskspace;
  if (!storedPath || taskspacePathIssue(storedPath, pathKind)) return null;
  const root = getWorkspaceRoot();
  if (!root)
    throw new TaskspaceServiceError(503, "No Kozane workspace found. Run 'kozane init' first.");
  // Kozane only manages directories it stored relative to the workspace.
  if (pathKind !== "workspace_relative") return null;
  // Read the same settings create uses, so a directory Kozane just made is always managed.
  // An invalid config manages nothing, so deletion keeps the directory.
  const placement = getTaskspacePlacementConfig(root);
  if (!placement.ok) return null;
  // Loaded only here, after the cheap checks above have passed.
  const namespaces = await getAllNamespaces({ db });
  const managed = isManagedTaskspaceDirectory({
    workspaceRoot: root,
    storedPath,
    pathKind,
    placement: placement.value,
    namespaces,
  });
  if (!managed) return null;
  // Another taskspace inside this directory would move or be deleted with it, so leave the
  // directory alone when deleting its shared taskspace.
  if (holdsOtherTaskspaces(root, taskspace, await readTaskspaceAttachments(db))) return null;
  const target = { workspaceRoot: root, storedPath, taskspaceId: taskspace.id };
  let claim: DirectoryClaim;
  try {
    claim = taskspaceDirectoryClaim(target);
  } catch (e) {
    rethrowFilesError(e, "Failed to read taskspace directory");
  }
  return { ...target, claim };
}
type TaskspaceParams = {
  namespaceId: string;
  taskspaceId: string;
};
async function recheckManagedDirectory(
  db: DB,
  taskspace: TaskspaceRow,
  expected: { workspaceRoot: string; storedPath: string },
) {
  const current = await managedDirectory(db, taskspace);
  if (
    !current ||
    current.claim !== "owned" ||
    current.workspaceRoot !== expected.workspaceRoot ||
    current.storedPath !== expected.storedPath
  )
    throw new TaskspaceServiceError(409, "Taskspace directory changed before the operation");
}
function rethrowDirectoryChange(error: unknown, whatFailed: string): never {
  if (error instanceof LocalOperationError) {
    if (error.phase === "confirm")
      throw new TaskspaceServiceError(
        500,
        "Directory change needs recovery. Run 'kozane doctor' before repeating it.",
      );
    if (error.cause instanceof TaskspaceServiceError) throw error.cause;
    rethrowFilesError(error.cause, whatFailed);
  }
  if (error instanceof TaskspaceServiceError) throw error;
  rethrowFilesError(error, whatFailed);
}
async function remove(locals: { db: DB }, params: TaskspaceParams) {
  const { db } = locals;
  const taskspace = await visibleTaskspace(locals, params.namespaceId, params.taskspaceId);
  const managed = await managedDirectory(db, taskspace);
  let directory: TaskspaceDirectoryOutcome = "kept";
  if (managed?.claim === "missing") directory = "missing";
  else if (managed?.claim === "foreign") {
    rethrowFilesError(directoryRemovalError(taskspace.id), "Failed to delete taskspace directory");
  } else if (managed?.claim === "owned") {
    try {
      return await journalTaskspaceDirectoryChange(
        {
          db,
          namespaceId: params.namespaceId,
          root: managed.workspaceRoot,
          original: taskspace,
          request: { operation: "remove" },
          sharedRemoval: true,
          recheck: () => recheckManagedDirectory(db, taskspace, managed),
        },
        () => removeTaskspaceDirectory(managed),
        async (_tx, outcome) => ({ ok: true, directory: outcome }),
      );
    } catch (error) {
      rethrowDirectoryChange(error, "Failed to delete taskspace directory");
    }
  }
  await prepareTaskspaceRemovalAction({
    db,
    context: createServiceContext(),
    namespaceId: params.namespaceId,
    taskspaceId: taskspace.id,
    expected: {
      namespaceId: taskspace.namespaceId,
      scopeId: taskspace.scopeId,
      name: taskspace.name,
      path: taskspace.path,
      pathKind: taskspace.pathKind,
    },
  })();
  return { ok: true, directory };
}
export function removeTaskspace(
  locals: {
    db: DB;
  },
  params: TaskspaceParams,
) {
  const { db } = locals;
  const { namespaceId, taskspaceId } = params;
  return oneAtATime(taskspaceId, () => remove({ db }, { namespaceId, taskspaceId }));
}
