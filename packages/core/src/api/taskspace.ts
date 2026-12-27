/** Public record API. Shared transaction handlers are private. */
export {
  getAllTaskspaceLocalMetadata,
  getAllTaskspaces,
  getTaskspacesInNamespace,
  getTaskspaceInNamespace,
  addTaskspace,
  updateTaskspace,
  updateTaskspaceName,
  updateTaskspaceLocation,
  updateTaskspaceLocationInTx,
  getTaskspace,
  deleteTaskspace,
} from "./internal/taskspace.js";
