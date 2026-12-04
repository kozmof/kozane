import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createActionBindings } from "@kozane/core/actions";
import * as cardService from "../../../../../services/cards.js";
import type { CardUpdateActionRecording } from "../../../../../db/card-update-actions.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../../../core/src/database.js";
import { installCapturePrototype } from "../../../../../test-utils/action-capture.js";
import { addInventory, stowCards } from "$db/api/inventory.js";
import { addPartition } from "$db/api/partition.js";
import { addCard, getCard } from "$db/api/card.js";
import { addNamespace } from "$db/api/namespace.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../../test-utils/db.js";
import { DELETE, PATCH } from "./+server.js";
import { addLayer } from "$db/api/layer.js";

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/namespace-1/api/cards/card-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function event(db: DB, namespaceId: string, cardId: string, request: Request) {
  return { locals: { db }, params: { namespaceId, cardId }, request } as never;
}

async function expectHttpRejection(value: unknown, status: number, message: string) {
  await expect(Promise.resolve(value)).rejects.toMatchObject({ status, body: { message } });
}

async function setup() {
  const db = await createTestDB();
  const namespaceId = await addNamespace({ db, name: "Namespace" });
  await addLayer({ db, namespaceId: namespaceId, name: "Base", isDefault: true });
  const partitionId = await addPartition({ db, namespaceId, name: "General", isDefault: true });
  const cardId = await addCard({ db, partitionId, content: "Original" });
  return { db, namespaceId, partitionId, cardId };
}

describe("PATCH /[namespaceId]/api/cards/[cardId]", () => {
  it("updates card content", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();

    const response = await PATCH(
      event(db, namespaceId, cardId, jsonRequest({ content: "  Updated  " })),
    );

    expect(response.status).toBe(200);
    // The response carries the stored text, so the board does not have to guess it.
    await expect(response.json()).resolves.toMatchObject({ content: "Updated" });
    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({
      content: "Updated",
    });
  });

  it("updates card position", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();

    await PATCH(event(db, namespaceId, cardId, jsonRequest({ posX: 48, posY: 72 })));

    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({
      posX: 48,
      posY: 72,
    });
  });

  it("rounds a fractional position before storing it", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();

    await PATCH(event(db, namespaceId, cardId, jsonRequest({ posX: 48.6, posY: 72.2 })));

    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({
      posX: 49,
      posY: 72,
    });
  });

  it("leaves the card untouched when a later check in the request fails", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();

    await expectHttpRejection(
      PATCH(event(db, namespaceId, cardId, jsonRequest({ content: "Changed", layerId: "nope" }))),
      400,
      "New layer not found in namespace",
    );
    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({
      content: "Original",
    });
  });

  it("updates card stacking order", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();
    await PATCH(event(db, namespaceId, cardId, jsonRequest({ zIndex: 42 })));
    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({ zIndex: 42 });
  });

  it("rejects a non-integer card stacking order", async () => {
    const { db, namespaceId, cardId } = await setup();
    await expectHttpRejection(
      PATCH(event(db, namespaceId, cardId, jsonRequest({ zIndex: 1.5 }))),
      400,
      "zIndex must be an integer",
    );
  });

  it("updates card width", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();
    await PATCH(event(db, namespaceId, cardId, jsonRequest({ width: 360 })));
    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({ width: 360 });
  });

  it("clears card width when it is sent as null", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();
    await PATCH(event(db, namespaceId, cardId, jsonRequest({ width: 360 })));

    await PATCH(event(db, namespaceId, cardId, jsonRequest({ width: null })));

    // Null restores `ui.defaultCardWidth` rather than retaining the previously pinned width.
    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({ width: null });
  });

  it("rejects a non-integer card width", async () => {
    const { db, namespaceId, cardId } = await setup();
    await expectHttpRejection(
      PATCH(event(db, namespaceId, cardId, jsonRequest({ width: 210.5 }))),
      400,
      "width must be an integer",
    );
  });

  it("rejects a card width outside the allowed range", async () => {
    const { db, namespaceId, cardId } = await setup();
    await expectHttpRejection(
      PATCH(event(db, namespaceId, cardId, jsonRequest({ width: 39 }))),
      400,
      "width must be between 40 and 1200",
    );
    await expectHttpRejection(
      PATCH(event(db, namespaceId, cardId, jsonRequest({ width: 1201 }))),
      400,
      "width must be between 40 and 1200",
    );
  });

  it("moves card to another partition in the same namespace", async () => {
    const { db, namespaceId, cardId } = await setup();
    const otherPartitionId = await addPartition({ db, namespaceId, name: "Other" });

    await PATCH(event(db, namespaceId, cardId, jsonRequest({ partitionId: otherPartitionId })));

    const card = await getCard({ db, partitionId: otherPartitionId, cardId });
    expect(card).toBeDefined();
  });

  it("rejects blank content", async () => {
    const { db, namespaceId, cardId } = await setup();

    await expectHttpRejection(
      PATCH(event(db, namespaceId, cardId, jsonRequest({ content: "   " }))),
      400,
      "content must not be empty",
    );
  });

  it("rejects a partition from another namespace", async () => {
    const { db, namespaceId, cardId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });

    await expectHttpRejection(
      PATCH(event(db, namespaceId, cardId, jsonRequest({ partitionId: otherPartition }))),
      400,
      "New partition not found in namespace",
    );
  });

  it("rejects a card that does not belong to the namespace", async () => {
    const { db, namespaceId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });
    const foreignCard = await addCard({ db, partitionId: otherPartition, content: "Alien" });

    await expectHttpRejection(
      PATCH(event(db, namespaceId, foreignCard, jsonRequest({ content: "Nope" }))),
      404,
      "Card not found",
    );
  });

  it("moves the card to another layer of the namespace", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();
    const { id: layerId } = await addLayer({ db, namespaceId, name: "Draft" });

    const response = await PATCH(event(db, namespaceId, cardId, jsonRequest({ layerId })));

    expect(response.status).toBe(200);
    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({ layerId });
  });

  it("restacks a card moved to another layer above that layer's cards", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();
    const { id: layerId } = await addLayer({ db, namespaceId, name: "Draft" });
    await addCard({ db, partitionId, layerId, content: "Resident", zIndex: 7 });

    const response = await PATCH(event(db, namespaceId, cardId, jsonRequest({ layerId })));

    await expect(response.json()).resolves.toEqual({
      ok: true,
      stacking: [{ cardId, zIndex: 8 }],
    });
    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({
      layerId,
      zIndex: 8,
    });
  });

  it("applies an explicit zIndex after the layer restack", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();
    const { id: layerId } = await addLayer({ db, namespaceId, name: "Draft" });
    await addCard({ db, partitionId, layerId, content: "Resident", zIndex: 7 });

    const response = await PATCH(
      event(db, namespaceId, cardId, jsonRequest({ layerId, zIndex: 2 })),
    );

    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({
      layerId,
      zIndex: 2,
    });
    // The response reports the stored value, not the restack the explicit zIndex replaced.
    await expect(response.json()).resolves.toMatchObject({ stacking: [{ cardId, zIndex: 2 }] });
  });

  it("answers an empty stacking list when the layer is unchanged", async () => {
    const { db, namespaceId, cardId } = await setup();

    const response = await PATCH(event(db, namespaceId, cardId, jsonRequest({ posX: 10 })));

    await expect(response.json()).resolves.toEqual({ ok: true, stacking: [] });
  });

  it("rejects a layer from another namespace", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();
    const before = await getCard({ db, partitionId, cardId });
    const otherNamespaceId = await addNamespace({ db, name: "Other" });
    const { id: foreignLayer } = await addLayer({
      db,
      namespaceId: otherNamespaceId,
      name: "Theirs",
      isDefault: true,
    });

    await expectHttpRejection(
      PATCH(event(db, namespaceId, cardId, jsonRequest({ layerId: foreignLayer }))),
      400,
      "New layer not found in namespace",
    );
    await expect(getCard({ db, partitionId, cardId })).resolves.toMatchObject({
      layerId: before!.layerId,
    });
  });

  it("rejects a request with no updatable fields", async () => {
    const { db, namespaceId, cardId } = await setup();

    await expectHttpRejection(
      PATCH(event(db, namespaceId, cardId, jsonRequest({}))),
      400,
      "No fields to update",
    );
  });
});

describe("DELETE /[namespaceId]/api/cards/[cardId]", () => {
  it("deletes a card in the namespace", async () => {
    const { db, namespaceId, partitionId, cardId } = await setup();

    const response = await DELETE(event(db, namespaceId, cardId, new Request("http://localhost/")));

    expect(response.status).toBe(200);
    await expect(getCard({ db, partitionId, cardId })).resolves.toBeUndefined();
  });

  it("rejects a card that does not belong to the namespace", async () => {
    const { db, namespaceId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });
    const foreignCard = await addCard({ db, partitionId: otherPartition, content: "Alien" });

    await expectHttpRejection(
      DELETE(event(db, namespaceId, foreignCard, new Request("http://localhost/"))),
      404,
      "Card not found",
    );
  });
});

afterEach(() => vi.restoreAllMocks());
async function updateCapture(db: DB, filename?: string) {
  const history = await installCapturePrototype(db as unknown as SourceDB, {
      version: 1,
      entries: filename
        ? [{ name: `.kozane/assets/images/${filename}`, byteLength: 3, sha256: "a".repeat(64) }]
        : [],
    }),
    hooks = history.hooks("http-update"),
    now = vi.fn(() => 1700000000);
  const recording: CardUpdateActionRecording = {
    id: "http-update-root",
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => {
        throw Error("Unexpected entity allocation");
      },
      now,
    }),
    persistence: {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    },
  };
  return { history, recording, now };
}
it.each(["text", "fields", "refit"] as const)(
  "records the actual HTTP %s edit and complete reply",
  async (kind) => {
    const { db, namespaceId, partitionId, cardId } = await setup(),
      targetLayer = (await addLayer({ db, namespaceId, name: "Draft" })).id,
      targetPartition = await addPartition({ db, namespaceId, name: "Archive" }),
      inventory = await addInventory({ db, namespaceId, posX: 10, posY: 20 });
    await addCard({ db, partitionId, layerId: targetLayer, content: "Resident", zIndex: 7 });
    if (kind === "refit") {
      const neighbor = await addCard({ db, partitionId, content: "Neighbor" });
      await stowCards({ db, namespaceId, inventoryId: inventory.id, cardIds: [cardId], slot: 0 });
      await stowCards({ db, namespaceId, inventoryId: inventory.id, cardIds: [neighbor], slot: 6 });
    }
    const { history, recording, now } = await updateCapture(db),
      original = cardService.update;
    vi.spyOn(cardService, "update").mockImplementation((db, context, namespaceId, cardId, body) =>
      original(db, context, namespaceId, cardId, body, recording),
    );
    const long = "Line\n".repeat(10).trim(),
      body =
        kind === "text"
          ? { content: " Updated " }
          : kind === "fields"
            ? {
                partitionId: targetPartition,
                layerId: targetLayer,
                zIndex: 2,
                width: null,
                posX: 99999.6,
                posY: -20.6,
              }
            : { content: long },
      response = await PATCH(event(db, namespaceId, cardId, jsonRequest(body)));
    const expected =
      kind === "text"
        ? { ok: true, stacking: [], content: "Updated" }
        : kind === "fields"
          ? { ok: true, stacking: [{ cardId, zIndex: 2 }] }
          : {
              ok: true,
              stacking: [],
              content: long,
              inventory: { id: inventory.id, slot: 1 },
              placements: [{ cardId, inventoryId: inventory.id, slot: 1 }],
            };
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expected);
    expect(now).toHaveBeenCalledTimes(kind === "fields" ? 0 : 1);
    if (kind === "fields")
      expect(await getCard({ db, partitionId: targetPartition, cardId })).toMatchObject({
        layerId: targetLayer,
        zIndex: 2,
        width: null,
        posX: 5600,
        posY: 0,
      });
    const runs = await history.runs();
    expect(runs).toHaveLength(1);
    expect(JSON.parse(runs[0].invocation!)).toEqual({
      id: "http-update-root",
      kind: "cards.update",
      contractVersion: 3,
      input: { args: { namespaceId, cardId }, body },
    });
    expect(Object.values(JSON.parse(runs[0].generated!))).toEqual(
      kind === "fields" ? [] : [{ type: "clock", value: 1700000000 }],
    );
    await history.verify();
  },
);
it("completes an edited image upload before capture publication", async () => {
  const { db, namespaceId, cardId } = await setup(),
    filename = "01900000-0000-7000-8000-000000000010.svg";
  await db.run(
    sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at,installed_at) VALUES(${filename},3,${"a".repeat(64)},'installed',9007199254740993,9223372036854775807)`,
  );
  const { history, recording } = await updateCapture(db, filename),
    complete = recording.persistence.complete;
  Object.assign(recording.persistence, {
    complete: async (...args: Parameters<typeof complete>) => {
      expect(
        (
          await args[0].values(sql`SELECT state FROM local_image_upload WHERE filename=${filename}`)
        )[0][0],
      ).toBe("completed");
      await complete(...args);
    },
  });
  const original = cardService.update;
  vi.spyOn(cardService, "update").mockImplementation((db, context, namespaceId, cardId, body) =>
    original(db, context, namespaceId, cardId, body, recording),
  );
  const content = "kozane-image:/api/images/" + filename,
    response = await PATCH(event(db, namespaceId, cardId, jsonRequest({ content })));
  expect(await response.json()).toEqual({ ok: true, stacking: [], content });
  const pin = (
    await db.values(
      sql`SELECT state,CAST(created_at AS TEXT),CAST(installed_at AS TEXT),typeof(completed_at) FROM local_image_upload WHERE filename=${filename}`,
    )
  )[0];
  expect([pin[0], pin[1], pin[2], pin[3]]).toEqual([
    "completed",
    "9007199254740993",
    "9223372036854775807",
    "integer",
  ]);
  await history.verify();
});
it("does not select update recording or clocks from request fields", async () => {
  const { db, namespaceId, partitionId, cardId } = await setup(),
    response = await PATCH(
      event(
        db,
        namespaceId,
        cardId,
        jsonRequest({
          content: "Changed",
          recording: { id: "untrusted" },
          clock: 0,
          contractVersion: 99,
        }),
      ),
    );
  expect(await response.json()).toEqual({ ok: true, stacking: [], content: "Changed" });
  expect(await getCard({ db, partitionId, cardId })).toMatchObject({ content: "Changed" });
});
it("records the actual HTTP single-card deletion", async () => {
  const { db, namespaceId, cardId } = await setup(),
    { history, recording, now } = await updateCapture(db),
    original = cardService.removeOne;
  vi.spyOn(cardService, "removeOne").mockImplementation(
    (db, context, namespaceId, cardId, _recording, local) =>
      original(db, context, namespaceId, cardId, recording, local),
  );
  const response = await DELETE(
    event(db, namespaceId, cardId, new Request("http://localhost", { method: "DELETE" })),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(now).not.toHaveBeenCalled();
  const runs = await history.runs();
  expect(JSON.parse(runs[0].invocation!)).toMatchObject({
    kind: "cards.removeOne",
    contractVersion: 3,
    input: { args: { namespaceId, cardId } },
  });
  await history.verify();
});
