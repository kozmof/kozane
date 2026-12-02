import { withImageDeletion } from "../../../lib/server/image-assets.js";
import { completeImageUploadsInTx } from "../../../db/api/image-upload.js";
import { removeInTx } from "../../../services/cards.js";
import { createServiceContext } from "../../../services/context.js";
import { ValidationError } from "../../../services/errors.js";
/** Card edits: text, position, layer, partition, namespace, and deletion. */
import { runWorkspaceCommand } from "../../lib/workspace-command.js";
import { shortId } from "../../lib/short-id.js";
import { resolveCardGroup } from "../../lib/card-refs.js";
import { canvasBoundsForRoot } from "../../../lib/server/canvas.js";
import { contentMaxForRoot } from "../../../lib/server/content-limit.js";
import { moveCardsWithActions } from "../../lib/card-namespace-action.js";
import { assignCardsWithActions } from "../../lib/card-assignment-action.js";
import { editCardWithActions, moveCardWithActions } from "../../lib/card-change-action.js";
import { type CardMoveOptions } from "./options.js";

/**
 * Move a card to another layer in its namespace. Resolve the layer using the card's
 * namespace, regardless of `--namespace`.
 */
export async function cardSetLayer(requestedCardId: string, requestedLayer: string): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const context = createServiceContext({
      contentMax: contentMaxForRoot(root),
      ...canvasBoundsForRoot(root),
    });
    const { allIds, cardIds, targetName } = await assignCardsWithActions({
      db,
      context,
      operation: "layer",
      cards: [requestedCardId],
      target: requestedLayer,
    });
    console.log("Card moved to another layer.");
    console.log(`  id   : ${shortId(cardIds[0], allIds)}`);
    console.log(`  layer: ${targetName}`);
  });
}

export async function cardMove(requestedCardId: string, { x, y }: CardMoveOptions): Promise<void> {
  if (x === undefined && y === undefined) throw new Error("card move requires --x or --y.");
  await runWorkspaceCommand(async ({ db, root }) => {
    const context = createServiceContext({
      contentMax: contentMaxForRoot(root),
      ...canvasBoundsForRoot(root),
    });
    const { allIds, cardId, position } = await moveCardWithActions({
      db,
      context,
      card: requestedCardId,
      x,
      y,
    });
    console.log("Card moved.");
    console.log(`  id: ${shortId(cardId, allIds)}`);
    console.log(`  position: (${position.posX}, ${position.posY})`);
  });
}

export async function cardEdit(requestedCardId: string, rawContent: string): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const context = createServiceContext({
      contentMax: contentMaxForRoot(root),
      ...canvasBoundsForRoot(root),
    });
    const { allIds, cardId, updated } = await editCardWithActions({
      db,
      context,
      card: requestedCardId,
      content: rawContent,
      completeLocal: completeImageUploadsInTx,
    });
    console.log("Card updated.");
    console.log(`  id: ${shortId(cardId, allIds)}`);
    if (updated.inventory)
      console.log(`  moved to inventory slot ${updated.inventory.slot} to fit its text`);
  });
}

export async function cardDelete(requestedIds: string[]): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const context = createServiceContext({
      contentMax: contentMaxForRoot(root),
      ...canvasBoundsForRoot(root),
    });
    const { allIds, cardIds } = await withImageDeletion(root, db, async (tx, capture) => {
      const { allIds, cardIds, namespaceId } = await resolveCardGroup(tx, requestedIds);
      await capture({ namespaceId, cardIds });
      try {
        await removeInTx(tx, context, namespaceId, { cardIds });
      } catch (error) {
        if (error instanceof ValidationError)
          throw new Error("Cards must belong to the same namespace.", { cause: error });
        throw error;
      }
      return { allIds, cardIds };
    });
    console.log(`${cardIds.length} ${cardIds.length === 1 ? "card" : "cards"} deleted.`);
    for (const cardId of cardIds) console.log(`  card: ${shortId(cardId, allIds)}`);
  });
}

export async function cardSetPartition(
  requestedPartitionId: string,
  requestedCardIds: string[],
): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const context = createServiceContext({
      contentMax: contentMaxForRoot(root),
      ...canvasBoundsForRoot(root),
    });
    const { cardIds, targetIds, targetId } = await assignCardsWithActions({
      db,
      context,
      operation: "partition",
      cards: requestedCardIds,
      target: requestedPartitionId,
    });
    console.log(`${cardIds.length} ${cardIds.length === 1 ? "card" : "cards"} moved to partition.`);
    console.log(`  partition: ${shortId(targetId, targetIds)}`);
  });
}

export async function cardSetNamespace(
  requestedNamespaceId: string,
  requestedCardIds: string[],
): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const context = createServiceContext({
      contentMax: contentMaxForRoot(root),
      ...canvasBoundsForRoot(root),
    });
    const { cardIds, namespaceIds, targetNamespaceId } = await moveCardsWithActions({
      db,
      context,
      cards: requestedCardIds,
      target: requestedNamespaceId,
    });
    console.log(`${cardIds.length} ${cardIds.length === 1 ? "card" : "cards"} moved to namespace.`);
    console.log(`  namespace: ${shortId(targetNamespaceId, namespaceIds)}`);
  });
}
