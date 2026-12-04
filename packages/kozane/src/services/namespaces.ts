import { namespaces as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { prepareNamespaceAction, type NamespaceActionRecording } from "../db/namespace-actions.js";

export async function create(
  db: DB,
  context: ServiceContext,
  body: Record<string, unknown>,
  recording?: NamespaceActionRecording,
): ReturnType<typeof service.create> {
  return (
    await prepareNamespaceAction({
      db,
      context,
      kind: "namespaces.create",
      input: { args: {}, body },
      recording,
    })()
  ).result;
}
export const list: typeof service.list = service.list;
export const get: typeof service.get = service.get;
export const remove: typeof service.remove = service.remove;
export const setDefault: typeof service.setDefault = service.setDefault;
export type NamespaceCreateInput = service.NamespaceCreateInput;
export const createInTx = service.createInTx;
export const rename = service.rename;
export const renameInTx = service.renameInTx;
export const removeInTx = service.removeInTx;
export const setDefaultInTx = service.setDefaultInTx;
