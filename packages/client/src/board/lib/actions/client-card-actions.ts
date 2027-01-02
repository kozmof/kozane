function failureMessage(error: unknown, fallback: string) {
  return error instanceof ClientError ? error.message : fallback;
}
function readCards(value: unknown) {
  const rows = readArray(value, "cards");
  if (!rows) return undefined;
  const cards = rows.map(readCard);
  return cards.every((card): card is NonNullable<typeof card> => card !== undefined)
    ? cards
    : undefined;
}
import type { KozaneClient } from "../../../client/contract.js";
import { ClientError } from "../../../client/contract.js";
import { readCard, readInventory } from "../../../client/decoders/snapshot-reader.js";
import { readArray } from "../../../client/decoders/response.js";
import type { NamespaceState } from "../../namespace-state.svelte.js";
import { storedCardIds } from "@kozane/core";
import { readObject, readString, readStringArray } from "../response.js";
import { leftoverGlueMembers, restacked } from "../card-rules.js";
import { readStacking, reinsert, reinsertGlueRels } from "./shared.js";
/** Card actions: partition and layer moves, glue, stacking, delete, squash, and namespace moves. */
export function createClientCardActions(
  state: NamespaceState,
  client: Pick<KozaneClient, "cards" | "glues">,
) {
  let glueSequence = 0;
  function track<Args extends unknown[], R>(work: (...args: Args) => Promise<R>) {
    return (...args: Args) => state.mutations.track(() => work(...args));
  }
  /** Returns null when the board has moved on, so the result no longer belongs to it. */
  async function attempt<T>(
    work: () => Promise<T>,
  ): Promise<{ ok: true; data: T } | { ok: false; error: unknown } | null> {
    const current = state.captureSession();
    try {
      const data = await work();
      return current() ? { ok: true, data } : null;
    } catch (error) {
      return current() ? { ok: false, error } : null;
    }
  }
  /** The same new value for each card, as an edit takes it. */
  function each<V>(cardIds: string[], value: V): Map<string, V> {
    return new Map(cardIds.map((cardId) => [cardId, value]));
  }
  async function handleCardPartitionChange(newPartitionId: string) {
    if (!state.selection.composerCard) return;
    const cardId = state.selection.composerCard.id;
    const edit = state.edits.begin("partitionId", each([cardId], newPartitionId));
    const res = await attempt(() =>
      client.cards.update(state.namespaceId, cardId, {
        partitionId: newPartitionId,
      }),
    );
    if (!res) return;
    if (!res.ok) {
      edit.undo();
      state.setError("Failed to change partition");
      return;
    }
    edit.confirm();
  }
  async function handleSelectionPartitionChange(cardIds: string[], newPartitionId: string) {
    const edit = state.edits.begin("partitionId", each(cardIds, newPartitionId));
    const res = await attempt(() =>
      client.cards.setPartition(state.namespaceId, {
        cardIds: cardIds,
        partitionId: newPartitionId,
      }),
    );
    if (!res) return;
    if (!res.ok) {
      edit.undo();
      state.setError("Failed to change partition for selected cards");
      return;
    }
    edit.confirm();
  }
  async function handleGlueSelected(selectedIds: string[]) {
    // A selection can reach into an inventory, and the server refuses to glue a stored card.
    const stored = storedCardIds(state.cards);
    const cardIds = selectedIds.filter((id) => !stored.has(id));
    // The server needs at least two cards. Name stored cards when they are why too few remain.
    if (cardIds.length < 2) {
      state.setError(
        cardIds.length < selectedIds.length
          ? "Stored cards cannot be glued"
          : "Select at least two cards to glue",
      );
      return;
    }
    // The server names the group. Members left alone in an old group lose it, as on the server.
    const leftover = leftoverGlueMembers(state.glueRels, cardIds);
    const edit = state.edits.begin(
      "glueId",
      new Map<string, string | null>([
        ...each(leftover, null),
        ...each(cardIds, `pending:${++glueSequence}`),
      ]),
    );
    const res = await attempt(() => client.glues.create(state.namespaceId, { cardIds: cardIds }));
    if (!res) return;
    const glueId = res.ok ? readString(res.data, "glueId") : undefined;
    if (!res.ok || glueId === undefined) {
      edit.undo();
      state.setError("Failed to glue cards");
      return;
    }
    // A missing list leaves other changes to the next poll.
    const cleared = readStringArray(res.data, "clearedCardIds") ?? leftover;
    edit.confirm(
      new Map<string, string | null>([...each(cleared, null), ...each(cardIds, glueId)]),
    );
  }
  async function unglue(cardIds: string[], errorMsg: string) {
    const edit = state.edits.begin(
      "glueId",
      each([...leftoverGlueMembers(state.glueRels, cardIds), ...cardIds], null),
    );
    const res = await attempt(() => client.glues.remove(state.namespaceId, { cardIds: cardIds }));
    if (!res) return;
    const cleared = res.ok ? readStringArray(res.data, "clearedCardIds") : undefined;
    if (cleared === undefined) {
      edit.undo();
      state.setError(errorMsg);
      return;
    }
    edit.confirm(each(cleared, null));
  }
  async function handleUnglueOne(cardId: string) {
    await unglue([cardId], "Failed to unglue card");
  }
  async function handleUnglueSelected(cardIds: string[]) {
    await unglue(cardIds, "Failed to unglue cards");
  }
  /**
   * Remove cards optimistically and return a rollback function. Deletion and namespace
   * moves share this local update but use different requests and error messages.
   */
  function removeCardsOptimistically(cardIds: string[]): () => void {
    const cardIdSet = new Set(cardIds);
    const removedCards = state.cards.filter((c) => cardIdSet.has(c.id));
    const removedGlueRels = state.glueRels.filter((r) => cardIdSet.has(r.cardId));
    const wasSelected = [...state.selection.selectedCards].filter((id) => cardIdSet.has(id));
    const pid = state.selection.primarySelectedId;
    const wasPrimary = pid !== null && cardIdSet.has(pid) ? pid : null;
    state.cards = state.cards.filter((c) => !cardIdSet.has(c.id));
    state.glueRels = state.glueRels.filter((r) => !cardIdSet.has(r.cardId));
    state.selection.selectedCards = new Set(
      [...state.selection.selectedCards].filter((id) => !cardIdSet.has(id)),
    );
    if (wasPrimary) state.selection.primarySelectedId = null;
    return () => {
      const returned = state.edits.rejoin(removedCards);
      state.cards = reinsert(state.cards, returned);
      // A glue request can settle during the removal and change the group of a returned card.
      const regrouped = returned.filter(({ glueId }, n) => glueId !== removedCards[n].glueId);
      const regroupedIds = new Set(regrouped.map(({ id }) => id));
      state.glueRels = reinsertGlueRels(state.glueRels, [
        ...removedGlueRels.filter(({ cardId }) => !regroupedIds.has(cardId)),
        ...regrouped.flatMap(({ id, glueId }) => (glueId === null ? [] : [{ glueId, cardId: id }])),
      ]);
      state.selection.selectedCards = new Set([...state.selection.selectedCards, ...wasSelected]);
      // Restore selection only if the user has not selected another card during the request.
      if (wasPrimary && state.selection.primarySelectedId === null)
        state.selection.primarySelectedId = wasPrimary;
    };
  }
  async function handleDeleteSelected(cardIds: string[]) {
    const undo = removeCardsOptimistically(cardIds);
    const res = await attempt(() => client.cards.remove(state.namespaceId, { cardIds: cardIds }));
    if (res && !res.ok) {
      undo();
      state.setError("Failed to delete cards");
    }
  }
  /**
   * Split a card by text segments. Apply the returned IDs and positions only after server
   * confirmation, so failure requires no local rollback.
   */
  async function handleSquashCard(cardId: string) {
    const res = await attempt(() => client.cards.squash(state.namespaceId, { cardId: cardId }));
    if (!res) return;
    if (!res.ok) {
      // Preserve the server's squash error so the user can identify why the selected card
      // cannot be split.
      state.setError(failureMessage(res.error, "Failed to squash card"));
      return;
    }
    const parsed = res.data;
    const cards = readCards(parsed);
    const inventory = readInventory(readObject(parsed, "inventory"));
    if (!cards || !inventory) {
      state.setError("Failed to squash card");
      return;
    }
    // Cards above the original were raised to make room for the pieces.
    state.edits.record("zIndex", readStacking(parsed));
    state.cards = [...state.cards.filter((c) => c.id !== cardId), ...cards];
    state.glueRels = state.glueRels.filter((r) => r.cardId !== cardId);
    // The pieces inherit the card's scope memberships server-side, so the sidebar's counts
    // follow them here rather than waiting a poll to catch up.
    const scopeIds = state.scopeRels.filter((r) => r.cardId === cardId).map((r) => r.scopeId);
    state.scopeRels = [
      ...state.scopeRels.filter((r) => r.cardId !== cardId),
      ...scopeIds.flatMap((scopeId) => cards.map((c) => ({ scopeId, cardId: c.id }))),
    ];
    // The pieces sit in a new inventory where the card was. Open it so they stay in view.
    state.inventories = [...state.inventories, inventory];
    state.openInventoryIds = new Set([...state.openInventoryIds, inventory.id]);
    state.selection.selectedCards = new Set(
      [...state.selection.selectedCards].filter((id) => id !== cardId),
    );
    if (state.selection.primarySelectedId === cardId) state.selection.primarySelectedId = null;
    state.selection.composerCard = null;
    state.selection.resizingCardId = null;
  }
  async function handleMoveSelectionToNamespace(cardIds: string[], targetNamespaceId: string) {
    const undo = removeCardsOptimistically(cardIds);
    const res = await attempt(() =>
      client.cards.move(state.namespaceId, {
        cardIds: cardIds,
        targetNamespaceId: targetNamespaceId,
      }),
    );
    if (res && !res.ok) {
      undo();
      state.setError("Failed to move cards to namespace");
    }
  }
  async function handleSelectionLayerChange(cardIds: string[], layerId: string) {
    const edit = state.edits.begin("layerId", each(cardIds, layerId));
    const res = await attempt(() =>
      client.cards.setLayer(state.namespaceId, { cardIds: cardIds, layerId: layerId }),
    );
    if (!res) return;
    if (!res.ok) {
      edit.undo();
      state.setError("Failed to move cards to another layer");
      return;
    }
    // Apply server-assigned stacking immediately so arriving cards appear above existing
    // cards on the target layer without waiting for a snapshot poll.
    edit.confirm();
    state.edits.record("zIndex", readStacking(res.data));
    // Select the destination layer so the moved cards remain in front.
    state.activeLayerId = layerId;
  }
  /**
   * Restack the selected card or glue group within each card's current layer. Show the order the
   * server is expected to choose, then apply the values it returns.
   */
  async function handleStackOrderChange(cardIds: string[], direction: "front" | "back") {
    // The server creates a pending card first, so its stacking value counts too.
    const drawn = [...state.cards, ...state.pendingCards.map(({ card }) => card)];
    const edit = state.edits.begin("zIndex", restacked(drawn, cardIds, direction));
    const res = await attempt(() =>
      client.cards.setStacking(state.namespaceId, { cardIds: cardIds, direction: direction }),
    );
    if (!res) return;
    if (!res.ok) {
      edit.undo();
      state.setError(failureMessage(res.error, "Failed to change card stacking order"));
      return;
    }
    edit.confirm(readArray(res.data, "stacking") ? readStacking(res.data) : undefined);
  }
  return {
    handleCardPartitionChange: track(handleCardPartitionChange),
    handleSelectionPartitionChange: track(handleSelectionPartitionChange),
    handleGlueSelected: track(handleGlueSelected),
    handleUnglueOne: track(handleUnglueOne),
    handleUnglueSelected: track(handleUnglueSelected),
    handleDeleteSelected: track(handleDeleteSelected),
    handleSquashCard: track(handleSquashCard),
    handleMoveSelectionToNamespace: track(handleMoveSelectionToNamespace),
    handleSelectionLayerChange: track(handleSelectionLayerChange),
    handleStackOrderChange: track(handleStackOrderChange),
  };
}
