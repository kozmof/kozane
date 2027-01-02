export type {
  ScopeCreateInput,
  ScopeRenameInput,
  ScopeAddMembersInput,
  ScopeRemoveMembersInput,
  ScopeCreateAreaInput,
  ScopeUpdateAreaInput,
} from "./inputs.js";
import { withTx, type DB } from "../database.js";
import type { ServiceContext } from "./context.js";
import { prepareInput } from "./prepare-input.js";
import {
  createInTx,
  renameInTx,
  removeInTx,
  addMembersInTx,
  removeMembersInTx,
  createAreaInTx,
  updateAreaInTx,
  removeAreaInTx,
  removeWorkspaceInTx,
} from "./internal/scopes.js";

export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
) {
  return withTx(db, (tx) => removeInTx(tx, context, namespaceId, scopeId));
}

export async function addMembers(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => addMembersInTx(tx, context, namespaceId, scopeId, prepared));
}

export async function removeMembers(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => removeMembersInTx(tx, context, namespaceId, scopeId, prepared));
}

export async function removeWorkspace(db: DB, context: ServiceContext, scopeId: string) {
  return withTx(db, (tx) => removeWorkspaceInTx(tx, context, scopeId));
}

export async function create(db: DB, context: ServiceContext, body: Record<string, unknown>) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => createInTx(tx, context, prepared));
}

export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => renameInTx(tx, context, namespaceId, scopeId, prepared));
}

export async function createArea(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => createAreaInTx(tx, context, namespaceId, scopeId, prepared));
}

export async function updateArea(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  areaId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => updateAreaInTx(tx, context, namespaceId, scopeId, areaId, prepared));
}

export async function removeArea(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  areaId: string,
) {
  return withTx(db, (tx) => removeAreaInTx(tx, context, namespaceId, scopeId, areaId));
}
