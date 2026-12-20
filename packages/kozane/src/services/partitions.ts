import { partitions as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { preparePartitionAction } from "../db/partition-actions.js";

export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
): ReturnType<typeof service.create> {
  return (
    await preparePartitionAction({
      db,
      context,
      kind: "partitions.create",
      input: { args: { namespaceId }, body },
    })()
  ).result;
}
export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  partitionId: string,
  body: Record<string, unknown>,
): ReturnType<typeof service.rename> {
  return (
    await preparePartitionAction({
      db,
      context,
      kind: "partitions.rename",
      input: { args: { namespaceId, partitionId }, body },
    })()
  ).result;
}
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  partitionId: string,
): ReturnType<typeof service.remove> {
  return (
    await preparePartitionAction({
      db,
      context,
      kind: "partitions.remove",
      input: { args: { namespaceId, partitionId } },
    })()
  ).result;
}
export type PartitionCreateInput = service.PartitionCreateInput;
export type PartitionRenameInput = service.PartitionRenameInput;
export const createInTx: typeof service.createInTx = service.createInTx;
export const renameInTx: typeof service.renameInTx = service.renameInTx;
export const removeInTx = service.removeInTx;
