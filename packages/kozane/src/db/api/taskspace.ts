import { records } from "@kozane/core/database";
export const getAllTaskspaceLocalMetadata: typeof records.taskspace.getAllTaskspaceLocalMetadata =
  records.taskspace.getAllTaskspaceLocalMetadata;
export const getAllTaskspaces: typeof records.taskspace.getAllTaskspaces =
  records.taskspace.getAllTaskspaces;
export const getTaskspacesInNamespace: typeof records.taskspace.getTaskspacesInNamespace =
  records.taskspace.getTaskspacesInNamespace;
export const getTaskspaceInNamespace: typeof records.taskspace.getTaskspaceInNamespace =
  records.taskspace.getTaskspaceInNamespace;
export const addTaskspace: typeof records.taskspace.addTaskspace = records.taskspace.addTaskspace;
export const updateTaskspace: typeof records.taskspace.updateTaskspace =
  records.taskspace.updateTaskspace;
export const getTaskspace: typeof records.taskspace.getTaskspace = records.taskspace.getTaskspace;
export const deleteTaskspace: typeof records.taskspace.deleteTaskspace =
  records.taskspace.deleteTaskspace;
export const updateTaskspaceName: typeof records.taskspace.updateTaskspaceName =
  records.taskspace.updateTaskspaceName;
export const updateTaskspaceLocation: typeof records.taskspace.updateTaskspaceLocation =
  records.taskspace.updateTaskspaceLocation;
export const updateTaskspaceLocationInTx: typeof records.taskspace.updateTaskspaceLocationInTx =
  records.taskspace.updateTaskspaceLocationInTx;
