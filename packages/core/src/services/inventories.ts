export type {
  InventoryCreateInput,
  InventoryUpdateInput,
  InventoryStowInput,
  InventoryTakeCardInput,
  InventoryTakeInput,
} from "./inputs.js";
import { withTx, type DB } from "../database.js";
import type { ServiceContext } from "./context.js";
import { prepareInput } from "./prepare-input.js";
import { createInTx, updateInTx, removeInTx, stowInTx, takeInTx } from "./internal/inventories.js";

export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => createInTx(tx, context, namespaceId, prepared));
}

export async function update(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  inventoryId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => updateInTx(tx, context, namespaceId, inventoryId, prepared));
}

export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  inventoryId: string,
) {
  return withTx(db, (tx) => removeInTx(tx, context, namespaceId, inventoryId));
}

export async function stow(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  inventoryId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => stowInTx(tx, context, namespaceId, inventoryId, prepared));
}

export async function take(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => takeInTx(tx, context, namespaceId, prepared));
}
