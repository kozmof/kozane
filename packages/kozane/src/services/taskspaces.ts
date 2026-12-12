import { taskspaces as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { prepareTaskspaceAction, type TaskspaceActionRecording } from "../db/taskspace-actions.js";
export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: TaskspaceActionRecording,
): ReturnType<typeof service.create> {
  return (
    await prepareTaskspaceAction({
      db,
      context,
      kind: "taskspaces.create",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export const createInTx: typeof service.createInTx = service.createInTx;
export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  taskspaceId: string,
  body: Record<string, unknown>,
  recording?: TaskspaceActionRecording,
): ReturnType<typeof service.rename> {
  return (
    await prepareTaskspaceAction({
      db,
      context,
      kind: "taskspaces.rename",
      input: { args: { namespaceId, taskspaceId }, body },
      recording,
    })()
  ).result;
}
export const renameInTx: typeof service.renameInTx = service.renameInTx;
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  taskspaceId: string,
  recording?: TaskspaceActionRecording,
): ReturnType<typeof service.remove> {
  return (
    await prepareTaskspaceAction({
      db,
      context,
      kind: "taskspaces.remove",
      input: { args: { namespaceId, taskspaceId } },
      recording,
    })()
  ).result;
}
export const removeInTx: typeof service.removeInTx = service.removeInTx;
