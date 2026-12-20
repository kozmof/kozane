import { warps as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { prepareWarpAction } from "../db/warp-actions.js";
export const createInTx: typeof service.createInTx = service.createInTx;
export const updateInTx: typeof service.updateInTx = service.updateInTx;
export const removeInTx: typeof service.removeInTx = service.removeInTx;
export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
): ReturnType<typeof service.create> {
  return (
    await prepareWarpAction({
      db,
      context,
      kind: "warps.create",
      input: { args: { namespaceId }, body },
    })()
  ).result;
}
export async function update(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  warpId: string,
  body: Record<string, unknown>,
): ReturnType<typeof service.update> {
  return (
    await prepareWarpAction({
      db,
      context,
      kind: "warps.update",
      input: { args: { namespaceId, warpId }, body },
    })()
  ).result;
}
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  warpId: string,
): ReturnType<typeof service.remove> {
  return (
    await prepareWarpAction({
      db,
      context,
      kind: "warps.remove",
      input: { args: { namespaceId, warpId } },
    })()
  ).result;
}
export type WarpCreateInput = service.WarpCreateInput;
export type WarpUpdateInput = service.WarpUpdateInput;
