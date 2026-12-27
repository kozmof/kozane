/** Private card placement, movement, deletion and splitting handlers. */
import { withActionService } from "../../actions/service-frame.js";
import {
  deleteNamespaceCardsInTx,
  moveCardsToNamespaceInTx,
  squashNamespaceCardInTx,
  type SquashCardResult,
} from "../../api/composite.js";
import {
  reassignCardsToPartitionInTx,
  reassignCardsToLayerInTx,
  withCardInventory,
  reassignCardsStackOrderInTx,
  updateNamespaceCardPositionsInTx,
} from "../../api/card.js";
import { prepareInput } from "../prepare-input.js";
import {
  requireObjectArray,
  requireFiniteNumber,
  requireUniqueStrings,
  requireStringArray,
  requireString,
} from "../validation.js";
import { BATCH_MAX, clamp } from "../../constants/index.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { rejectBatch } from "../rejection.js";
import type { CardWithGlue } from "../../types.js";
import type { Tx } from "../../database.js";
import type { ServiceContext } from "../context.js";

export function updatePositionsInTx(
  db: Tx,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const positions = requireObjectArray(
      body,
      "positions",
      (row) => ({
        cardId: requireString(row, "cardId"),
        posX: Math.round(clamp(requireFiniteNumber(row, "posX"), 0, context.canvasWidth)),
        posY: Math.round(clamp(requireFiniteNumber(row, "posY"), 0, context.canvasHeight)),
      }),
      { message: "positions is required" },
    );
    requireUniqueStrings(
      positions.map((p) => p.cardId),
      "cardId",
    );
    const result = await updateNamespaceCardPositionsInTx({ db, namespaceId, positions });
    if (!result.ok) rejectBatch(result.reason);
    return { ok: true as const };
  });
}

export function removeInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const cardIds = requireStringArray(body, "cardIds");
    const result = await deleteNamespaceCardsInTx({ db, namespaceId, cardIds });
    if (!result.ok) rejectBatch(result.reason);
    return { ok: true as const };
  });
}

export function moveInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
  allocationPolicy?: "by-name",
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const targetNamespaceId = requireString(body, "targetNamespaceId");
    const cardIds = requireStringArray(body, "cardIds");
    if (targetNamespaceId === namespaceId)
      throw new ValidationError("Target namespace must differ from source");
    const result = await moveCardsToNamespaceInTx({
      db,
      sourceNamespaceId: namespaceId,
      targetNamespaceId,
      cardIds,
      allocationPolicy,
    });
    if (!result.ok) rejectBatch(result.reason);
    return { ok: true as const };
  });
}

export function setLayerInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const layerId = requireString(body, "layerId");
    const cardIds = requireStringArray(body, "cardIds");
    // Let the transaction validate the destination layer, as in the partition handler.
    const result = await reassignCardsToLayerInTx({ db, namespaceId, cardIds, layerId });
    if (!result.ok) rejectBatch(result.reason);
    // Return the new stacking values assigned above the destination layer's existing cards.
    return { ok: true as const, stacking: result.stacking };
  });
}

export function setPartitionInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const partitionId = requireString(body, "partitionId");
    const cardIds = requireStringArray(body, "cardIds");
    // Validate the partition inside the write transaction so the reported result cannot become
    // stale between a precheck and the update.
    const result = await reassignCardsToPartitionInTx({ db, namespaceId, cardIds, partitionId });
    if (!result.ok) rejectBatch(result.reason);
    return { ok: true as const };
  });
}

export function setStackingInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const cardIds = requireStringArray(body, "cardIds");
    const direction = requireString(body, "direction");
    if (direction !== "front" && direction !== "back")
      throw new ValidationError('direction must be "front" or "back"');
    const result = await reassignCardsStackOrderInTx({ db, namespaceId, cardIds, direction });
    if (!result.ok) rejectBatch(result.reason);
    // Return each moved card's final stacking value because a glue group may span multiple
    // layers.
    return { ok: true as const, stacking: result.stacking };
  });
}

export function removeOneInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  cardId: string,
) {
  return withActionService(db, async () => {
    const result = await deleteNamespaceCardsInTx({ db, namespaceId, cardIds: [cardId] });
    if (!result.ok) throw new NotFoundError("Card");
    return { ok: true as const };
  });
}

type SquashFailure = Extract<SquashCardResult, { ok: false }>["reason"];

// Return actionable messages for problems with the selected card.
const FAILURE_MESSAGE: Record<SquashFailure, string> = {
  "not-found": "Card not found in namespace",
  stored: "Stored cards cannot be squashed. Take the card out of its inventory first",
  indivisible: "Card text does not split into more than one card",
  "too-many": `Card text splits into more than ${BATCH_MAX} cards`,
  "inventory-full": "Card text splits into more pieces than one inventory holds",
};

export function squashInTx(
  db: Tx,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const cardId = requireString(body, "cardId");

    const result = await squashNamespaceCardInTx({ db, namespaceId, cardId, ...context });
    if (!result.ok) throw new ValidationError(FAILURE_MESSAGE[result.reason]);

    // Return full stored rows so clients use the slots and return positions planned here. The
    // pieces start unglued. `stacking` names the cards raised above them.
    return {
      inventory: result.inventory,
      cards: result.cards.map(
        (card) => ({ ...withCardInventory(card), glueId: null }) satisfies CardWithGlue,
      ),
      stacking: result.stacking,
    };
  });
}
