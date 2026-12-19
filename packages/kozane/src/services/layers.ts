import { layers as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { prepareLayerAction, type LayerActionRecording } from "../db/layer-actions.js";

export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: LayerActionRecording,
): ReturnType<typeof service.create> {
  return (
    await prepareLayerAction({
      db,
      context,
      kind: "layers.create",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  layerId: string,
  body: Record<string, unknown>,
  recording?: LayerActionRecording,
): ReturnType<typeof service.rename> {
  return (
    await prepareLayerAction({
      db,
      context,
      kind: "layers.rename",
      input: { args: { namespaceId, layerId }, body },
      recording,
    })()
  ).result;
}
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  layerId: string,
  recording?: LayerActionRecording,
): ReturnType<typeof service.remove> {
  return (
    await prepareLayerAction({
      db,
      context,
      kind: "layers.remove",
      input: { args: { namespaceId, layerId } },
      recording,
    })()
  ).result;
}
export const reorderInTx: typeof service.reorderInTx = service.reorderInTx;
export async function reorder(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: LayerActionRecording,
): ReturnType<typeof service.reorder> {
  return (
    await prepareLayerAction({
      db,
      context,
      kind: "layers.reorder",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export type LayerCreateInput = service.LayerCreateInput;
export type LayerRenameInput = service.LayerRenameInput;
export type LayerReorderInput = service.LayerReorderInput;

export const createInTx: typeof service.createInTx = service.createInTx;
export const renameInTx: typeof service.renameInTx = service.renameInTx;
export const removeInTx = service.removeInTx;
