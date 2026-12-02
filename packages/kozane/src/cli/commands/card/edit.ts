import { withImageDeletion } from "../../../lib/server/image-assets.js";
import { updateInTx, updatePositionsInTx, removeInTx, moveInTx } from "../../../services/cards.js";
import { createServiceContext } from "../../../services/context.js";
import { composeWrite } from "../../../db/database.js";
import { ValidationError } from "../../../services/errors.js";
/** Card edits: text, position, layer, partition, namespace, and deletion. */
import { runWorkspaceCommand } from "../../lib/workspace-command.js";
import { findById, resolveShortId, shortId } from "../../lib/short-id.js";
import { loadCards, movedCoordinate, resolveCardGroup } from "../../lib/card-refs.js";
import { canvasBoundsForRoot, clampToBounds } from "../../../lib/server/canvas.js";
import { contentMaxForRoot } from "../../../lib/server/content-limit.js";
import { getAllNamespaces } from "../../../db/api/namespace.js";
import { assignCardsWithActions } from "../../lib/card-assignment-action.js";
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
    const { allIds, cardId, position } = await composeWrite(db, async (tx) => {
      const { allIds, cardIds, namespaceId } = await resolveCardGroup(tx, [requestedCardId]);
      const cardId = cardIds[0];
      const card = findById(await loadCards(tx, cardIds), cardId, "Card");
      const position = clampToBounds(
        x === undefined ? card.posX : movedCoordinate(x, card.posX),
        y === undefined ? card.posY : movedCoordinate(y, card.posY),
        canvasBoundsForRoot(root),
      );
      try {
        await updatePositionsInTx(tx, context, namespaceId, {
          positions: [{ cardId, ...position }],
        });
      } catch (error) {
        if (error instanceof ValidationError)
          throw new Error("Card does not belong to the namespace.", { cause: error });
        throw error;
      }
      return { allIds, cardId, position };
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
    const { allIds, cardId, updated } = await composeWrite(db, async (tx) => {
      const { allIds, cardIds, namespaceId } = await resolveCardGroup(tx, [requestedCardId]);
      const cardId = cardIds[0];
      try {
        const updated = await updateInTx(tx, context, namespaceId, cardId, { content: rawContent });
        return { allIds, cardId, updated };
      } catch (error) {
        if (
          error instanceof ValidationError &&
          error.message === "Inventory has no free slot there"
        )
          throw new Error("The longer text does not fit anywhere in the card's inventory.", {
            cause: error,
          });
        throw error;
      }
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
    const { cardIds, namespaces, targetNamespaceId } = await composeWrite(db, async (tx) => {
      const { cardIds, namespaceId: sourceNamespaceId } = await resolveCardGroup(
        tx,
        requestedCardIds,
      );
      const namespaces = await getAllNamespaces({ db: tx });
      const targetNamespaceId = resolveShortId(
        requestedNamespaceId,
        namespaces.map(({ id }) => id),
        "Namespace",
      );
      try {
        await moveInTx(tx, context, sourceNamespaceId, { cardIds, targetNamespaceId });
      } catch (error) {
        if (error instanceof ValidationError)
          throw new Error(
            error.message === "Target namespace not found"
              ? "Target namespace not found."
              : error.message === "Target namespace must differ from source"
                ? error.message
                : "Cards must belong to the same source namespace.",
            { cause: error },
          );
        throw error;
      }
      return { cardIds, namespaces, targetNamespaceId };
    });
    console.log(`${cardIds.length} ${cardIds.length === 1 ? "card" : "cards"} moved to namespace.`);
    console.log(
      `  namespace: ${shortId(
        targetNamespaceId,
        namespaces.map(({ id }) => id),
      )}`,
    );
  });
}
