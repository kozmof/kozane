import { inventories as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { prepareInventoryAction, type InventoryActionRecording } from "../db/inventory-actions.js";
export const createInTx: typeof service.createInTx = service.createInTx;
export const updateInTx: typeof service.updateInTx = service.updateInTx;
export const removeInTx: typeof service.removeInTx = service.removeInTx;
export const stowInTx: typeof service.stowInTx = service.stowInTx;
export const takeInTx: typeof service.takeInTx = service.takeInTx;
export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: InventoryActionRecording,
): ReturnType<typeof service.create> {
  return (
    await prepareInventoryAction({
      db,
      context,
      kind: "inventories.create",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export async function update(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  inventoryId: string,
  body: Record<string, unknown>,
  recording?: InventoryActionRecording,
): ReturnType<typeof service.update> {
  return (
    await prepareInventoryAction({
      db,
      context,
      kind: "inventories.update",
      input: { args: { namespaceId, inventoryId }, body },
      recording,
    })()
  ).result;
}
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  inventoryId: string,
  recording?: InventoryActionRecording,
): ReturnType<typeof service.remove> {
  return (
    await prepareInventoryAction({
      db,
      context,
      kind: "inventories.remove",
      input: { args: { namespaceId, inventoryId } },
      recording,
    })()
  ).result;
}
export async function stow(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  inventoryId: string,
  body: Record<string, unknown>,
  recording?: InventoryActionRecording,
): ReturnType<typeof service.stow> {
  return (
    await prepareInventoryAction({
      db,
      context,
      kind: "inventories.stow",
      input: { args: { namespaceId, inventoryId }, body },
      recording,
    })()
  ).result;
}
export async function take(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: InventoryActionRecording,
): ReturnType<typeof service.take> {
  return (
    await prepareInventoryAction({
      db,
      context,
      kind: "inventories.take",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export const repairInTx: typeof service.repairInTx = service.repairInTx;
export const repair: typeof service.repair = service.repair;
export type InventoryCreateInput = service.InventoryCreateInput;
export type InventoryUpdateInput = service.InventoryUpdateInput;
export type InventoryStowInput = service.InventoryStowInput;
export type InventoryTakeCardInput = service.InventoryTakeCardInput;
export type InventoryTakeInput = service.InventoryTakeInput;
