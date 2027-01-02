export type { LayerCreateInput, LayerRenameInput, LayerReorderInput } from "./inputs.js";
import { withTx, type DB } from "../database.js";
import type { ServiceContext } from "./context.js";
import { prepareInput } from "./prepare-input.js";
import { createInTx, renameInTx, removeInTx, reorderInTx } from "./internal/layers.js";

export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  layerId: string,
) {
  return withTx(db, (tx) => removeInTx(tx, context, namespaceId, layerId));
}

export async function reorder(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => reorderInTx(tx, context, namespaceId, prepared));
}

export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => createInTx(tx, context, namespaceId, prepared));
}

export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  layerId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => renameInTx(tx, context, namespaceId, layerId, prepared));
}
