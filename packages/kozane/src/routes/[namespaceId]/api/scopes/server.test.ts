import { createActionBindings } from "@kozane/core/actions";
import * as scopeService from "../../../../services/scopes.js";
import type { ScopeActionRecording } from "../../../../db/scope-actions.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../../core/src/database.js";
import { installCapturePrototype } from "../../../../test-utils/action-capture.js";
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
  return { db, namespaceId };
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

it("records global HTTP creation even without a namespace", async () => {
  const db = await createTestDB(),
    { history, recording } = await capture(db);
  const original = scopeService.create;
  vi.spyOn(scopeService, "create").mockImplementation((db, context, body) =>
    original(db, context, body, recording),
  );
  const response = await POST(event(db, "missing", jsonRequest({ name: " Global " })));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: "http-created-entity" });
  expect(await getAllScopes({ db })).toEqual([{ id: "http-created-entity", name: "Global" }]);
  expect(await history.runs()).toHaveLength(1);
  await history.verify();
});

it("does not enable capture from request-supplied recording fields", async () => {
  const { db, namespaceId } = await setup();
  const response = await POST(
    event(
      db,
      namespaceId,
      jsonRequest({ name: "Global", recording: { id: "untrusted" }, contractVersion: 99 }),
    ),
  );
  expect((await response.json()).id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});
