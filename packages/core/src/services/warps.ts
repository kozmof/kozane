export type { WarpCreateInput, WarpUpdateInput } from "./inputs.js";
import { withTx, type DB } from "../database.js";
import type { ServiceContext } from "./context.js";
import { prepareInput } from "./prepare-input.js";
import { createInTx, updateInTx, removeInTx } from "./internal/warps.js";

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
  warpId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => updateInTx(tx, context, namespaceId, warpId, prepared));
}

export async function remove(db: DB, context: ServiceContext, namespaceId: string, warpId: string) {
  return withTx(db, (tx) => removeInTx(tx, context, namespaceId, warpId));
}
