import { afterEach, expect, it, vi } from "vitest";
import { NAME_MAX } from "@kozane/core";
import { createActionBindings } from "@kozane/core/actions";
import * as namespaceService from "../../../services/namespaces.js";
import type { NamespaceActionRecording } from "../../../db/namespace-actions.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../core/src/database.js";
import { installCapturePrototype } from "../../../test-utils/action-capture.js";
import { createNamespace, getAllNamespaces } from "../../../db/api/namespace.js";
import type { DB } from "../../../db/database.js";
import { createTestDB } from "../../../test-utils/db.js";
import { getAllLayers } from "../../../db/api/layer.js";
import { getAllPartitions } from "../../../db/api/partition.js";
import { GET, POST } from "./+server";
it("creates complete namespace metadata and defaults without selecting a new default", async () => {
  const db = await createTestDB();
  const event = {
    locals: { db },
    request: new Request("http://localhost/api/namespaces", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Created" }),
    }),
  } as Parameters<typeof POST>[0];
  const response = await POST(event);
  const created = await response.json();
  expect(created).toMatchObject({ name: "Created", isDefault: false });
  expect(typeof created.id).toBe("string");
  expect(await getAllLayers({ db, namespaceId: created.id })).toHaveLength(1);
  expect(await getAllPartitions({ db, namespaceId: created.id })).toHaveLength(1);
  const listed = await GET({ locals: { db } } as Parameters<typeof GET>[0]);
  expect(await listed.json()).toEqual([created]);
});

afterEach(() => vi.restoreAllMocks());

function postEvent(db: DB, body: unknown) {
  return {
    locals: { db },
    request: new Request("http://localhost/api/namespaces", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as Parameters<typeof POST>[0];
}

it.each([false, true])(
  "records the actual HTTP creation with an existing namespace=%s",
  async (existing) => {
    const db = await createTestDB();
    const previous = existing
      ? await createNamespace({ db, name: "Existing", isDefault: true })
      : undefined;
    const history = await installCapturePrototype(db as unknown as SourceDB),
      hooks = history.hooks("http-namespace"),
      ids = ["http-namespace", "http-partition", "http-layer"];
    let next = 0;
    const recording: NamespaceActionRecording = {
      id: "http-namespace-root",
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => ids[next++],
        now: () => {
          throw Error("Unexpected namespace clock");
        },
      }),
      persistence: {
        enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
        leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
        complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
      },
    };
    const original = namespaceService.create;
    vi.spyOn(namespaceService, "create").mockImplementation((db, context, body) =>
      original(db, context, body, recording),
    );
    const body = { name: " Created " },
      response = await POST(postEvent(db, body)),
      reply = { id: ids[0], name: "Created", isDefault: false };
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(reply);
    expect(await getAllLayers({ db, namespaceId: ids[0] })).toMatchObject([
      { id: ids[2], isDefault: true },
    ]);
    expect(await getAllPartitions({ db, namespaceId: ids[0] })).toMatchObject([
      { id: ids[1], isDefault: true },
    ]);
    const rows = await getAllNamespaces({ db });
    expect(rows).toHaveLength(existing ? 2 : 1);
    expect(rows.find((row) => row.id === ids[0])).toEqual(reply);
    if (previous) expect(rows.find((row) => row.id === previous)?.isDefault).toBe(true);
    const runs = await history.runs();
    expect(runs).toHaveLength(1);
    expect(JSON.parse(runs[0].invocation!)).toEqual({
      id: "http-namespace-root",
      kind: "namespaces.create",
      contractVersion: 3,
      input: { args: {}, body },
    });
    expect(Object.values(JSON.parse(runs[0].generated!))).toEqual(
      ids.map((value) => ({ type: "entity-id", value })),
    );
    await history.verify();
  },
);

it("preserves duplicate namespace names", async () => {
  const db = await createTestDB();
  const first = await (await POST(postEvent(db, { name: "Same" }))).json(),
    second = await (await POST(postEvent(db, { name: " Same " }))).json();
  expect(first.id).not.toBe(second.id);
  expect((await getAllNamespaces({ db })).map((row) => row.name)).toEqual(["Same", "Same"]);
});

it.each([{ name: " " }, { name: "x".repeat(NAME_MAX + 1) }, { name: 42 }])(
  "refuses invalid creation %# without leaving partial defaults",
  async (body) => {
    const db = await createTestDB();
    await expect(POST(postEvent(db, body))).rejects.toMatchObject({ status: 400 });
    expect(await getAllNamespaces({ db })).toEqual([]);
  },
);

it("does not activate recording or select defaults from request fields", async () => {
  const db = await createTestDB(),
    response = await POST(
      postEvent(db, {
        name: "Created",
        id: "untrusted",
        isDefault: true,
        recording: { id: "untrusted-root" },
        contractVersion: 99,
      }),
    ),
    reply = await response.json();
  expect(reply.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(reply).toEqual({ id: reply.id, name: "Created", isDefault: false });
});
