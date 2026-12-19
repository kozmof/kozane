import { afterEach, describe, expect, it, vi } from "vitest";
import { createActionBindings } from "@kozane/core/actions";
import * as glueService from "../../../../services/glues.js";
import type { GlueActionRecording } from "../../../../db/glue-actions.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../../core/src/database.js";
import { installCapturePrototype } from "../../../../test-utils/action-capture.js";
import { addPartition } from "$db/api/partition.js";
import { addCard } from "$db/api/card.js";
import { getGlueRelsByCards, glueCards } from "$db/api/glue.js";
import { addNamespace } from "$db/api/namespace.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../test-utils/db.js";
import { DELETE, POST } from "./+server.js";
import { addLayer } from "$db/api/layer.js";

afterEach(() => vi.restoreAllMocks());

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/namespace-1/api/glues", {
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
  await addLayer({ db, namespaceId: namespaceId, name: "Base", isDefault: true });
  const partitionId = await addPartition({ db, namespaceId, name: "General", isDefault: true });
  const cardId1 = await addCard({ db, partitionId, content: "A" });
  const cardId2 = await addCard({ db, partitionId, content: "B" });
  const cardId3 = await addCard({ db, partitionId, content: "C" });
  return { db, namespaceId, partitionId, cardId1, cardId2, cardId3 };
}

it.each(["create", "remove"] as const)(
  "records the actual HTTP %s request through trusted service hooks",
  async (operation) => {
    const { db, namespaceId, cardId1, cardId2, cardId3 } = await setup();
    await glueCards({ db, cardIds: [cardId1, cardId2] });
    const history = await installCapturePrototype(db as unknown as SourceDB),
      hooks = history.hooks("http-glue");
    const recording: GlueActionRecording = {
      id: "http-glue-root",
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          if (operation === "remove") throw Error("Unexpected identity");
          return "http-created-glue";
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
    if (operation === "create") {
      const original = glueService.create;
      vi.spyOn(glueService, "create").mockImplementation((db, context, namespaceId, body) =>
        original(db, context, namespaceId, body, recording),
      );
    } else {
      const original = glueService.remove;
      vi.spyOn(glueService, "remove").mockImplementation((db, context, namespaceId, body) =>
        original(db, context, namespaceId, body, recording),
      );
    }
    const cardIds = operation === "create" ? [cardId1, cardId3] : [cardId1];
    const response = await (operation === "create" ? POST : DELETE)(
      event(db, namespaceId, jsonRequest({ cardIds })),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(
      operation === "create"
        ? { glueId: "http-created-glue", clearedCardIds: [cardId2] }
        : { ok: true, clearedCardIds: [cardId1, cardId2] },
    );
    const rels = await getGlueRelsByCards({ db, cardIds: [cardId1, cardId2, cardId3] });
    expect(rels).toEqual(
      operation === "create"
        ? [
            { glueId: "http-created-glue", cardId: cardId1 },
            { glueId: "http-created-glue", cardId: cardId3 },
          ]
        : [],
    );
    expect(await history.runs()).toHaveLength(1);
    await history.verify();
  },
);

it("keeps request-supplied recording fields in the body without enabling capture", async () => {
  const { db, namespaceId, cardId1, cardId2 } = await setup();
  const response = await POST(
    event(
      db,
      namespaceId,
      jsonRequest({
        cardIds: [cardId1, cardId2],
        recording: { id: "untrusted" },
        contractVersion: 99,
      }),
    ),
  );
  expect((await response.json()).glueId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});

describe("POST /[namespaceId]/api/glues", () => {
  it("glues cards in the namespace and returns a glueId", async () => {
    const { db, namespaceId, cardId1, cardId2 } = await setup();

    const response = await POST(
      event(db, namespaceId, jsonRequest({ cardIds: [cardId1, cardId2] })),
    );

    expect(response.status).toBe(200);
    const { glueId } = await response.json();
    expect(typeof glueId).toBe("string");

    const rels = await getGlueRelsByCards({ db, cardIds: [cardId1, cardId2] });
    expect(rels).toHaveLength(2);
    expect(rels.every((r) => r.glueId === glueId)).toBe(true);
  });

  it("rejects fewer than 2 cardIds", async () => {
    const { db, namespaceId, cardId1 } = await setup();

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ cardIds: [cardId1] }))),
      400,
      "cardIds must have at least 2 items",
    );
  });

  it("rejects cards outside the namespace", async () => {
    const { db, namespaceId, cardId1 } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });
    const foreignCard = await addCard({ db, partitionId: otherPartition, content: "Alien" });

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ cardIds: [cardId1, foreignCard] }))),
      400,
      "Some cards do not belong to this namespace",
    );
  });

  it("rejects duplicate cardIds", async () => {
    const { db, namespaceId, cardId1 } = await setup();

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ cardIds: [cardId1, cardId1] }))),
      400,
      "cardIds must be unique",
    );
  });
});

describe("DELETE /[namespaceId]/api/glues", () => {
  it("unglues cards and returns cleared card ids", async () => {
    const { db, namespaceId, cardId1, cardId2 } = await setup();
    await POST(event(db, namespaceId, jsonRequest({ cardIds: [cardId1, cardId2] })));

    const response = await DELETE(
      event(db, namespaceId, jsonRequest({ cardIds: [cardId1, cardId2] })),
    );

    expect(response.status).toBe(200);
    const { clearedCardIds } = await response.json();
    expect(new Set(clearedCardIds)).toEqual(new Set([cardId1, cardId2]));
    const rels = await getGlueRelsByCards({ db, cardIds: [cardId1, cardId2] });
    expect(rels).toHaveLength(0);
  });

  it("rejects cards outside the namespace", async () => {
    const { db, namespaceId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });
    const foreignCard = await addCard({ db, partitionId: otherPartition, content: "Alien" });

    await expectHttpRejection(
      DELETE(event(db, namespaceId, jsonRequest({ cardIds: [foreignCard] }))),
      400,
      "Some cards do not belong to this namespace",
    );
  });
});
