import { afterEach, describe, expect, it, vi } from "vitest";
import { createActionBindings } from "@kozane/core/actions";
import * as partitionService from "../../../../services/partitions.js";
import type { PartitionActionRecording } from "../../../../db/partition-actions.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../../core/src/database.js";
import { installCapturePrototype } from "../../../../test-utils/action-capture.js";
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
  return { db, namespaceId };
}

it("records the actual HTTP creation request through trusted service hooks", async () => {
  const { db, namespaceId } = await setup(),
    history = await installCapturePrototype(db as unknown as SourceDB),
    hooks = history.hooks("http-partition");
  const recording: PartitionActionRecording = {
    id: "http-partition-root",
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => "http-created-partition",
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
  const original = partitionService.create;
  vi.spyOn(partitionService, "create").mockImplementation((db, context, namespaceId, body) =>
    original(db, context, namespaceId, body, recording),
  );
  const response = await POST(event(db, namespaceId, jsonRequest({ name: "  Recorded  " })));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: "http-created-partition" });
  expect((await getAllPartitions({ db, namespaceId }))[0].name).toBe("Recorded");
  expect(await history.runs()).toHaveLength(1);
  await history.verify();
});

it("keeps request-supplied recording fields in the body without enabling capture", async () => {
  const { db, namespaceId } = await setup();
  const response = await POST(
    event(
      db,
      namespaceId,
      jsonRequest({ name: "Ordinary", recording: { id: "untrusted" }, contractVersion: 99 }),
    ),
  );
  expect((await response.json()).id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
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
      400,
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
