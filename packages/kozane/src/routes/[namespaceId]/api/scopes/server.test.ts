import { readActionHistoryRoot } from "@kozane/core/actions";
import { bindCapturedServiceFixture } from "../../../../test-utils/service-action-capture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAllScopes } from "$db/api/scope.js";
import { addNamespace } from "$db/api/namespace.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../test-utils/db.js";
import { POST } from "./+server.js";

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/namespace-1/api/scopes", {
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
  const history = bindCapturedServiceFixture(db);
  return { db, namespaceId, history };
}

describe("POST /[namespaceId]/api/scopes", () => {
  it("creates a scope and returns its id", async () => {
    const { db, namespaceId } = await setup();

    const response = await POST(event(db, namespaceId, jsonRequest({ name: "  my-scope  " })));

    expect(response.status).toBe(200);
    const { id } = await response.json();
    expect(typeof id).toBe("string");

    const scopes = await getAllScopes({ db });
    expect(scopes).toHaveLength(1);
    expect(scopes[0].name).toBe("my-scope");
  });

  it("rejects a blank name", async () => {
    const { db, namespaceId } = await setup();

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "   " }))),
      400,
      "name is required",
    );
  });

  it("rejects a duplicate scope name", async () => {
    const { db, namespaceId } = await setup();
    await POST(event(db, namespaceId, jsonRequest({ name: "dup" })));

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "dup" }))),
      409,
      'A scope named "dup" already exists',
    );
  });
});

afterEach(() => vi.restoreAllMocks());

it("records global HTTP creation even without a namespace", async () => {
  const db = await createTestDB(),
    history = bindCapturedServiceFixture(db);
  const body = { name: " Global " };
  const response = await POST(event(db, "missing", jsonRequest(body)));
  expect(response.status).toBe(200);
  const reply = await response.json();
  expect(reply).toEqual({ id: expect.any(String) });
  expect(await getAllScopes({ db })).toEqual([{ id: reply.id, name: "Global" }]);
  expect(history.groups).toHaveLength(1);
  const group = history.groups[0];
  expect(group.invocation).toEqual({
    id: group.invocation.id,
    kind: "scopes.create",
    contractVersion: 3,
    input: { args: { namespaceId: "" }, body },
  });
  expect(Object.values(group.generated)).toEqual([{ type: "entity-id", value: reply.id }]);
  expect(await readActionHistoryRoot(db, group.invocation.id)).not.toBeNull();
  await history.verify();
});

it("captures requests without taking recording options from body fields", async () => {
  const { db, namespaceId, history } = await setup();
  const response = await POST(
    event(
      db,
      namespaceId,
      jsonRequest({ name: "Global", recording: { id: "untrusted" }, contractVersion: 99 }),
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
