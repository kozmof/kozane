import { createActionBindings } from "@kozane/core/actions";
import * as scopeService from "../../../../../services/scopes.js";
import type { ScopeActionRecording } from "../../../../../db/scope-actions.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../../../core/src/database.js";
import { installCapturePrototype } from "../../../../../test-utils/action-capture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addPartition } from "$db/api/partition.js";
import { addCard } from "$db/api/card.js";
import { addScope, getAllScopes } from "$db/api/scope.js";
import { addScopeRel, getScopeRelsByCards } from "$db/api/scope-rel.js";
import { addNamespace } from "$db/api/namespace.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../../test-utils/db.js";
import { DELETE, PATCH } from "./+server.js";
import { addLayer } from "$db/api/layer.js";

function event(db: DB, namespaceId: string, scopeId: string) {
  return {
    locals: { db },
    params: { namespaceId, scopeId },
    request: new Request("http://localhost/"),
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
  const scopeId = await addScope({ db, name: "My Scope" });
  const cardId = await addCard({ db, partitionId, content: "Card" });
  await addScopeRel({ db, scopeId, cardId });
  return { db, namespaceId, partitionId, scopeId, cardId };
}

describe("DELETE /[namespaceId]/api/scopes/[scopeId]", () => {
  it("removes the namespace's cards from the scope and deletes the scope when empty", async () => {
    const { db, namespaceId, scopeId, cardId } = await setup();

    const response = await DELETE(event(db, namespaceId, scopeId));

    expect(response.status).toBe(200);
    const scopes = await getAllScopes({ db });
    expect(scopes).toHaveLength(0);
    const rels = await getScopeRelsByCards({ db, cardIds: [cardId] });
    expect(rels).toHaveLength(0);
  });

  it("keeps the scope when another namespace still has cards in it", async () => {
    const { db, namespaceId, scopeId } = await setup();
    const otherId = await addNamespace({ db, name: "Other" });
    await addLayer({ db, namespaceId: otherId, name: "Base", isDefault: true });
    const otherPartition = await addPartition({ db, namespaceId: otherId, name: "X" });
    const otherCard = await addCard({ db, partitionId: otherPartition, content: "Stays" });
    await addScopeRel({ db, scopeId, cardId: otherCard });

    await DELETE(event(db, namespaceId, scopeId));

    const scopes = await getAllScopes({ db });
    expect(scopes).toHaveLength(1);
  });

  it("returns 404 when the scope does not exist", async () => {
    const { db, namespaceId } = await setup();

    await expectHttpRejection(
      DELETE(event(db, namespaceId, "nonexistent-scope-id")),
      404,
      "Scope not found in namespace",
    );
  });
});

function patchEvent(db: DB, namespaceId: string, scopeId: string, payload: unknown) {
  return {
    locals: { db },
    params: { namespaceId, scopeId },
    request: new Request("http://localhost/", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  } as never;
}

describe("PATCH /[namespaceId]/api/scopes/[scopeId]", () => {
  it("renames the scope", async () => {
    const { db, namespaceId, scopeId } = await setup();

    const res = await PATCH(patchEvent(db, namespaceId, scopeId, { name: "Renamed" }));

    expect(await res.json()).toEqual({ id: scopeId, name: "Renamed" });
    expect((await getAllScopes({ db })).map(({ name }) => name)).toEqual(["Renamed"]);
  });

  it("refuses a name another scope uses", async () => {
    const { db, namespaceId, scopeId } = await setup();
    await addScope({ db, name: "Taken" });

    await expectHttpRejection(
      PATCH(patchEvent(db, namespaceId, scopeId, { name: "Taken" })),
      409,
      'A scope named "Taken" already exists',
    );
  });

  it("404s an unknown scope and 400s a blank name", async () => {
    const { db, namespaceId, scopeId } = await setup();

    await expectHttpRejection(
      PATCH(patchEvent(db, namespaceId, "missing", { name: "X" })),
      404,
      "Scope not found",
    );
    await expect(
      Promise.resolve(PATCH(patchEvent(db, namespaceId, scopeId, { name: "  " }))),
    ).rejects.toMatchObject({ status: 400 });
  });
});

afterEach(() => vi.restoreAllMocks());

async function capture(db: DB) {
  const history = await installCapturePrototype(db as unknown as SourceDB),
    hooks = history.hooks("http-scope");
  const recording: ScopeActionRecording = {
    id: "http-scope-root",
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => "http-created-entity",
      now: () => {
        throw Error("Unexpected scope clock");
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

it.each(["rename", "remove"] as const)("records the actual HTTP %s request", async (method) => {
  const { db, namespaceId, scopeId } = await setup(),
    { history, recording } = await capture(db);
  if (method === "rename") {
    const original = scopeService.rename;
    vi.spyOn(scopeService, "rename").mockImplementation((db, context, namespaceId, scopeId, body) =>
      original(db, context, namespaceId, scopeId, body, recording),
    );
  } else {
    const original = scopeService.remove;
    vi.spyOn(scopeService, "remove").mockImplementation((db, context, namespaceId, scopeId) =>
      original(db, context, namespaceId, scopeId, recording),
    );
  }
  const response =
    method === "rename"
      ? await PATCH(patchEvent(db, namespaceId, scopeId, { name: " Renamed " }))
      : await DELETE(event(db, namespaceId, scopeId));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(
    method === "rename" ? { id: scopeId, name: "Renamed" } : { ok: true },
  );
  expect(await getAllScopes({ db })).toEqual(
    method === "rename" ? [{ id: scopeId, name: "Renamed" }] : [],
  );
  expect(await history.runs()).toHaveLength(1);
  await history.verify();
});
