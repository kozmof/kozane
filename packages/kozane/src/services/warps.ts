import { warps as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { prepareWarpAction, type WarpActionRecording } from "../db/warp-actions.js";
export const createInTx: typeof service.createInTx = service.createInTx;
export const updateInTx: typeof service.updateInTx = service.updateInTx;
export const removeInTx: typeof service.removeInTx = service.removeInTx;
export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: WarpActionRecording,
): ReturnType<typeof service.create> {
  return (
    await prepareWarpAction({
      db,
      context,
      kind: "warps.create",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export async function update(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  warpId: string,
  body: Record<string, unknown>,
  recording?: WarpActionRecording,
): ReturnType<typeof service.update> {
  return (
    await prepareWarpAction({
      db,
      context,
      kind: "warps.update",
      input: { args: { namespaceId, warpId }, body },
      recording,
    })()
  ).result;
}
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  warpId: string,
  recording?: WarpActionRecording,
): ReturnType<typeof service.remove> {
  return (
    await prepareWarpAction({
      db,
      context,
      kind: "warps.remove",
      input: { args: { namespaceId, warpId } },
      recording,
    })()
  ).result;
}
export type WarpCreateInput = service.WarpCreateInput;
export type WarpUpdateInput = service.WarpUpdateInput;
