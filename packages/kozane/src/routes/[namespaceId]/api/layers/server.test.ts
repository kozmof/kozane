import { afterEach, describe, expect, it, vi } from "vitest";
import { readActionHistoryRoot } from "@kozane/core/actions";
import { bindCapturedServiceFixture } from "../../../../test-utils/service-action-capture.js";
import { addLayer, getAllLayers } from "$db/api/layer.js";
import { addNamespace } from "$db/api/namespace.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../test-utils/db.js";
import { PATCH, POST } from "./+server.js";

afterEach(() => vi.restoreAllMocks());

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/namespace-1/api/layers", {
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
  await addLayer({ db, namespaceId, name: "Base", isDefault: true });
  const history = bindCapturedServiceFixture(db);
  return { db, namespaceId, history };
}

it.each(["create", "reorder"] as const)(
  "records the actual HTTP %s request through the bound host",
  async (operation) => {
    const { db, namespaceId, history } = await setup();
    const { id: draft } = await addLayer({ db, namespaceId, name: "Draft" });
    const [base] = await getAllLayers({ db, namespaceId });
    const body = operation === "create" ? { name: "  Recorded  " } : { layerIds: [draft, base.id] };
    const response = await (operation === "create" ? POST : PATCH)(
      event(db, namespaceId, jsonRequest(body)),
    );
    expect(response.status).toBe(200);
    const reply = await response.json();
    expect(reply).toMatchObject(
      operation === "create"
        ? { id: reply.id, name: "Recorded", position: 2, isDefault: false }
        : { ok: true },
    );
    expect(history.groups).toHaveLength(1);
    const group = history.groups[0];
    expect(group.invocation).toEqual({
      id: group.invocation.id,
      kind: `layers.${operation}`,
      contractVersion: 1,
      input: { args: { namespaceId }, body },
    });
    expect(await readActionHistoryRoot(db, group.invocation.id)).not.toBeNull();
    expect(Object.values(group.generated)).toEqual(
      operation === "create" ? [{ type: "entity-id", value: reply.id }] : [],
    );
    await history.verify();
  },
);

it("captures requests without taking recording options from body fields", async () => {
  const { db, namespaceId, history } = await setup();
  const response = await POST(
    event(
      db,
      namespaceId,
      jsonRequest({ name: "Ordinary", recording: { id: "untrusted" }, contractVersion: 99 }),
    ),
  );
  const reply = await response.json();
  expect(reply.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(history.groups).toHaveLength(1);
  const group = history.groups[0];
  expect(group.invocation.id).not.toBe("untrusted");
  expect(await readActionHistoryRoot(db, group.invocation.id)).not.toBeNull();
  await history.verify();
});

describe("POST /[namespaceId]/api/layers", () => {
  it("creates a layer on top of the existing ones", async () => {
    const { db, namespaceId } = await setup();

    const response = await POST(event(db, namespaceId, jsonRequest({ name: "  Draft  " })));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ name: "Draft", position: 1, isDefault: false });

    const layers = await getAllLayers({ db, namespaceId });
    expect(layers.map(({ name }) => name)).toEqual(["Base", "Draft"]);
  });

  it("rejects a blank name", async () => {
    const { db, namespaceId } = await setup();

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "   " }))),
      400,
      "name is required",
    );
  });

  it("rejects a duplicate layer name within the same namespace", async () => {
    const { db, namespaceId } = await setup();

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "Base" }))),
      409,
      'A layer named "Base" already exists',
    );
  });

  it("returns 404 for a nonexistent namespace", async () => {
    const { db } = await setup();

    await expectHttpRejection(
      POST(event(db, "nonexistent-namespace-id", jsonRequest({ name: "Draft" }))),
      404,
      "Namespace not found",
    );
  });
});

describe("PATCH /[namespaceId]/api/layers", () => {
  async function setupThree() {
    const { db, namespaceId } = await setup();
    const { id: draft } = await addLayer({ db, namespaceId, name: "Draft" });
    const { id: notes } = await addLayer({ db, namespaceId, name: "Notes" });
    const [base] = await getAllLayers({ db, namespaceId });
    return { db, namespaceId, base: base.id, draft, notes };
  }

  it("renumbers the layers from a full bottom-to-top ordering", async () => {
    const { db, namespaceId, base, draft, notes } = await setupThree();

    const response = await PATCH(
      event(db, namespaceId, jsonRequest({ layerIds: [notes, base, draft] })),
    );

    expect(response.status).toBe(200);
    expect((await getAllLayers({ db, namespaceId })).map(({ name }) => name)).toEqual([
      "Notes",
      "Base",
      "Draft",
    ]);
  });

  it("rejects a partial ordering without renumbering", async () => {
    const { db, namespaceId, base, draft } = await setupThree();

    await expectHttpRejection(
      PATCH(event(db, namespaceId, jsonRequest({ layerIds: [draft, base] }))),
      400,
      "The namespace's layers changed elsewhere. Reload to see the current order.",
    );
    expect((await getAllLayers({ db, namespaceId })).map(({ name }) => name)).toEqual([
      "Base",
      "Draft",
      "Notes",
    ]);
  });

  it("rejects an ordering naming a layer from another namespace", async () => {
    const { db, namespaceId, base, draft } = await setupThree();
    const otherNamespaceId = await addNamespace({ db, name: "Other" });
    const { id: foreign } = await addLayer({ db, namespaceId: otherNamespaceId, name: "Theirs" });

    await expectHttpRejection(
      PATCH(event(db, namespaceId, jsonRequest({ layerIds: [base, draft, foreign] }))),
      400,
      "layerIds must only name layers of this namespace",
    );
  });

  it("rejects an empty ordering", async () => {
    const { db, namespaceId } = await setupThree();

    await expectHttpRejection(
      PATCH(event(db, namespaceId, jsonRequest({ layerIds: [] }))),
      400,
      "layerIds must have at least 1 item",
    );
  });
});
