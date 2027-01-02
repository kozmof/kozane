import { prepareInput } from "./prepare-input.js";
import { withTx } from "../database.js";
import type { DB } from "../database.js";
import type { ServiceContext } from "./context.js";
import {
  createPreparedInTx,
  updateInTx,
  updatePositionsInTx,
  removeInTx,
  moveInTx,
  setLayerInTx,
  setPartitionInTx,
  setStackingInTx,
  removeOneInTx,
  squashInTx,
} from "./internal/cards.js";

export type {
  CardCreateInput,
  CardUpdateFields,
  CardUpdateInput,
  CardUpdatePositionsInput,
  CardRemoveInput,
  CardMoveInput,
  CardSetLayerInput,
  CardSetPartitionInput,
  CardSetStackingInput,
  CardSquashInput,
} from "./inputs.js";

/** Accepts untrusted input; CardCreateInput describes the valid caller shape. */
export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => createPreparedInTx(tx, context, namespaceId, prepared));
}

export async function setStacking(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => setStackingInTx(tx, context, namespaceId, prepared));
}

export async function update(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  cardId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => updateInTx(tx, context, namespaceId, cardId, prepared));
}

export async function removeOne(
  db: DB,
  _context: ServiceContext,
  namespaceId: string,
  cardId: string,
) {
  return withTx(db, (tx) => removeOneInTx(tx, _context, namespaceId, cardId));
}

export async function squash(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => squashInTx(tx, context, namespaceId, prepared));
}

export async function updatePositions(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => updatePositionsInTx(tx, context, namespaceId, prepared));
}

export async function setLayer(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => setLayerInTx(tx, context, namespaceId, prepared));
}

export async function remove(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => removeInTx(tx, context, namespaceId, prepared));
}

export async function move(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => moveInTx(tx, context, namespaceId, prepared));
}

export async function setPartition(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  const prepared = prepareInput(body);
  return withTx(db, (tx) => setPartitionInTx(tx, context, namespaceId, prepared));
}
