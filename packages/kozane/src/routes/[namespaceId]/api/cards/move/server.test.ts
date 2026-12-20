import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { bindCapturedServiceFixture } from "../../../../../test-utils/service-action-capture.js";
import { readActionHistoryRoot } from "@kozane/core/actions";
import { addPartition } from "$db/api/partition.js";
import { addCard, getCardPartitionNames } from "$db/api/card.js";
import { addNamespace } from "$db/api/namespace.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../../test-utils/db.js";
import { POST } from "./+server.js";
import { addLayer } from "$db/api/layer.js";

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/src-namespace/api/cards/move", {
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
  const srcId = await addNamespace({ db, name: "Source" });
  await addLayer({ db, namespaceId: srcId, name: "Base", isDefault: true });
  const dstId = await addNamespace({ db, name: "Destination" });
  await addLayer({ db, namespaceId: dstId, name: "Base", isDefault: true });
  const srcPartition = await addPartition({
    db,
    namespaceId: srcId,
    name: "General",
    isDefault: true,
  });
  return { db, srcId, dstId, srcPartition };
}

async function setupCaptured() {
  const fixture = await setup();
  const history = bindCapturedServiceFixture(fixture.db);
  return { ...fixture, history };
}
describe("POST /[namespaceId]/api/cards/move", () => {
  it("moves cards to the target namespace and returns ok", async () => {
    const { db, srcId, dstId, srcPartition } = await setupCaptured();
    const cardId = await addCard({ db, partitionId: srcPartition, content: "Move me" });

    const response = await POST(
      event(db, srcId, jsonRequest({ cardIds: [cardId], targetNamespaceId: dstId })),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
    const rows = await getCardPartitionNames({ db, cardIds: [cardId] });
    expect(rows[0].partitionId).not.toBe(srcPartition);
  });

  it("rejects a target namespace that does not exist and leaves the cards in place", async () => {
    const { db, srcId, srcPartition } = await setupCaptured();
    const cardId = await addCard({ db, partitionId: srcPartition, content: "Stay" });

    await expectHttpRejection(
      POST(event(db, srcId, jsonRequest({ cardIds: [cardId], targetNamespaceId: "missing" }))),
      400,
      "Target namespace not found",
    );
    const rows = await getCardPartitionNames({ db, cardIds: [cardId] });
    expect(rows[0].partitionId).toBe(srcPartition);
  });

  it("rejects when targetNamespaceId equals the source namespace", async () => {
    const { db, srcId, srcPartition } = await setupCaptured();
    const cardId = await addCard({ db, partitionId: srcPartition, content: "Self-move" });

    await expectHttpRejection(
      POST(event(db, srcId, jsonRequest({ cardIds: [cardId], targetNamespaceId: srcId }))),
      400,
      "Target namespace must differ from source",
    );
  });

  it("rejects when cards do not belong to the source namespace", async () => {
    const { db, srcId, dstId } = await setupCaptured();
    const otherId = await addNamespace({ db, name: "Third" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });
    const foreignCard = await addCard({ db, partitionId: otherPartition, content: "Not mine" });

    await expectHttpRejection(
      POST(event(db, srcId, jsonRequest({ cardIds: [foreignCard], targetNamespaceId: dstId }))),
      400,
      "Some cards do not belong to this namespace",
    );
  });

  it("rejects a missing targetNamespaceId", async () => {
    const { db, srcId, srcPartition } = await setupCaptured();
    const cardId = await addCard({ db, partitionId: srcPartition, content: "Card" });

    await expectHttpRejection(
      POST(event(db, srcId, jsonRequest({ cardIds: [cardId] }))),
      400,
      "targetNamespaceId is required",
    );
  });

  it("rejects a missing cardIds array", async () => {
    const { db, srcId, dstId } = await setupCaptured();

    await expectHttpRejection(
      POST(event(db, srcId, jsonRequest({ targetNamespaceId: dstId }))),
      400,
      "cardIds must be an array",
    );
  });
});

afterEach(() => vi.restoreAllMocks());
it.each([false, true])(
  "records the actual HTTP namespace move with matching targets=%s",
  async (matching) => {
    const { db, srcId, dstId, srcPartition } = await setup();
    let sourceLayer: string | undefined;
    if (matching) await addPartition({ db, namespaceId: dstId, name: "General", isDefault: true });
    else sourceLayer = (await addLayer({ db, namespaceId: srcId, name: " Sketch " })).id;
    const cardId = await addCard({
        db,
        partitionId: srcPartition,
        layerId: sourceLayer,
        content: "Move me",
      }),
      history = bindCapturedServiceFixture(db);
    const body = { cardIds: [cardId], targetNamespaceId: dstId },
      response = await POST(event(db, srcId, jsonRequest(body)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const moved = (
      await db.values(
        sql`SELECT p.namespace_id,p.name,l.name,c.partition_id,c.layer_id FROM card c JOIN partition p ON p.id=c.partition_id JOIN layer l ON l.id=c.layer_id WHERE c.id=${cardId}`,
      )
    )[0];
    expect([moved[0], moved[1], moved[2]]).toEqual([
      dstId,
      "General",
      matching ? "Base" : " Sketch ",
    ]);
    const ids = Object.values(history.groups[0].generated).map((binding) => {
      expect(binding.type).toBe("entity-id");
      return String(binding.value);
    });
    expect(ids).toHaveLength(matching ? 0 : 2);
    if (!matching) expect([moved[3], moved[4]]).toEqual(ids);
    const runs = history.groups;
    expect(runs).toHaveLength(1);
    expect(runs[0].invocation).toEqual({
      id: expect.any(String),
      kind: "cards.move",
      contractVersion: 8,
      input: { args: { namespaceId: srcId }, body },
    });
    expect(Object.values(runs[0].generated)).toEqual(
      matching ? [] : ids.map((value) => ({ type: "entity-id", value })),
    );
    await history.verify();
  },
);
it("does not select move recording from request fields", async () => {
  const { db, srcId, dstId, srcPartition, history } = await setupCaptured(),
    cardId = await addCard({ db, partitionId: srcPartition, content: "Move me" });
  const response = await POST(
    event(
      db,
      srcId,
      jsonRequest({
        cardIds: [cardId],
        targetNamespaceId: dstId,
        recording: { id: "untrusted-root" },
        contractVersion: 99,
      }),
    ),
  );
  expect(await response.json()).toEqual({ ok: true });
  expect(history.groups).toHaveLength(1);
  expect(history.groups[0].invocation.id).not.toBe("untrusted-root");
  expect(await readActionHistoryRoot(db, history.groups[0].invocation.id)).not.toBeNull();
  await history.verify();
  const rows = await getCardPartitionNames({ db, cardIds: [cardId] });
  expect(rows[0].partitionId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});
