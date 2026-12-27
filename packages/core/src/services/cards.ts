import { withActionService } from "../actions/service-frame.js";
import {
  reassignCardsToLayerInTx,
  updateCardInTx,
  type CardStacking,
  addCardInTx,
} from "../api/card.js";
import { prepareInput } from "./prepare-input.js";
import {
  optionalNullableNumber,
  optionalString,
  optionalNumber,
  optionalId,
  requireString,
} from "./validation.js";
import { refitStoredCardInTx, type Refit, stowCardsInTx } from "../api/inventory.js";
import { CARD_WIDTH_RANGE, checkCardContent, clamp } from "../constants/index.js";
import { requireCardInNamespace } from "./guards.js";
import { ValidationError } from "./errors.js";
import { getPartition } from "../api/partition.js";
import { getDefaultLayer, getLayer } from "../api/layer.js";
import { getScope } from "../api/scope.js";
import { addScopeRelInTx } from "../api/scope-rel.js";
import { withTx } from "../database.js";
import { rejectBatch } from "./rejection.js";
import type { CardWithGlue } from "../types.js";
import type { DB, Tx } from "../database.js";
import type { ServiceContext } from "./context.js";
import {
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

export function createInTx(
  tx: Tx,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(tx, async () => {
    return createPreparedInTx(tx, context, namespaceId, prepareInput(body));
  });
}

/** Input is copied before dispatch; domain validation still runs inside the transaction. */
function createPreparedInTx(
  tx: Tx,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(tx, async () => {
    const partitionId = requireString(body, "partitionId");
    const checked = checkCardContent(requireString(body, "content"), context.contentMax);
    if (!checked.ok) throw new ValidationError(checked.issue);
    const content = checked.content;
    const posX = optionalNumber(body, "posX") ?? 0;
    const posY = optionalNumber(body, "posY") ?? 0;
    // Omitted means the top of the card's layer, resolved inside the transaction below.
    const requestedZIndex = optionalNumber(body, "zIndex");
    if (requestedZIndex !== undefined && !Number.isSafeInteger(requestedZIndex))
      throw new ValidationError("zIndex must be an integer");
    const scopeId = optionalId(body, "scopeId");
    const requestedLayerId = optionalId(body, "layerId");
    // An open inventory on the board takes new cards. The card is still given a canvas position,
    // which it goes to if it is ever taken out without being dropped somewhere.
    const inventoryId = optionalId(body, "inventoryId");

    // The lookups run inside the transaction that writes, so a partition, layer, or scope
    // removed by another writer in between is a 400 here rather than a foreign-key 500.
    const { id, stored, inventory, placements } = await (async () => {
      const partition = await getPartition({ db: tx, namespaceId, partitionId });
      if (!partition) throw new ValidationError("Partition not found in namespace");
      if (scopeId && !(await getScope({ db: tx, scopeId })))
        throw new ValidationError("Scope not found");

      // Reject unknown layers so cards cannot silently move to a layer the client did not
      // request.
      const layer = requestedLayerId
        ? await getLayer({ db: tx, namespaceId, layerId: requestedLayerId })
        : await getDefaultLayer({ db: tx, namespaceId });
      if (!layer)
        throw new ValidationError(
          requestedLayerId ? "Layer not found in namespace" : "Namespace has no default layer",
        );

      const fields = {
        partitionId,
        layerId: layer.id,
        content,
        ...{
          posX: Math.round(clamp(posX, 0, context.canvasWidth)),
          posY: Math.round(clamp(posY, 0, context.canvasHeight)),
        },
      };
      // An omitted zIndex goes to the top of the layer. `addCardInTx` owns that default and
      // reports the value it stored.
      const { id: cardId, zIndex } = await addCardInTx({
        db: tx,
        ...fields,
        zIndex: requestedZIndex,
      });
      const stored = { ...fields, zIndex };
      if (scopeId) await addScopeRelInTx({ db: tx, scopeId, cardId });
      if (!inventoryId) return { id: cardId, stored, inventory: null, placements: [] };
      // Throwing rolls the card back with the transaction, so a refused store leaves no card.
      const stowed = await stowCardsInTx({
        db: tx,
        namespaceId,
        inventoryId,
        cardIds: [cardId],
        slot: null,
      });
      if (!stowed.ok) rejectBatch(stowed.reason);
      // The placements can also name cards a repair of the inventory moved, so find this one.
      const placed = stowed.placements.find((p) => p.cardId === cardId);
      if (!placed) throw new Error("stowCardsInTx placed no slot for the new card");
      return {
        id: cardId,
        stored,
        inventory: { id: inventoryId, slot: placed.slot },
        placements: stowed.placements,
      };
    })();

    // Return stored coordinates after clamping so the client renders the saved position
    // immediately. New cards use the configured default width. `placements` lists every slot
    // the store changed, including neighbours a repair of the inventory moved, so the board can
    // apply them without waiting for the next poll.
    const card = {
      id,
      ...stored,
      taskspaceId: null,
      glueId: null,
      width: null,
      inventory,
    } satisfies CardWithGlue;
    return { ...card, placements };
  });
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

export function updateInTx(
  tx: Tx,
  context: ServiceContext,
  namespaceId: string,
  cardId: string,
  body: Record<string, unknown>,
) {
  return withActionService(tx, async () => {
    body = prepareInput(body);
    // Validate the body before the first database operation.
    const rawContent = optionalString(body, "content");
    let content: string | undefined;
    if (rawContent !== undefined) {
      const checked = checkCardContent(rawContent, context.contentMax);
      if (!checked.ok) throw new ValidationError(checked.issue);
      content = checked.content;
    }

    const requestedPartitionId =
      body.partitionId === undefined ? undefined : requireString(body, "partitionId");
    const requestedLayerId =
      body.layerId === undefined ? undefined : requireString(body, "layerId");

    const rawPosX = optionalNumber(body, "posX");
    const rawPosY = optionalNumber(body, "posY");
    const { canvasWidth, canvasHeight } = context;
    const posX = rawPosX === undefined ? undefined : Math.round(clamp(rawPosX, 0, canvasWidth));
    const posY = rawPosY === undefined ? undefined : Math.round(clamp(rawPosY, 0, canvasHeight));
    const zIndex = optionalNumber(body, "zIndex");
    if (zIndex !== undefined && !Number.isSafeInteger(zIndex))
      throw new ValidationError("zIndex must be an integer");

    // Null clears the pinned width and restores `ui.defaultCardWidth`. Reject out-of-range
    // widths rather than clamping them.
    const width = optionalNullableNumber(body, "width");
    const [widthMin, widthMax] = CARD_WIDTH_RANGE;
    if (typeof width === "number" && !Number.isInteger(width))
      throw new ValidationError("width must be an integer");
    if (typeof width === "number" && (width < widthMin || width > widthMax))
      throw new ValidationError(`width must be between ${widthMin} and ${widthMax}`);

    if (
      content === undefined &&
      requestedPartitionId === undefined &&
      requestedLayerId === undefined &&
      posX === undefined &&
      posY === undefined &&
      zIndex === undefined &&
      width === undefined
    )
      throw new ValidationError("No fields to update");

    // Every lookup runs inside the transaction that writes, as in the collection POST, so a
    // card, partition, or layer removed by another writer in between is a 404 or 400 here
    // rather than a foreign-key or not-found 500.
    const { stacking, refit } = await (async (): Promise<{
      stacking: CardStacking[];
      refit: Refit | null;
    }> => {
      const { partitionId } = await requireCardInNamespace(tx, namespaceId, cardId);

      if (
        requestedPartitionId !== undefined &&
        !(await getPartition({ db: tx, namespaceId, partitionId: requestedPartitionId }))
      )
        throw new ValidationError("New partition not found in namespace");
      const newPartitionId = requestedPartitionId;

      if (
        requestedLayerId !== undefined &&
        !(await getLayer({ db: tx, namespaceId, layerId: requestedLayerId }))
      )
        throw new ValidationError("New layer not found in namespace");
      const newLayerId = requestedLayerId;

      // A layer change restacks the card above the destination's cards, as the batch layer
      // route does, so it does not keep a zIndex from the layer it left. An explicit zIndex in
      // the same body is applied afterwards and wins.
      let stacking: CardStacking[] = [];
      if (newLayerId !== undefined) {
        const moved = await reassignCardsToLayerInTx({
          db: tx,
          namespaceId,
          cardIds: [cardId],
          layerId: newLayerId,
        });
        // Both were checked above inside this transaction, so a refusal here is a bug.
        if (!moved.ok) throw new Error(`reassignCardsToLayerInTx refused: ${moved.reason}`);
        // Report the value that ends up stored, so the board does not apply the restack an
        // explicit zIndex replaces below.
        stacking =
          zIndex === undefined
            ? moved.stacking
            : moved.stacking.map((entry) =>
                entry.cardId === cardId ? { ...entry, zIndex } : entry,
              );
      }

      const rest = { newPartitionId, content, posX, posY, zIndex, width };
      if (Object.values(rest).some((value) => value !== undefined))
        await updateCardInTx({ db: tx, cardId, partitionId, ...rest });
      // Longer text can overlap neighbouring cards in an inventory. Move the edited card to
      // the first free slot and return every changed position, including repaired neighbours,
      // so the board can update immediately.
      if (content === undefined) return { stacking, refit: null };
      const refit = await refitStoredCardInTx({ db: tx, cardId });
      // Throwing rolls the text change back, so a card that no longer fits keeps its old text.
      if (!refit.ok) rejectBatch(refit.reason);
      return { stacking, refit };
    })();

    return {
      ok: true,
      stacking,
      // The stored text after normalization, so the board can show exactly what was saved.
      ...(content !== undefined && { content }),
      ...(refit?.moved && { inventory: { id: refit.moved.inventoryId, slot: refit.moved.slot } }),
      ...(refit && refit.placements.length > 0 && { placements: refit.placements }),
    };
  });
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
