import { afterEach, describe, expect, it, vi } from "vitest";
import { readActionHistoryRoot } from "@kozane/core/actions";
import { bindCapturedServiceFixture } from "../../../../test-utils/service-action-capture.js";
import { getAllPartitions } from "$db/api/partition.js";
import { addNamespace } from "$db/api/namespace.js";
import type { DB } from "$db/tx.js";
import { createTestDB } from "../../../../test-utils/db.js";
import { POST } from "./+server.js";

afterEach(() => vi.restoreAllMocks());

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/namespace-1/api/partitions", {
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

it("records the actual HTTP creation request through the bound host", async () => {
  const { db, namespaceId, history } = await setup();
  const body = { name: "  Recorded  " };
  const response = await POST(event(db, namespaceId, jsonRequest(body)));
  expect(response.status).toBe(200);
  const reply = await response.json();
  expect(reply).toEqual({ id: expect.any(String) });
  expect((await getAllPartitions({ db, namespaceId }))[0].name).toBe("Recorded");
  expect(history.groups).toHaveLength(1);
  const group = history.groups[0];
  expect(group.invocation).toEqual({
    id: group.invocation.id,
    kind: "partitions.create",
    contractVersion: 3,
    input: { args: { namespaceId }, body },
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

describe("POST /[namespaceId]/api/partitions", () => {
  it("creates a partition and returns its id", async () => {
    const { db, namespaceId } = await setup();

    const response = await POST(event(db, namespaceId, jsonRequest({ name: "  My Partition  " })));

    expect(response.status).toBe(200);
    const { id } = await response.json();
    expect(typeof id).toBe("string");

    const partitions = await getAllPartitions({ db, namespaceId });
    expect(partitions).toHaveLength(1);
    expect(partitions[0].name).toBe("My Partition");
  });

  it("rejects a blank name", async () => {
    const { db, namespaceId } = await setup();

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "   " }))),
      400,
      "name is required",
    );
  });

  it("rejects a duplicate partition name within the same namespace", async () => {
    const { db, namespaceId } = await setup();
    await POST(event(db, namespaceId, jsonRequest({ name: "Dup" })));

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "Dup" }))),
      409,
      'A partition named "Dup" already exists',
    );
  });

  it("returns 404 for a nonexistent namespace", async () => {
    const { db } = await setup();

    await expectHttpRejection(
      POST(event(db, "nonexistent-namespace-id", jsonRequest({ name: "Partition" }))),
      404,
      "Namespace not found",
    );
  });
});
