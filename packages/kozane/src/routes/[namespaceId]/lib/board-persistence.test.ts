import { describe, expect, it, vi, beforeEach } from "vitest";
import type { CardWithGlue, ScopeArea, Warp } from "$lib/types";
import {
  ClientError,
  type KozaneClient,
  type CardCreateResult,
} from "../../../../../client/src/client/contract.js";
import { NamespaceState } from "../../../../../client/src/board/namespace-state.svelte.js";
import { createClientBoardPersistence } from "../../../../../client/src/board/lib/board-client-persistence.js";

const client = {
  cards: {
    create: vi.fn<KozaneClient["cards"]["create"]>(),
    update: vi.fn<KozaneClient["cards"]["update"]>(),
    updatePositions: vi.fn<KozaneClient["cards"]["updatePositions"]>(),
    remove: vi.fn<KozaneClient["cards"]["remove"]>(),
    removeOne: vi.fn<KozaneClient["cards"]["removeOne"]>(),
    move: vi.fn<KozaneClient["cards"]["move"]>(),
    setLayer: vi.fn<KozaneClient["cards"]["setLayer"]>(),
    setPartition: vi.fn<KozaneClient["cards"]["setPartition"]>(),
    setStacking: vi.fn<KozaneClient["cards"]["setStacking"]>(),
    squash: vi.fn<KozaneClient["cards"]["squash"]>(),
  },
  warps: {
    create: vi.fn<KozaneClient["warps"]["create"]>(),
    update: vi.fn<KozaneClient["warps"]["update"]>(),
    remove: vi.fn<KozaneClient["warps"]["remove"]>(),
  },
  scopes: {
    create: vi.fn<KozaneClient["scopes"]["create"]>(),
    rename: vi.fn<KozaneClient["scopes"]["rename"]>(),
    remove: vi.fn<KozaneClient["scopes"]["remove"]>(),
    addMembers: vi.fn<KozaneClient["scopes"]["addMembers"]>(),
    removeMembers: vi.fn<KozaneClient["scopes"]["removeMembers"]>(),
    createArea: vi.fn<KozaneClient["scopes"]["createArea"]>(),
    updateArea: vi.fn<KozaneClient["scopes"]["updateArea"]>(),
    removeArea: vi.fn<KozaneClient["scopes"]["removeArea"]>(),
  },
} satisfies Parameters<typeof createClientBoardPersistence>[1];
function card(id: string, overrides: Partial<CardWithGlue> = {}): CardWithGlue {
  return {
    id,
    partitionId: "p1",
    layerId: "l1",
    content: id,
    posX: 0,
    posY: 0,
    zIndex: 0,
    glueId: null,
    taskspaceId: null,
    inventory: null,
    width: null,
    ...overrides,
  };
}
function creationResult(value: CardWithGlue): CardCreateResult {
  return { ...value, taskspaceId: null, glueId: null, width: null, placements: [] };
}
const refused = new ClientError("validation", "Refused");
const succeeded = { ok: true as const, stacking: [] };
function state(): NamespaceState {
  const s = new NamespaceState();
  s.namespaceId = "ns-1";
  return s;
}
function persistence(s: NamespaceState) {
  return createClientBoardPersistence(s, client);
}
function navigate(s: NamespaceState, namespaceId: string) {
  s.resetFromData({
    namespace: { id: namespaceId },
    cards: [],
    partitions: [],
    layers: [],
    warps: [],
    inventories: [],
    scopes: [],
    scopeRels: [],
    scopeAreas: [],
    glueRels: [],
    taskspaces: [],
  });
}
beforeEach(() => vi.resetAllMocks());

describe("createClientBoardPersistence", () => {
  it("answers whether positions and widths were saved", async () => {
    const s = state();
    const persist = persistence(s);
    client.cards.updatePositions.mockResolvedValueOnce({ ok: true });
    client.cards.update.mockRejectedValueOnce(refused);
    await expect(persist.persistPositions([{ cardId: "c1", posX: 1, posY: 2 }])).resolves.toBe(
      true,
    );
    await expect(persist.persistWidth("c1", 300)).resolves.toBe(false);
    expect(client.cards.updatePositions).toHaveBeenCalledWith("ns-1", {
      positions: [{ cardId: "c1", posX: 1, posY: 2 }],
    });
    expect(client.cards.update).toHaveBeenCalledWith("ns-1", "c1", { width: 300 });
  });
  it("writes back the stored warp after a move", async () => {
    const s = state();
    s.warps = [{ id: "w1", namespaceId: "ns-1", posX: 0, posY: 0 }];
    const stored: Warp = { id: "w1", namespaceId: "ns-1", posX: 1000, posY: 800 };
    client.warps.update.mockResolvedValueOnce(stored);
    await expect(persistence(s).persistWarpPosition("w1", { posX: 1005, posY: 801 })).resolves.toBe(
      true,
    );
    expect(s.warps).toEqual([stored]);
  });
  it("writes back only the frame that moved", async () => {
    const s = state();
    const frame = (id: string, posX: number): ScopeArea => ({
      id,
      scopeId: "s1",
      namespaceId: "ns-1",
      posX,
      posY: 0,
      width: 200,
      height: 200,
    });
    s.scopeAreas = [frame("a1", 0), frame("a2", 500)];
    client.scopes.updateArea.mockResolvedValueOnce(frame("a2", 600));
    await persistence(s).persistScopeArea("s1", "a2", {
      posX: 600,
      posY: 0,
      width: 200,
      height: 200,
    });
    expect(s.scopeAreas.map((a) => a.posX)).toEqual([0, 600]);
  });
  it("does not touch the board when a frame save is refused", async () => {
    const s = state();
    const previous = s.scopeAreas;
    client.scopes.updateArea.mockRejectedValueOnce(refused);
    await expect(
      persistence(s).persistScopeArea("s1", "a1", { posX: 0, posY: 0, width: 200, height: 200 }),
    ).resolves.toBe(false);
    expect(s.scopeAreas).toBe(previous);
    expect(s.mutations.idle).toBe(true);
  });
  it("does not apply geometry from an earlier namespace session", async () => {
    const s = state();
    const warp = Promise.withResolvers<Warp>();
    const area = Promise.withResolvers<ScopeArea>();
    client.warps.update.mockReturnValueOnce(warp.promise);
    client.scopes.updateArea.mockReturnValueOnce(area.promise);
    const persist = persistence(s);
    const pendingWarp = persist.persistWarpPosition("w1", { posX: 10, posY: 10 });
    const pendingArea = persist.persistScopeArea("s1", "a1", {
      posX: 10,
      posY: 10,
      width: 200,
      height: 200,
    });
    navigate(s, "ns-2");
    navigate(s, "ns-1");
    s.warps = [{ id: "w1", namespaceId: "ns-1", posX: 0, posY: 0 }];
    s.scopeAreas = [
      { id: "a1", namespaceId: "ns-1", scopeId: "s1", posX: 0, posY: 0, width: 200, height: 200 },
    ];
    warp.resolve({ ...s.warps[0], posX: 10 });
    area.resolve({ ...s.scopeAreas[0], posX: 10 });
    await expect(pendingWarp).resolves.toBe(true);
    await expect(pendingArea).resolves.toBe(true);
    expect(s.warps[0].posX).toBe(0);
    expect(s.scopeAreas[0].posX).toBe(0);
    expect(s.mutations.idle).toBe(true);
  });
  describe("submitComposer", () => {
    it.each([false, true])(
      "ignores late creation after navigation (returning: %s)",
      async (returning) => {
        const s = state();
        s.sidebar.activeScope = "old-scope";
        const answer = Promise.withResolvers<CardCreateResult>();
        client.cards.create.mockReturnValueOnce(answer.promise);
        const pending = persistence(s).submitComposer(null, "created", "p1", () => ({
          posX: 0,
          posY: 0,
        }));
        navigate(s, "ns-2");
        if (returning) navigate(s, "ns-1");
        s.cards = [card("current")];
        answer.resolve(creationResult(card("late")));
        await pending;
        expect(s.cards.map(({ id }) => id)).toEqual(["current"]);
        expect(s.scopeRels).toEqual([]);
        expect(s.lastError).toBeNull();
        expect(s.mutations.idle).toBe(true);
        expect(client.cards.create).toHaveBeenCalledWith("ns-1", expect.anything());
      },
    );
    it.each([false, true])(
      "keeps the current board and its error when an edit settles after navigation (rejected: %s)",
      async (rejected) => {
        const s = state();
        const answer =
          Promise.withResolvers<Awaited<ReturnType<KozaneClient["cards"]["update"]>>>();
        client.cards.update.mockReturnValueOnce(answer.promise);
        const pending = persistence(s).submitComposer("c1", "old edit", "p1", vi.fn());
        navigate(s, "ns-2");
        s.cards = [card("c1", { content: "current" })];
        s.selection.composerCard = s.cards[0];
        s.setError("current error");
        if (rejected) answer.reject(refused);
        else answer.resolve({ ...succeeded, content: "old edit" });
        await expect(pending).resolves.toBe(!rejected);
        expect(s.cards[0].content).toBe("current");
        expect(s.selection.composerCard).toEqual(s.cards[0]);
        expect(s.lastError).toBe("current error");
        expect(s.mutations.idle).toBe(true);
      },
    );
    it("saves an edit and closes the composer", async () => {
      const s = state();
      s.cards = [card("c1")];
      s.selection.composerCard = s.cards[0];
      client.cards.update.mockResolvedValueOnce({ ...succeeded, content: "new text" });
      const placeNew = vi.fn();
      await persistence(s).submitComposer("c1", "new text", "p2", placeNew);
      expect(s.cards[0]).toMatchObject({ content: "new text", partitionId: "p2" });
      expect(s.selection.composerCard).toBeNull();
      expect(placeNew).not.toHaveBeenCalled();
    });
    it("falls back to trimmed text when a client omits normalized content", async () => {
      const s = state();
      s.cards = [card("c1")];
      client.cards.update.mockResolvedValueOnce(succeeded);
      await persistence(s).submitComposer("c1", "  new text \n", "p1", vi.fn());
      expect(s.cards[0].content).toBe("new text");
    });
    it("holds the text the client says it stored", async () => {
      const s = state();
      s.cards = [card("c1")];
      client.cards.update.mockResolvedValueOnce({ ...succeeded, content: "normalized" });
      await persistence(s).submitComposer("c1", "  typed  ", "p1", vi.fn());
      expect(s.cards[0].content).toBe("normalized");
    });
    it("draws every card a refit moved, a repaired neighbour included", async () => {
      const s = state();
      const stored = (slot: number) => ({ inventory: { id: "i1", slot } });
      s.cards = [card("c1", stored(0)), card("c2", stored(6)), card("c3", stored(2))];
      client.cards.update.mockResolvedValueOnce({
        ...succeeded,
        content: "longer text",
        placements: [
          { cardId: "c2", inventoryId: "i1", slot: 1 },
          { cardId: "c1", inventoryId: "i1", slot: 3 },
        ],
      });
      const untouched = s.cards[2];
      await persistence(s).submitComposer("c1", "longer text", "p1", vi.fn());
      expect(s.cards.map((c) => c.inventory?.slot)).toEqual([3, 1, 2]);
      expect(s.cards[0].content).toBe("longer text");
      expect(s.cards[2]).toBe(untouched);
    });
    it("shows an edit and closes the composer before the answer arrives", async () => {
      const s = state();
      s.cards = [card("c1"), card("c2")];
      s.selection.composerCard = s.cards[0];
      const answer = Promise.withResolvers<Awaited<ReturnType<KozaneClient["cards"]["update"]>>>();
      client.cards.update.mockReturnValueOnce(answer.promise);
      const pending = persistence(s).submitComposer("c1", " new text ", "p2", vi.fn());
      expect(s.cards[0]).toMatchObject({ content: "new text", partitionId: "p2" });
      expect(s.selection.composerCard).toBeNull();
      // The user opens another card while the request is out.
      s.selection.composerCard = s.cards[1];
      answer.resolve({ ...succeeded, content: "new text" });
      await expect(pending).resolves.toBe(true);
      expect(s.selection.composerCard).toEqual(s.cards[1]);
    });
    it("keeps a later edit when the earlier one is refused, and undoes both when both are", async () => {
      for (const both of [false, true]) {
        const s = state();
        s.cards = [card("c1")];
        const persist = persistence(s);
        client.cards.update.mockRejectedValueOnce(refused);
        if (both) client.cards.update.mockRejectedValueOnce(refused);
        else client.cards.update.mockResolvedValueOnce({ ...succeeded, content: "two" });
        const first = persist.submitComposer("c1", "one", "p2", vi.fn());
        const second = persist.submitComposer("c1", "two", "p1", vi.fn());
        expect(s.cards[0].content).toBe("two");
        await expect(first).resolves.toBe(false);
        await second;
        expect(s.cards[0]).toMatchObject({ content: both ? "c1" : "two", partitionId: "p1" });
      }
    });
    it("reports the client reason and undoes the edit when it is refused", async () => {
      const s = state();
      s.cards = [card("c1")];
      s.selection.composerCard = s.cards[0];
      client.cards.update.mockRejectedValueOnce(new ClientError("validation", "Too long"));
      await expect(
        persistence(s).submitComposer("c1", "x", "p2", () => ({ posX: 0, posY: 0 })),
      ).resolves.toBe(false);
      expect(s.lastError).toBe("Too long");
      expect(s.cards[0]).toMatchObject({ content: "c1", partitionId: "p1" });
      expect(s.mutations.idle).toBe(true);
    });
    it("creates a card in the active scope from the stored row, leaving stacking to the client", async () => {
      const s = state();
      s.cards = [card("c1", { zIndex: 4 }), card("c2", { layerId: "l2", zIndex: 9 })];
      s.activeLayerId = "l1";
      s.sidebar.activeScope = "s1";
      const created = card("c3", { posX: 10, posY: 20, zIndex: 5 });
      client.cards.create.mockResolvedValueOnce(creationResult(created));
      await persistence(s).submitComposer(null, "c3", "p1", () => ({ posX: 10, posY: 20 }));
      expect(client.cards.create).toHaveBeenCalledWith("ns-1", {
        partitionId: "p1",
        content: "c3",
        posX: 10,
        posY: 20,
        scopeId: "s1",
        layerId: "l1",
      });
      expect(s.cards.at(-1)).toEqual(created);
      expect(s.scopeRels).toContainEqual({ scopeId: "s1", cardId: "c3" });
    });
    it("shows new cards at once, in order, and replaces each with its stored card", async () => {
      const s = state();
      s.cards = [card("c1", { zIndex: 4 })];
      s.activeLayerId = "l1";
      s.sidebar.activeScope = "s1";
      const answers = [
        Promise.withResolvers<CardCreateResult>(),
        Promise.withResolvers<CardCreateResult>(),
      ];
      for (const { promise } of answers) client.cards.create.mockReturnValueOnce(promise);
      const persist = persistence(s);
      const at = (posX: number) => () => ({ posX, posY: 0 });
      const pending = [
        persist.submitComposer(null, " one ", "p1", at(10)),
        persist.submitComposer(null, "two", "p1", at(20)),
      ];
      expect(s.pendingCards).toMatchObject([
        { scopeId: "s1", card: { content: "one", posX: 10, zIndex: 5, layerId: "l1" } },
        { scopeId: "s1", card: { content: "two", posX: 20, zIndex: 6, layerId: "l1" } },
      ]);
      // No action can name a pending card, because it is not on the board's list.
      expect(s.cards.map(({ id }) => id)).toEqual(["c1"]);
      const drawnAs = s.pendingCards[0].card.id;
      answers[0].resolve(creationResult(card("c2", { content: "one", posX: 10, zIndex: 5 })));
      await pending[0];
      expect(s.cards.map(({ id }) => id)).toEqual(["c1", "c2"]);
      expect(s.drawKey("c2")).toBe(drawnAs);
      expect(s.pendingCards.map((p) => p.card.content)).toEqual(["two"]);
      expect(s.mutations.idle).toBe(false);
      answers[1].reject(refused);
      await expect(pending[1]).resolves.toBe(false);
      expect(s.pendingCards).toEqual([]);
      expect(s.cards.map(({ id }) => id)).toEqual(["c1", "c2"]);
      expect(s.lastError).toBe("Refused");
      expect(s.mutations.idle).toBe(true);
    });
    it("reports a failed new card after the board shows another namespace", async () => {
      const s = state();
      const answer = Promise.withResolvers<CardCreateResult>();
      client.cards.create.mockReturnValueOnce(answer.promise);
      const pending = persistence(s).submitComposer(null, "one", "p1", () => ({
        posX: 0,
        posY: 0,
      }));
      expect(s.pendingCards).toHaveLength(1);
      navigate(s, "ns-2");
      expect(s.pendingCards).toEqual([]);
      answer.reject(refused);
      await expect(pending).resolves.toBe(false);
      expect(s.lastError).toBe("A card in another namespace was not saved: Refused");
    });
    it("reports a failed edit after the board was reset, without changing the new cards", async () => {
      const s = state();
      s.cards = [card("c1")];
      type Updated = Awaited<ReturnType<KozaneClient["cards"]["update"]>>;
      const answers = [Promise.withResolvers<Updated>(), Promise.withResolvers<Updated>()];
      for (const { promise } of answers) client.cards.update.mockReturnValueOnce(promise);
      const edit = () =>
        persistence(s).submitComposer("c1", "new", "p2", () => ({ posX: 0, posY: 0 }));
      const elsewhere = edit();
      navigate(s, "ns-2");
      answers[0].reject(refused);
      await expect(elsewhere).resolves.toBe(false);
      expect(s.lastError).toBe("A card in another namespace was not saved: Refused");
      const reloaded = edit();
      navigate(s, "ns-2");
      s.cards = [card("c1", { content: "current" })];
      answers[1].reject(refused);
      await expect(reloaded).resolves.toBe(false);
      expect(s.lastError).toBe("Refused");
      expect(s.cards[0].content).toBe("current");
    });
    it("shows a new card in the first free slots of the open inventory", async () => {
      const s = state();
      s.inventories = [{ id: "i1", namespaceId: "ns-1", name: "", posX: 0, posY: 0 }];
      s.openInventoryIds = new Set(["i1"]);
      s.cards = [card("c1", { inventory: { id: "i1", slot: 0 } })];
      client.cards.create.mockReturnValue(new Promise(() => {}));
      const persist = persistence(s);
      void persist.submitComposer(null, "one", "p1", () => ({ posX: 0, posY: 0 }));
      void persist.submitComposer(null, "two", "p1", () => ({ posX: 0, posY: 0 }));
      expect(s.pendingCards.map((p) => p.card.inventory)).toEqual([
        { id: "i1", slot: 1 },
        { id: "i1", slot: 2 },
      ]);
    });
    it("lists a created card once when a snapshot poll already brought it in", async () => {
      const s = state();
      s.sidebar.activeScope = "s1";
      const created = card("c3", { posX: 10, posY: 20, zIndex: 5 });
      client.cards.create.mockImplementationOnce(async () => {
        await Promise.resolve();
        s.cards = [card("c1"), card("c3")];
        s.scopeRels = [{ scopeId: "s1", cardId: "c3" }];
        return creationResult(created);
      });
      await persistence(s).submitComposer(null, "c3", "p1", () => ({ posX: 10, posY: 20 }));
      expect(s.cards.map((c) => c.id)).toEqual(["c1", "c3"]);
      expect(s.cards.at(-1)).toEqual(created);
      expect(s.scopeRels).toEqual([{ scopeId: "s1", cardId: "c3" }]);
    });
    it("refuses a created card whose answer is not a row", async () => {
      const s = state();
      // @ts-expect-error Exercise a noncompliant custom client's malformed result.
      client.cards.create.mockResolvedValueOnce({});
      // The server did create it, so the text is not offered for another try.
      await expect(
        persistence(s).submitComposer(null, "x", "p1", () => ({ posX: 0, posY: 0 })),
      ).resolves.toBe(true);
      expect(s.lastError).toBe("Failed to create card");
      expect(s.cards).toEqual([]);
      expect(s.pendingCards).toEqual([]);
    });
    it("holds mutation activity until the save and local reconciliation finish", async () => {
      const s = state();
      s.cards = [card("c1")];
      let finish!: (value: Awaited<ReturnType<KozaneClient["cards"]["update"]>>) => void;
      client.cards.update.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      const pending = persistence(s).submitComposer("c1", "saved", "p1", vi.fn());
      expect(s.mutations.idle).toBe(false);
      finish({ ...succeeded, content: "saved" });
      await pending;
      expect(s.cards[0].content).toBe("saved");
      expect(s.mutations.idle).toBe(true);
    });
  });
});
