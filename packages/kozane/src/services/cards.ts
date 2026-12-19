import {
  prepareCardDeletionAction,
  type CardDeletionActionRecording,
  type CardDeletionLocalWork,
} from "../db/card-deletion-actions.js";
import { cards as service } from "@kozane/core/services";
import type { DB, ServiceContext } from "../db/database.js";
import {
  prepareCardPlacementAction,
  type CardPlacementActionRecording,
} from "../db/card-placement-actions.js";
import {
  prepareCardSquashAction,
  type CardSquashActionRecording,
} from "../db/card-squash-actions.js";
import {
  prepareCardCreationAction,
  type CardCreationActionRecording,
} from "../db/card-creation-actions.js";
import {
  prepareCardUpdateAction,
  type CardUpdateActionRecording,
} from "../db/card-update-actions.js";
import { completeImageUploadsInTx } from "../db/api/image-upload.js";
export const createInTx: typeof service.createInTx = async (tx, ...args) => {
  const result = await service.createInTx(tx, ...args);
  await completeImageUploadsInTx(tx);
  return result;
};
export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: CardCreationActionRecording,
): ReturnType<typeof service.create> {
  return (
    await prepareCardCreationAction({
      db,
      context,
      kind: "cards.create",
      input: { args: { namespaceId }, body },
      recording,
      completeLocal: completeImageUploadsInTx,
    })()
  ).result;
}
export const updatePositionsInTx: typeof service.updatePositionsInTx = service.updatePositionsInTx;
export const removeInTx: typeof service.removeInTx = service.removeInTx;
export const moveInTx: typeof service.moveInTx = service.moveInTx;
export const setLayerInTx: typeof service.setLayerInTx = service.setLayerInTx;
export const setPartitionInTx: typeof service.setPartitionInTx = service.setPartitionInTx;
export async function setStacking(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: CardPlacementActionRecording,
): ReturnType<typeof service.setStacking> {
  return (
    await prepareCardPlacementAction({
      db,
      context,
      kind: "cards.setStacking",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export const updateInTx: typeof service.updateInTx = async (tx, ...args) => {
  const result = await service.updateInTx(tx, ...args);
  await completeImageUploadsInTx(tx);
  return result;
};
export async function update(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  cardId: string,
  body: Record<string, unknown>,
  recording?: CardUpdateActionRecording,
): ReturnType<typeof service.update> {
  return (
    await prepareCardUpdateAction({
      db,
      context,
      kind: "cards.update",
      input: { args: { namespaceId, cardId }, body },
      recording,
      completeLocal: completeImageUploadsInTx,
    })()
  ).result;
}
export async function removeOne(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  cardId: string,
  recording?: CardDeletionActionRecording,
  local?: CardDeletionLocalWork,
): ReturnType<typeof service.removeOne> {
  return (
    await prepareCardDeletionAction({
      db,
      context,
      kind: "cards.removeOne",
      input: { args: { namespaceId, cardId } },
      recording,
      local,
    })()
  ).result;
}
export async function squash(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: CardSquashActionRecording,
): ReturnType<typeof service.squash> {
  return (
    await prepareCardSquashAction({
      db,
      context,
      kind: "cards.squash",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export async function updatePositions(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: CardPlacementActionRecording,
): ReturnType<typeof service.updatePositions> {
  return (
    await prepareCardPlacementAction({
      db,
      context,
      kind: "cards.updatePositions",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export async function setLayer(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: CardPlacementActionRecording,
): ReturnType<typeof service.setLayer> {
  return (
    await prepareCardPlacementAction({
      db,
      context,
      kind: "cards.setLayer",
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
  recording?: CardDeletionActionRecording,
  local?: CardDeletionLocalWork,
): ReturnType<typeof service.remove> {
  return (
    await prepareCardDeletionAction({
      db,
      context,
      kind: "cards.remove",
      input: { args: { namespaceId }, body },
      recording,
      local,
    })()
  ).result;
}
export async function move(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: CardPlacementActionRecording,
): ReturnType<typeof service.move> {
  return (
    await prepareCardPlacementAction({
      db,
      context,
      kind: "cards.move",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export async function setPartition(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  recording?: CardPlacementActionRecording,
): ReturnType<typeof service.setPartition> {
  return (
    await prepareCardPlacementAction({
      db,
      context,
      kind: "cards.setPartition",
      input: { args: { namespaceId }, body },
      recording,
    })()
  ).result;
}
export type CardCreateInput = service.CardCreateInput;
export type CardUpdateFields = service.CardUpdateFields;
export type CardUpdateInput = service.CardUpdateInput;
export type CardUpdatePositionsInput = service.CardUpdatePositionsInput;
export type CardRemoveInput = service.CardRemoveInput;
export type CardMoveInput = service.CardMoveInput;
export type CardSetLayerInput = service.CardSetLayerInput;
export type CardSetPartitionInput = service.CardSetPartitionInput;
export type CardSetStackingInput = service.CardSetStackingInput;
export type CardSquashInput = service.CardSquashInput;

export const removeOneInTx = service.removeOneInTx;
export const setStackingInTx = service.setStackingInTx;
export const squashInTx = service.squashInTx;
