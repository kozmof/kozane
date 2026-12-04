import { createActionBindings } from "@kozane/core/actions";
import * as cardService from "../../../../services/cards.js";
import type { CardPlacementActionRecording } from "../../../../db/card-placement-actions.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../../core/src/database.js";
import { installCapturePrototype } from "../../../../test-utils/action-capture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addPartition } from "$db/api/partition.js";
import { addCard, getCard, getAllCards } from "$db/api/card.js";
import { addNamespace } from "$db/api/namespace.js";
import { addScope } from "$db/api/scope.js";
import { getScopeRelsByCards } from "$db/api/scope-rel.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../test-utils/db.js";
import { DELETE, PATCH, POST } from "./+server.js";
import { addLayer, getDefaultLayer } from "$db/api/layer.js";
import { addInventory, stowCards } from "$db/api/inventory.js";
import { cardTable } from "$db/schema.js";
import { eq } from "drizzle-orm";

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/namespace-1/api/cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function event(db: DB, namespaceId: string, request: Request) {
  return {
    locals: { db },
    params: { namespaceId },
    request,
  } as never;
}

async function expectHttpRejection(value: unknown, status: number, message: string) {
  await expect(Promise.resolve(value)).rejects.toMatchObject({ status, body: { message } });
}

async function setup() {
  const db = await createTestDB();
  const namespaceId = await addNamespace({ db, name: "Namespace" });
  await addLayer({ db, namespaceId: namespaceId, name: "Base", isDefault: true });
  const partitionId = await addPartition({ db, namespaceId, name: "General", isDefault: true });
  return { db, namespaceId, partitionId };
}

describe("POST /[namespaceId]/api/cards", () => {
  it("stores a new card in the first free slot of the inventory it names", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const inventory = await addInventory({ db, namespaceId, posX: 0, posY: 0 });
    const first = await addCard({ db, partitionId, content: "first" });
    await stowCards({ db, namespaceId, inventoryId: inventory.id, cardIds: [first], slot: null });

    const response = await POST(
      event(
        db,
        namespaceId,
        jsonRequest({
          partitionId,
          content: "kept",
          posX: 24,
          posY: 48,
          inventoryId: inventory.id,
        }),
      ),
    );

    const created = await response.json();
    expect(created).toMatchObject({ inventory: { id: inventory.id, slot: 1 }, posX: 24 });
    await expect(getCard({ db, partitionId, cardId: created.id })).resolves.toMatchObject({
      inventoryId: inventory.id,
      inventorySlot: 1,
    });
  });

  it("returns the neighbour moves a repair of the inventory made", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const inventory = await addInventory({ db, namespaceId, posX: 0, posY: 0 });
    const tall = await addCard({ db, partitionId, content: "short" });
    const below = await addCard({ db, partitionId, content: "below" });
    await stowCards({ db, namespaceId, inventoryId: inventory.id, cardIds: [tall], slot: 0 });
    await stowCards({ db, namespaceId, inventoryId: inventory.id, cardIds: [below], slot: 6 });
    // Grow the top card behind the API's back so it now covers the cell below it.
    await db
      .update(cardTable)
      .set({ content: "line\n".repeat(20) })
      .where(eq(cardTable.id, tall));

    const response = await POST(
      event(
        db,
        namespaceId,
        jsonRequest({ partitionId, content: "new", inventoryId: inventory.id }),
      ),
    );

    const created = await response.json();
    const moved = await getCard({ db, partitionId, cardId: below });
    expect(moved?.inventorySlot).not.toBe(6);
    expect(created.placements).toEqual(
      expect.arrayContaining([
        { cardId: below, inventoryId: inventory.id, slot: moved?.inventorySlot },
        { cardId: created.id, inventoryId: inventory.id, slot: created.inventory.slot },
      ]),
    );
  });

  it("returns no placements for a card created on the canvas", async () => {
    const { db, namespaceId, partitionId } = await setup();

    const response = await POST(
      event(db, namespaceId, jsonRequest({ partitionId, content: "canvas" })),
    );

    await expect(response.json()).resolves.toMatchObject({ inventory: null, placements: [] });
  });

  it("creates no card when the inventory is not this namespace's", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    const foreign = await addInventory({ db, namespaceId: otherId, posX: 0, posY: 0 });

    await expectHttpRejection(
      POST(
        event(db, namespaceId, jsonRequest({ partitionId, content: "x", inventoryId: foreign.id })),
      ),
      400,
      "Inventory not found in namespace",
    );
    await expect(getAllCards({ db, partitionId })).resolves.toEqual([]);
  });

  it("creates a trimmed card in a namespace partition", async () => {
    const { db, namespaceId, partitionId } = await setup();

    const response = await POST(
      event(
        db,
        namespaceId,
        jsonRequest({ partitionId, content: "  New card  ", posX: 24, posY: 48 }),
      ),
    );

    expect(response.status).toBe(200);
    const { id } = await response.json();
    await expect(getCard({ db, partitionId, cardId: id })).resolves.toMatchObject({
      content: "New card",
      posX: 24,
      posY: 48,
    });
  });

  it("puts a card on the namespace's default layer when none is requested", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const defaultLayer = await getDefaultLayer({ db, namespaceId });

    const response = await POST(
      event(db, namespaceId, jsonRequest({ partitionId, content: "Unlayered" })),
    );

    expect(await response.json()).toMatchObject({ layerId: defaultLayer!.id });
  });

  it("stacks a card above its layer's cards when zIndex is omitted", async () => {
    const { db, namespaceId, partitionId } = await setup();
    await addCard({ db, partitionId, content: "Below", zIndex: 7 });

    const response = await POST(
      event(db, namespaceId, jsonRequest({ partitionId, content: "On top" })),
    );

    const created = await response.json();
    expect(created.zIndex).toBe(8);
    await expect(getCard({ db, partitionId, cardId: created.id })).resolves.toMatchObject({
      zIndex: 8,
    });
  });

  it("keeps an explicit zIndex", async () => {
    const { db, namespaceId, partitionId } = await setup();
    await addCard({ db, partitionId, content: "Below", zIndex: 7 });

    const response = await POST(
      event(db, namespaceId, jsonRequest({ partitionId, content: "Placed", zIndex: 3 })),
    );

    expect(await response.json()).toMatchObject({ zIndex: 3 });
  });

  it("puts a card on the requested layer", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const { id: layerId } = await addLayer({ db, namespaceId, name: "Draft" });

    const response = await POST(
      event(db, namespaceId, jsonRequest({ partitionId, content: "Layered", layerId })),
    );

    const { id } = await response.json();
    await expect(getCard({ db, partitionId, cardId: id })).resolves.toMatchObject({ layerId });
  });

  it("rejects a layer from another namespace", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    const { id: foreignLayer } = await addLayer({ db, namespaceId: otherId, name: "Theirs" });

    await expectHttpRejection(
      POST(
        event(
          db,
          namespaceId,
          jsonRequest({ partitionId, content: "Nope", layerId: foreignLayer }),
        ),
      ),
      400,
      "Layer not found in namespace",
    );
  });

  it("adds a new card to the requested scope", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const scopeId = await addScope({ db, name: "Current" });

    const response = await POST(
      event(db, namespaceId, jsonRequest({ partitionId, content: "Scoped card", scopeId })),
    );

    const { id } = await response.json();
    await expect(getScopeRelsByCards({ db, cardIds: [id] })).resolves.toEqual([
      { scopeId, cardId: id },
    ]);
  });

  it("rejects a missing scope without creating the card", async () => {
    const { db, namespaceId, partitionId } = await setup();

    await expectHttpRejection(
      POST(
        event(
          db,
          namespaceId,
          jsonRequest({ partitionId, content: "Scoped card", scopeId: "missing" }),
        ),
      ),
      400,
      "Scope not found",
    );
    await expect(getAllCards({ db, partitionId })).resolves.toHaveLength(0);
  });

  it.each(["scopeId", "layerId", "inventoryId"])(
    "rejects an empty %s instead of falling back to a default",
    async (key) => {
      const { db, namespaceId, partitionId } = await setup();

      await expectHttpRejection(
        POST(event(db, namespaceId, jsonRequest({ partitionId, content: "Card", [key]: "" }))),
        400,
        `${key} must be a non-empty string`,
      );
      await expect(getAllCards({ db, partitionId })).resolves.toHaveLength(0);
    },
  );

  it("rejects blank card content", async () => {
    const { db, namespaceId, partitionId } = await setup();

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ partitionId, content: "   " }))),
      400,
      "content must not be empty",
    );
  });

  it("rejects partitions outside the namespace", async () => {
    const { db, namespaceId } = await setup();
    const otherNamespaceId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherNamespaceId, name: "Base", isDefault: true });
    const otherPartitionId = await addPartition({
      db,
      namespaceId: otherNamespaceId,
      name: "Other",
    });

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ partitionId: otherPartitionId, content: "Nope" }))),
      400,
      "Partition not found in namespace",
    );
  });
});

describe("PATCH /[namespaceId]/api/cards", () => {
  it("updates card positions for cards in the namespace", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const cardId = await addCard({ db, partitionId, content: "Move me", posX: 0, posY: 0 });

    const response = await PATCH(
      event(db, namespaceId, jsonRequest({ positions: [{ cardId, posX: 72, posY: 96 }] })),
    );

    expect(response.status).toBe(200);
    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({
      posX: 72,
      posY: 96,
    });
  });

  it("rejects duplicate card ids before updating", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const cardId = await addCard({ db, partitionId, content: "Still", posX: 0, posY: 0 });

    await expectHttpRejection(
      PATCH(
        event(
          db,
          namespaceId,
          jsonRequest({
            positions: [
              { cardId, posX: 24, posY: 24 },
              { cardId, posX: 48, posY: 48 },
            ],
          }),
        ),
      ),
      400,
      "cardId must be unique",
    );

    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({ posX: 0, posY: 0 });
  });

  it("rejects cards outside the namespace without updating local cards", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const localCardId = await addCard({ db, partitionId, content: "Local", posX: 0, posY: 0 });
    const otherNamespaceId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherNamespaceId, name: "Base", isDefault: true });
    const otherPartitionId = await addPartition({
      db,
      namespaceId: otherNamespaceId,
      name: "Other",
    });
    const otherCardId = await addCard({ db, partitionId: otherPartitionId, content: "Other" });

    await expectHttpRejection(
      PATCH(
        event(
          db,
          namespaceId,
          jsonRequest({
            positions: [
              { cardId: localCardId, posX: 24, posY: 24 },
              { cardId: otherCardId, posX: 48, posY: 48 },
            ],
          }),
        ),
      ),
      400,
      "Some cards do not belong to this namespace",
    );

    await expect(getCard({ db, partitionId, cardId: localCardId })).resolves.toMatchObject({
      posX: 0,
      posY: 0,
    });
  });
});

describe("DELETE /[namespaceId]/api/cards", () => {
  it("deletes cards belonging to the namespace", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const cardId = await addCard({ db, partitionId, content: "Gone" });

    const response = await DELETE(event(db, namespaceId, jsonRequest({ cardIds: [cardId] })));

    expect(response.status).toBe(200);
    await expect(getAllCards({ db, partitionId })).resolves.toHaveLength(0);
  });

  it("rejects cards outside the namespace", async () => {
    const { db, namespaceId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });
    const foreignCard = await addCard({ db, partitionId: otherPartition, content: "Not mine" });

    await expectHttpRejection(
      DELETE(event(db, namespaceId, jsonRequest({ cardIds: [foreignCard] }))),
      400,
      "Some cards do not belong to this namespace",
    );
  });

  it("rejects an empty cardIds array", async () => {
    const { db, namespaceId } = await setup();

    await expectHttpRejection(
      DELETE(event(db, namespaceId, jsonRequest({ cardIds: [] }))),
      400,
      "cardIds must have at least 1 item",
    );
  });
});

afterEach(() => vi.restoreAllMocks());

async function capture(db: DB) {
  const history = await installCapturePrototype(db as unknown as SourceDB),
    hooks = history.hooks("http-card-placement");
  const recording: CardPlacementActionRecording = {
    id: "http-card-placement-root",
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => {
        throw Error("Unexpected identity");
      },
      now: () => {
        throw Error("Unexpected clock");
      },
    }),
    persistence: {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    },
  };
  return { history, recording };
}

it.each([false, true])(
  "records the actual HTTP position request for a stored card=%s",
  async (stored) => {
    const { db, namespaceId, partitionId } = await setup(),
      cardId = await addCard({ db, partitionId, content: "Move me", posX: 12, posY: 24 }),
      inventory = await addInventory({ db, namespaceId, posX: 10, posY: 20 });
    if (stored)
      await stowCards({ db, namespaceId, inventoryId: inventory.id, cardIds: [cardId], slot: 0 });
    const { history, recording } = await capture(db),
      original = cardService.updatePositions;
    vi.spyOn(cardService, "updatePositions").mockImplementation((db, context, namespaceId, body) =>
      original(db, context, namespaceId, body, recording),
    );
    const body = { positions: [{ cardId, posX: 99999.6, posY: -20.6 }] },
      response = await PATCH(event(db, namespaceId, jsonRequest(body)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(await getCard({ db, partitionId, cardId })).toMatchObject({
      posX: 5600,
      posY: 0,
      inventoryId: stored ? inventory.id : null,
      inventorySlot: stored ? 0 : null,
    });
    const runs = await history.runs();
    expect(runs).toHaveLength(1);
    expect(JSON.parse(runs[0].invocation!)).toEqual({
      id: "http-card-placement-root",
      kind: "cards.updatePositions",
      contractVersion: 3,
      input: { args: { namespaceId }, body },
    });
    await history.verify();
  },
);

it("does not select position recording from request fields", async () => {
  const { db, namespaceId, partitionId } = await setup(),
    cardId = await addCard({ db, partitionId, content: "Move me" });
  const response = await PATCH(
    event(
      db,
      namespaceId,
      jsonRequest({
        positions: [{ cardId, posX: 10, posY: 20 }],
        recording: { id: "untrusted" },
        contractVersion: 99,
      }),
    ),
  );
  expect(await response.json()).toEqual({ ok: true });
  expect(await getCard({ db, partitionId, cardId })).toMatchObject({ posX: 10, posY: 20 });
});
