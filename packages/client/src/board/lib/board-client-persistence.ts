import type { NamespaceState } from "../namespace-state.svelte.js";
import type { KozaneClient } from "../../client/contract.js";
import { ClientError } from "../../client/contract.js";
import { readCard, readWarp, readScopeArea } from "../../client/decoders/snapshot-reader.js";
import { readPlacements } from "../../client/decoders/placements.js";
import type { BoardRect } from "../../constants/index.js";
import type { BoardPoint } from "./canvas-viewport.js";
import type { CardPositionPatch } from "./namespace-page.js";
import { cardSpan, inventoryFootprints, planStow, type CardWithGlue } from "@kozane/core";
import { nextZIndex } from "./card-rules.js";

/** Optimistic UI persistence through transport-free resource methods. */
export function createClientBoardPersistence(
  s: NamespaceState,
  client: Pick<KozaneClient, "cards" | "warps" | "scopes">,
) {
  const placements = (cards: CardWithGlue[], value: unknown) => {
    const changes = new Map((readPlacements(value) ?? []).map((row) => [row.cardId, row]));
    return cards.map((card) => {
      const placed = changes.get(card.id);
      return placed ? { ...card, inventory: { id: placed.inventoryId, slot: placed.slot } } : card;
    });
  };
  async function persistPositions(positions: CardPositionPatch[]): Promise<boolean> {
    try {
      return await s.mutations.track(async () => {
        await client.cards.updatePositions(s.namespaceId, { positions });
        return true;
      });
    } catch {
      return false;
    }
  }
  async function persistWidth(cardId: string, width: number): Promise<boolean> {
    try {
      return await s.mutations.track(async () => {
        await client.cards.update(s.namespaceId, cardId, { width });
        return true;
      });
    } catch {
      return false;
    }
  }
  async function persistWarpPosition(id: string, position: BoardPoint): Promise<boolean> {
    const current = s.captureSession();
    try {
      return await s.mutations.track(async () => {
        const stored = readWarp(await client.warps.update(s.namespaceId, id, position));
        if (stored && current()) s.warps = s.warps.map((warp) => (warp.id === id ? stored : warp));
        return true;
      });
    } catch {
      return false;
    }
  }
  async function persistScopeArea(
    scopeId: string,
    areaId: string,
    rect: BoardRect,
  ): Promise<boolean> {
    const current = s.captureSession();
    try {
      return await s.mutations.track(async () => {
        const stored = readScopeArea(
          await client.scopes.updateArea(s.namespaceId, scopeId, areaId, { ...rect }),
        );
        if (stored && current())
          s.scopeAreas = s.scopeAreas.map((area) => (area.id === areaId ? stored : area));
        return true;
      });
    } catch {
      return false;
    }
  }
  const failureMessage = (error: unknown, fallback: string) =>
    error instanceof ClientError ? error.message : fallback;
  /**
   * Report a failed save. After navigation, say that it concerns another namespace and leave an
   * error of the current board in place. The composer lists the card either way.
   */
  const reportFailure = (namespaceId: string, error: unknown, fallback: string) => {
    const message = failureMessage(error, fallback);
    if (s.namespaceId === namespaceId) s.setError(message);
    else if (s.lastError === null)
      s.setError(`A card in another namespace was not saved: ${message}`);
  };

  /** Show the edit and close the composer, then save. */
  async function saveCard(id: string, content: string, partitionId: string): Promise<boolean> {
    const current = s.captureSession();
    const { namespaceId } = s;
    const text = s.edits.begin("content", new Map([[id, content.trim()]]));
    const partition = s.edits.begin("partitionId", new Map([[id, partitionId]]));
    if (s.selection.composerCard?.id === id) s.selection.composerCard = null;
    try {
      const body = await client.cards.update(namespaceId, id, { content, partitionId });
      if (!current()) return true;
      s.cards = placements(s.cards, body);
      text.confirm(typeof body.content === "string" ? new Map([[id, body.content]]) : undefined);
      partition.confirm();
      return true;
    } catch (error) {
      if (current()) {
        text.undo();
        partition.undo();
      }
      reportFailure(namespaceId, error, "Failed to save card");
      return false;
    }
  }

  /**
   * Draw a new card where the server is expected to put it. Returns null when its inventory has
   * no room, which the server then reports.
   */
  function drawPending(
    content: string,
    partitionId: string,
    position: BoardPoint,
    target: { scopeId: string | null; layerId: string | null; inventoryId: string | null },
  ): string | null {
    const drawn = [...s.cards, ...s.pendingCards.map(({ card }) => card)];
    let inventory: CardWithGlue["inventory"] = null;
    if (target.inventoryId) {
      const [place] = planStow(
        inventoryFootprints(drawn, target.inventoryId),
        [{ cardId: "new", span: cardSpan(content) }],
        null,
      );
      if (!place) return null;
      inventory = { id: target.inventoryId, slot: place.slot };
    }
    const layerId = target.layerId ?? "";
    return s.addPendingCard(
      {
        content,
        partitionId,
        layerId,
        ...position,
        zIndex: nextZIndex(drawn, layerId),
        width: null,
        glueId: null,
        taskspaceId: null,
        inventory,
      },
      target.scopeId,
    );
  }

  /** Show the new card, then create it. The stored card replaces the shown one in one update. */
  async function createCard(
    content: string,
    partitionId: string,
    position: BoardPoint,
  ): Promise<boolean> {
    const current = s.captureSession();
    const { namespaceId } = s;
    const scopeId = s.sidebar.activeScope,
      layerId = s.activeLayerId,
      inventoryId = s.receivingInventoryId;
    const pending = drawPending(content.trim(), partitionId, position, {
      scopeId,
      layerId,
      inventoryId,
    });
    try {
      const body = await client.cards.create(namespaceId, {
        partitionId,
        content,
        ...position,
        ...(scopeId ? { scopeId } : {}),
        ...(layerId ? { layerId } : {}),
        ...(inventoryId ? { inventoryId } : {}),
      });
      if (!current()) return true;
      const created = readCard(body);
      if (pending) s.removePendingCard(pending, created?.id);
      if (!created) {
        // The server accepted the card, so its text must not be offered for another try.
        s.setError("Failed to create card");
        return true;
      }
      s.cards = [...placements(s.cards, body).filter((card) => card.id !== created.id), created];
      if (
        scopeId &&
        !s.scopeRels.some((rel) => rel.scopeId === scopeId && rel.cardId === created.id)
      )
        s.scopeRels = [...s.scopeRels, { scopeId, cardId: created.id }];
      return true;
    } catch (error) {
      if (pending && current()) s.removePendingCard(pending);
      reportFailure(namespaceId, error, "Failed to create card");
      return false;
    }
  }

  /**
   * Show the composer's card at once and save it. Returns false when the save failed, also when the
   * board shows another namespace by then. The composer keeps the text for the namespace it was
   * written in.
   */
  function submitComposer(
    id: string | null,
    content: string,
    partitionId: string,
    placeNew: () => BoardPoint,
  ): Promise<boolean> {
    return s.mutations.track(() =>
      id ? saveCard(id, content, partitionId) : createCard(content, partitionId, placeNew()),
    );
  }
  return { persistPositions, persistWidth, persistWarpPosition, persistScopeArea, submitComposer };
}
