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
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  recording?: NamespaceActionRecording,
): ReturnType<typeof service.remove> {
  return (
    await prepareNamespaceAction({
      db,
      context,
      kind: "namespaces.remove",
      input: { args: { namespaceId } },
      recording,
    })()
  ).result;
}
export async function setDefault(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  recording?: NamespaceActionRecording,
): ReturnType<typeof service.setDefault> {
  return (
    await prepareNamespaceAction({
      db,
      context,
      kind: "namespaces.setDefault",
      input: { args: { namespaceId } },
      recording,
    })()
  ).result;
}
export type NamespaceCreateInput = service.NamespaceCreateInput;
export const createInTx = service.createInTx;
export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: NamespaceActionRecording,
): ReturnType<typeof service.rename> {
  return (
    await prepareNamespaceAction({
      db,
      context,
      kind: "namespaces.rename",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export const renameInTx = service.renameInTx;
export const removeInTx = service.removeInTx;
export const setDefaultInTx = service.setDefaultInTx;
