export type { NamespaceCreateInput } from "./inputs.js";
import { withTx, type DB } from "../database.js";
import type { ServiceContext } from "./context.js";
import { prepareInput } from "./prepare-input.js";
import { getAllNamespaces, getNamespace } from "../api/namespace.js";
import { NotFoundError } from "./errors.js";
import { createInTx, renameInTx, removeInTx, setDefaultInTx } from "./internal/namespaces.js";

export async function create(db: DB, context: ServiceContext, input: Record<string, unknown>) {
  const prepared = prepareInput(input);
  return withTx(db, (tx) => createInTx(tx, context, prepared));
}

export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  input: Record<string, unknown>,
) {
  const prepared = prepareInput(input);
  return withTx(db, (tx) => renameInTx(tx, context, namespaceId, prepared));
}

export async function list(db: DB, _context: ServiceContext) {
  return getAllNamespaces({ db });
}

export async function get(db: DB, _context: ServiceContext, namespaceId: string) {
  const row = await getNamespace({ db, namespaceId });
  if (!row) throw new NotFoundError("Namespace");
  return row;
}

export async function remove(db: DB, context: ServiceContext, namespaceId: string) {
  return withTx(db, (tx) => removeInTx(tx, context, namespaceId));
}

export async function setDefault(db: DB, context: ServiceContext, namespaceId: string) {
  return withTx(db, (tx) => setDefaultInTx(tx, context, namespaceId));
}
