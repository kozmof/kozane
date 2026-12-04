import { scopes as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import { prepareScopeAction, type ScopeActionRecording } from "../db/scope-actions.js";

export async function create(
  db: DB,
  context: ServiceContext,
  body: Record<string, unknown>,
  recording?: ScopeActionRecording,
): ReturnType<typeof service.create> {
  return (
    await prepareScopeAction({
      db,
      context,
      kind: "scopes.create",
      // Version 3 retains this unused routing field for global scope creation.
      input: { args: { namespaceId: "" }, body },
      recording,
    })()
  ).result;
}
export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
  recording?: ScopeActionRecording,
): ReturnType<typeof service.rename> {
  return (
    await prepareScopeAction({
      db,
      context,
      kind: "scopes.rename",
      input: { args: { namespaceId, scopeId }, body },
      recording,
    })()
  ).result;
}
export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  recording?: ScopeActionRecording,
): ReturnType<typeof service.remove> {
  return (
    await prepareScopeAction({
      db,
      context,
      kind: "scopes.remove",
      input: { args: { namespaceId, scopeId } },
      recording,
    })()
  ).result;
}
export const addMembersInTx: typeof service.addMembersInTx = service.addMembersInTx;
export const removeMembersInTx: typeof service.removeMembersInTx = service.removeMembersInTx;
export async function createArea(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
  recording?: ScopeActionRecording,
): ReturnType<typeof service.createArea> {
  return (
    await prepareScopeAction({
      db,
      context,
      kind: "scopes.createArea",
      input: { args: { namespaceId, scopeId }, body },
      recording,
    })()
  ).result;
}
export async function updateArea(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  areaId: string,
  body: Record<string, unknown>,
  recording?: ScopeActionRecording,
): ReturnType<typeof service.updateArea> {
  return (
    await prepareScopeAction({
      db,
      context,
      kind: "scopes.updateArea",
      input: { args: { namespaceId, scopeId, areaId }, body },
      recording,
    })()
  ).result;
}
export async function removeArea(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  areaId: string,
  recording?: ScopeActionRecording,
): ReturnType<typeof service.removeArea> {
  return (
    await prepareScopeAction({
      db,
      context,
      kind: "scopes.removeArea",
      input: { args: { namespaceId, scopeId, areaId } },
      recording,
    })()
  ).result;
}
export async function addMembers(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
  recording?: ScopeActionRecording,
): ReturnType<typeof service.addMembers> {
  return (
    await prepareScopeAction({
      db,
      context,
      kind: "scopes.addMembers",
      input: { args: { namespaceId, scopeId }, body },
      recording,
    })()
  ).result;
}
export async function removeMembers(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
  recording?: ScopeActionRecording,
): ReturnType<typeof service.removeMembers> {
  return (
    await prepareScopeAction({
      db,
      context,
      kind: "scopes.removeMembers",
      input: { args: { namespaceId, scopeId }, body },
      recording,
    })()
  ).result;
}
export const removeWorkspaceInTx: typeof service.removeWorkspaceInTx = service.removeWorkspaceInTx;
export const removeWorkspace: typeof service.removeWorkspace = service.removeWorkspace;
export type ScopeCreateInput = service.ScopeCreateInput;
export type ScopeRenameInput = service.ScopeRenameInput;
export type ScopeAddMembersInput = service.ScopeAddMembersInput;
export type ScopeRemoveMembersInput = service.ScopeRemoveMembersInput;
export type ScopeCreateAreaInput = service.ScopeCreateAreaInput;
export type ScopeUpdateAreaInput = service.ScopeUpdateAreaInput;

export const createInTx: typeof service.createInTx = service.createInTx;
export const renameInTx: typeof service.renameInTx = service.renameInTx;
export const createAreaInTx: typeof service.createAreaInTx = service.createAreaInTx;
export const updateAreaInTx: typeof service.updateAreaInTx = service.updateAreaInTx;
export const removeAreaInTx: typeof service.removeAreaInTx = service.removeAreaInTx;
export const removeInTx = service.removeInTx;
