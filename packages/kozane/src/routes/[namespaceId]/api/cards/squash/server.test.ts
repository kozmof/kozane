import { afterEach, describe, expect, it, vi } from "vitest";
import { createActionBindings } from "@kozane/core/actions";
import * as cardService from "../../../../../services/cards.js";
import type { CardSquashActionRecording } from "../../../../../db/card-squash-actions.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../../../core/src/database.js";
import { installCapturePrototype } from "../../../../../test-utils/action-capture.js";
import { addPartition } from "$db/api/partition.js";
import { addCard, getCard } from "$db/api/card.js";
import { addLayer } from "$db/api/layer.js";
import { addNamespace } from "$db/api/namespace.js";
import { BATCH_MAX } from "../../../../../lib/constants.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../../test-utils/db.js";
import { POST } from "./+server.js";

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/namespace-1/api/cards/squash", {
    method: "POST",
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
  const cardId = await addCard({
    db,
    partitionId,
    content: "First thought. Second thought",
    posX: 240,
    posY: 120,
  });
  return { db, namespaceId, partitionId, layerId, cardId };
}

describe("POST /[namespaceId]/api/cards/squash", () => {
  it("answers with the stored pieces and removes the card", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();

    const response = await POST(event(db, namespaceId, jsonRequest({ cardId })));

    expect(response.status).toBe(200);
    const { cards } = await response.json();
    expect(cards).toEqual([
      expect.objectContaining({ content: "First thought", posX: 240, posY: 120, glueId: null }),
      expect.objectContaining({ content: "Second thought", posX: 520, posY: 120, glueId: null }),
    ]);
    await expect(getCard({ db, partitionId, cardId })).resolves.toBeUndefined();
  });

  it("rejects a card that does not belong to the namespace", async () => {
    const { db, namespaceId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });
    const foreign = await addCard({ db, partitionId: otherPartition, content: "One. Two" });

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ cardId: foreign }))),
      400,
      "Card not found in namespace",
    );
  });

  it("rejects a card whose text does not split", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const cardId = await addCard({ db, partitionId, content: "One indivisible thought" });

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ cardId }))),
      400,
      "Card text does not split into more than one card",
    );
  });

  it("rejects a card that splits into more cards than one request may carry", async () => {
    const { db, namespaceId, partitionId } = await setup();
    const cardId = await addCard({
      db,
      partitionId,
      content: Array.from({ length: BATCH_MAX + 1 }, (_, i) => `Piece ${i}`).join(". "),
    });

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ cardId }))),
      400,
      `Card text splits into more than ${BATCH_MAX} cards`,
    );
  });

  it("rejects a missing cardId", async () => {
    const { db, namespaceId } = await setup();

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({}))),
      400,
      "cardId is required",
    );
  });
});

afterEach(() => vi.restoreAllMocks());
it("records the actual HTTP split with bound identities, one clock and complete replies", async () => {
  const { db, namespaceId, partitionId, layerId, cardId } = await setup(),
    history = await installCapturePrototype(db as unknown as SourceDB),
    hooks = history.hooks("http-squash"),
    ids = ["http-inventory", "http-piece-0", "http-piece-1"],
    clock = 1700000000;
  let next = 0;
  const allocate = vi.fn(() => ids[next++]),
    now = vi.fn(() => clock),
    recording: CardSquashActionRecording = {
      id: "http-squash-root",
      bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
      persistence: {
        enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
        leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
        complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
      },
    };
  const original = cardService.squash;
  vi.spyOn(cardService, "squash").mockImplementation((db, context, namespaceId, body) =>
    original(db, context, namespaceId, body, recording),
  );
  const body = { cardId },
    response = await POST(event(db, namespaceId, jsonRequest(body))),
    stamp = new Date(clock * 1000).toISOString();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    inventory: { id: ids[0], namespaceId, name: "Squash 1", posX: 240, posY: 120 },
    cards: ["First thought", "Second thought"].map((content, index) => ({
      id: ids[index + 1],
      partitionId,
      layerId,
      taskspaceId: null,
      content,
      width: null,
      zIndex: index + 1,
      posX: 240 + 280 * index,
      posY: 120,
      createdAt: stamp,
      updatedAt: stamp,
      inventory: { id: ids[0], slot: index },
      glueId: null,
    })),
    stacking: [],
  });
  expect(await getCard({ db, partitionId, cardId })).toBeUndefined();
  expect(allocate).toHaveBeenCalledTimes(3);
  expect(now).toHaveBeenCalledTimes(1);
  const runs = await history.runs();
  expect(runs).toHaveLength(1);
  expect(JSON.parse(runs[0].invocation!)).toEqual({
    id: "http-squash-root",
    kind: "cards.squash",
    contractVersion: 3,
    input: { args: { namespaceId }, body },
  });
  const generated = Object.values(JSON.parse(runs[0].generated!));
  expect(generated).toEqual(
    expect.arrayContaining([
      ...ids.map((value) => ({ type: "entity-id", value })),
      { type: "clock", value: clock },
    ]),
  );
  expect(generated).toHaveLength(4);
  await history.verify();
});
it("does not select squash recording or clocks from request fields", async () => {
  const { db, namespaceId, cardId } = await setup(),
    response = await POST(
      event(
        db,
        namespaceId,
        jsonRequest({ cardId, recording: { id: "untrusted" }, clock: 0, contractVersion: 99 }),
      ),
    ),
    reply = await response.json(),
    ids = [reply.inventory.id, ...reply.cards.map((card: { id: string }) => card.id)];
  expect(new Set(ids).size).toBe(3);
  for (const id of ids)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
