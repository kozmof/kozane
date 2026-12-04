import { createActionBindings } from "@kozane/core/actions";
import * as cardService from "../../../../../services/cards.js";
import type { CardPlacementActionRecording } from "../../../../../db/card-placement-actions.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../../../core/src/database.js";
import { installCapturePrototype } from "../../../../../test-utils/action-capture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addPartition } from "$db/api/partition.js";
import { addCard, getCard } from "$db/api/card.js";
import { addNamespace } from "$db/api/namespace.js";
import { addLayer } from "$db/api/layer.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../../test-utils/db.js";
import { PATCH } from "./+server.js";

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/namespace-1/api/cards/stacking", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function event(db: DB, namespaceId: string, request: Request) {
  return { locals: { db }, params: { namespaceId }, request } as never;
}

async function expectHttpRejection(value: unknown, status: number, message: string) {
  await expect(Promise.resolve(value)).rejects.toMatchObject({ status, body: { message } });
}

async function setup() {
  const db = await createTestDB();
  const namespaceId = await addNamespace({ db, name: "Namespace" });
  const { id: layerId } = await addLayer({ db, namespaceId, name: "Base", isDefault: true });
  const partitionId = await addPartition({ db, namespaceId, name: "General", isDefault: true });
  const lowId = await addCard({ db, partitionId, layerId, content: "Low", zIndex: 1 });
  const midId = await addCard({ db, partitionId, layerId, content: "Mid", zIndex: 2 });
  const highId = await addCard({ db, partitionId, layerId, content: "High", zIndex: 3 });
  return { db, namespaceId, partitionId, layerId, lowId, midId, highId };
}

describe("PATCH /[namespaceId]/api/cards/stacking", () => {
  it("brings a glue group to the front above the rest of the layer, keeping their order", async () => {
    const { db, namespaceId, partitionId, lowId, midId, highId } = await setup();

    const response = await PATCH(
      event(db, namespaceId, jsonRequest({ cardIds: [lowId, midId], direction: "front" })),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.stacking).toEqual(
      expect.arrayContaining([
        { cardId: lowId, zIndex: 4 },
        { cardId: midId, zIndex: 5 },
      ]),
    );
    await expect(getCard({ db, partitionId, cardId: lowId })).resolves.toMatchObject({ zIndex: 4 });
    await expect(getCard({ db, partitionId, cardId: midId })).resolves.toMatchObject({ zIndex: 5 });
    await expect(getCard({ db, partitionId, cardId: highId })).resolves.toMatchObject({
      zIndex: 3,
    });
  });

  it("sends a glue group to the back below the rest of the layer, keeping their order", async () => {
    const { db, namespaceId, partitionId, lowId, midId, highId } = await setup();

    const response = await PATCH(
      event(db, namespaceId, jsonRequest({ cardIds: [midId, highId], direction: "back" })),
    );

    expect(response.status).toBe(200);
    // Use zero as the floor so moving to the back also places the card behind untouched cards
    // with the default zIndex.
    await expect(getCard({ db, partitionId, cardId: midId })).resolves.toMatchObject({
      zIndex: -2,
    });
    await expect(getCard({ db, partitionId, cardId: highId })).resolves.toMatchObject({
      zIndex: -1,
    });
    await expect(getCard({ db, partitionId, cardId: lowId })).resolves.toMatchObject({ zIndex: 1 });
  });

  it("restacks each layer separately when a glue group spans more than one", async () => {
    const { db, namespaceId, partitionId, layerId, lowId } = await setup();
    const { id: otherLayerId } = await addLayer({ db, namespaceId, name: "Draft" });
    const otherId = await addCard({
      db,
      partitionId,
      layerId: otherLayerId,
      content: "Other layer",
      zIndex: 10,
    });

    const response = await PATCH(
      event(db, namespaceId, jsonRequest({ cardIds: [lowId, otherId], direction: "front" })),
    );

    expect(response.status).toBe(200);
    // Move each card above the top of its own layer. The other layer's only card is already
    // on top there, so it keeps its value.
    await expect(getCard({ db, partitionId, cardId: lowId })).resolves.toMatchObject({ zIndex: 4 });
    await expect(getCard({ db, partitionId, cardId: otherId })).resolves.toMatchObject({
      zIndex: 10,
    });
    expect(layerId).not.toBe(otherLayerId);
  });

  it("leaves a group already at the front unchanged, so repeating it does not drift", async () => {
    const { db, namespaceId, partitionId, midId, highId } = await setup();

    const response = await PATCH(
      event(db, namespaceId, jsonRequest({ cardIds: [midId, highId], direction: "front" })),
    );

    expect((await response.json()).stacking).toEqual([]);
    await expect(getCard({ db, partitionId, cardId: midId })).resolves.toMatchObject({ zIndex: 2 });
    await expect(getCard({ db, partitionId, cardId: highId })).resolves.toMatchObject({
      zIndex: 3,
    });
  });

  it("leaves a group already at the back unchanged", async () => {
    const { db, namespaceId, partitionId, lowId } = await setup();

    const response = await PATCH(
      event(db, namespaceId, jsonRequest({ cardIds: [lowId], direction: "back" })),
    );

    expect((await response.json()).stacking).toEqual([]);
    await expect(getCard({ db, partitionId, cardId: lowId })).resolves.toMatchObject({ zIndex: 1 });
  });

  it("still restacks a group that ties with another card at the edge", async () => {
    const { db, namespaceId, partitionId, layerId, highId } = await setup();
    const tiedId = await addCard({ db, partitionId, layerId, content: "Tied", zIndex: 3 });

    await PATCH(event(db, namespaceId, jsonRequest({ cardIds: [highId], direction: "front" })));

    await expect(getCard({ db, partitionId, cardId: highId })).resolves.toMatchObject({
      zIndex: 4,
    });
    await expect(getCard({ db, partitionId, cardId: tiedId })).resolves.toMatchObject({
      zIndex: 3,
    });
  });

  it("rejects cards that do not belong to the namespace", async () => {
    const { db, namespaceId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });
    const foreignCard = await addCard({ db, partitionId: otherPartition, content: "Alien" });

    await expectHttpRejection(
      PATCH(event(db, namespaceId, jsonRequest({ cardIds: [foreignCard], direction: "front" }))),
      400,
      "Some cards do not belong to this namespace",
    );
  });

  it("rejects an invalid direction", async () => {
    const { db, namespaceId, lowId } = await setup();

    await expectHttpRejection(
      PATCH(event(db, namespaceId, jsonRequest({ cardIds: [lowId], direction: "sideways" }))),
      400,
      'direction must be "front" or "back"',
    );
  });

  it("rejects a missing cardIds", async () => {
    const { db, namespaceId } = await setup();

    await expectHttpRejection(
      PATCH(event(db, namespaceId, jsonRequest({ direction: "front" }))),
      400,
      "cardIds must be an array",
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

it.each(["front", "back"] as const)(
  "records the actual HTTP %s stacking request",
  async (direction) => {
    const { db, namespaceId, partitionId, midId: cardId } = await setup(),
      { history, recording } = await capture(db),
      original = cardService.setStacking;
    vi.spyOn(cardService, "setStacking").mockImplementation((db, context, namespaceId, body) =>
      original(db, context, namespaceId, body, recording),
    );
    const body = { cardIds: [cardId], direction },
      response = await PATCH(event(db, namespaceId, jsonRequest(body))),
      zIndex = direction === "front" ? 4 : -1;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, stacking: [{ cardId, zIndex }] });
    expect(await getCard({ db, partitionId, cardId })).toMatchObject({ zIndex });
    const runs = await history.runs();
    expect(runs).toHaveLength(1);
    expect(JSON.parse(runs[0].invocation!)).toEqual({
      id: "http-card-placement-root",
      kind: "cards.setStacking",
      contractVersion: 3,
      input: { args: { namespaceId }, body },
    });
    await history.verify();
  },
);
