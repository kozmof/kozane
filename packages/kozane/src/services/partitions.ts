import { partitions as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { preparePartitionAction, type PartitionActionRecording } from "../db/partition-actions.js";

export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: PartitionActionRecording,
): ReturnType<typeof service.create> {
  return (
    await preparePartitionAction({
      db,
      context,
      kind: "partitions.create",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  partitionId: string,
  body: Record<string, unknown>,
  recording?: PartitionActionRecording,
): ReturnType<typeof service.rename> {
  return (
    await preparePartitionAction({
      db,
      context,
      kind: "partitions.rename",
      input: { args: { namespaceId, partitionId }, body },
      recording,
    })()
  ).result;
}
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  partitionId: string,
  recording?: PartitionActionRecording,
): ReturnType<typeof service.remove> {
  return (
    await preparePartitionAction({
      db,
      context,
      kind: "partitions.remove",
      input: { args: { namespaceId, partitionId } },
      recording,
    })()
  ).result;
}
export type PartitionCreateInput = service.PartitionCreateInput;
export type PartitionRenameInput = service.PartitionRenameInput;
export const createInTx: typeof service.createInTx = service.createInTx;
export const renameInTx: typeof service.renameInTx = service.renameInTx;
export const removeInTx = service.removeInTx;
