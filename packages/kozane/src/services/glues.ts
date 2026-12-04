import { glues as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { prepareGlueAction, type GlueActionRecording } from "../db/glue-actions.js";
export const createInTx: typeof service.createInTx = service.createInTx;
export const removeInTx: typeof service.removeInTx = service.removeInTx;
export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: GlueActionRecording,
): ReturnType<typeof service.create> {
  return (
    await prepareGlueAction({
      db,
      context,
      kind: "glues.create",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: GlueActionRecording,
): ReturnType<typeof service.remove> {
  return (
    await prepareGlueAction({
      db,
      context,
      kind: "glues.remove",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export type GlueCreateInput = service.GlueCreateInput;
export type GlueRemoveInput = service.GlueRemoveInput;
