import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import { type OpenedDb, resetDb } from "../../db/client.js";
import { openServiceDb as openDb, getServiceDb } from "./service-database.js";
import { serviceWorkspaceFile } from "../../db/service-action-host.js";
import { migrateNodeDatabase } from "../../db/tx.js";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
  type Tx,
} from "../../db/database.js";
import {
  enrollEmptyActionWorkspace,
  createActionHistoryCaptureHooks,
  runActionGroup,
  createActionBindings,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { create as createNamespace } from "../../services/namespaces.js";
import { create as createLayer, rename as renameLayer } from "../../services/layers.js";
import { create as createCard, update as updateCard } from "../../services/cards.js";
import { prepareServiceAction } from "../../db/service-actions.js";
import { prepareExactTaskspaceCreationAction } from "../../db/taskspace-exact-creation-action.js";
import { prepareTaskspaceLabelAction } from "../../db/taskspace-label-action.js";
import { renameTaskspaceLabel } from "./taskspace-service/label.js";
import { localFileOperationTable, localAssetManifestTable } from "../../db/schema.js";
import { claimRecordedTaskspace, TaskspaceClaimError } from "./taskspace-service/claim.js";
import { renameTaskspace, removeTaskspace } from "./taskspace-service/mutate.js";
import { createDirectory } from "./taskspace-service/files.js";
import { recoverDirectoryOperation } from "./taskspace-service/recover-directory.js";
import { _resetWorkspaceRootForTest } from "../../db/internal/config.js";
import { TASKSPACE_MARKER_FILE } from "../taskspace-marker.js";
import { fileDbUrl } from "../db-url.js";
import { bindEnrolledServiceActions } from "./enrolled-service-actions.js";
import { storeImage, imageDirectory, collectUnusedImages } from "./image-assets.js";
import { captureHistoryWriterState } from "../../test-utils/action-history-writer.js";
import type { DB as SourceDB } from "../../../../core/src/database.js";
import { withMigration } from "../../db/database.js";
import { UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL } from "../../test-utils/legacy-migrations.js";
import { ConflictError } from "@kozane/core";
import { captureActionWorkspaceCheckpoint } from "@kozane/core/recovery";

const identity = { workspaceId: "workspace", deviceId: "device", epochId: "epoch" };
const context = createServiceContext();
const state = (db: OpenedDb["db"]) => captureHistoryWriterState(db as unknown as SourceDB);
const roots: string[] = [];
const connections = new Set<OpenedDb>();
afterEach(async () => {
  vi.restoreAllMocks();
  resetDb();
  vi.unstubAllEnvs();
  _resetWorkspaceRootForTest();
  for (const connection of connections) connection.close();
  connections.clear();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
async function fixture(enroll = true, managed = true) {
  const root = await fs.mkdtemp(join(tmpdir(), "kozane-service-host-"));
  roots.push(root);
  await fs.mkdir(join(root, ".kozane"));
  const path = managed ? join(root, ".kozane", "kozane.db") : join(root, "custom.db");
  async function connect() {
    const opened = await openDb(fileDbUrl(path));
    connections.add(opened);
    return opened;
  }
  const opened = await connect();
  await migrateNodeDatabase(opened.db, { migrationsFolder: resolve("drizzle") });
  if (enroll) await enrollEmptyActionWorkspace(opened.db, identity);
  return { root, path, db: opened.db, opened, connect };
}
const rows = async (db: OpenedDb["db"], query: ReturnType<typeof sql>) =>
  (await db.values(query)).map((row) => Array.from(row));

function claim(f: Awaited<ReturnType<typeof fixture>>, namespaceId: string, scoped = false) {
  return claimRecordedTaskspace(
    {
      db: f.db,
      namespaceId,
      name: "Exact label",
      path: "claimed",
      pathKind: "workspace_relative",
      ...(scoped && { scopeId: "scope" }),
    },
    {
      workspaceRoot: f.root,
      targetDir: join(f.root, "claimed"),
      adoptExisting: false,
      parentsInside: true,
      ownIfCreated: true,
    },
    scoped ? { name: "Exact label", scopeId: "scope" } : undefined,
  );
}

it("captures managed service history after reopen using the enrolled baseline and persisted root order", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Checkpoint workspace" });
  const partitionId = String(
    (await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`))[0][0],
  );
  const created = await createCard(f.db, context, ns.id, { partitionId, content: "Before reopen" });
  const first = await captureActionWorkspaceCheckpoint(f.db, identity, "first");
  const selection = first.local.snapshot.selection.effectSetIds;
  expect(selection.length).toBeGreaterThan(0);
  f.opened.close();
  connections.delete(f.opened);
  const reopened = await f.connect();
  await updateCard(reopened.db, context, ns.id, created.id, { content: "After reopen" });
  const before = await state(reopened.db);
  const second = await captureActionWorkspaceCheckpoint(reopened.db, identity, "second");
  expect(second.local.snapshot.selection.effectSetIds.slice(0, selection.length)).toEqual(
    selection,
  );
  expect(second.local.snapshot.selection.effectSetIds).toHaveLength(selection.length + 1);
  expect(
    second.shared.projection.tables.find((table) => table.name === "card")!.rows[0].content,
  ).toEqual(["text", "After reopen"]);
  expect(second.actions.payload.actions.map((action) => action.kind)).toContain("cards.update");
  expect(await state(reopened.db)).toEqual(before);
});

it.each([false, true])(
  "captures directory creation before confirming only local evidence (scoped=%s)",
  async (scoped) => {
    const f = await fixture();
    const ns = await createNamespace(f.db, context, { name: "Workspace" });
    if (scoped)
      await prepareServiceAction({
        db: f.db,
        context,
        kind: "scopes.create",
        input: { args: { namespaceId: ns.id }, body: { name: "Scope" } },
        recording: {
          id: "scope-root",
          bindings: createActionBindings({
            mode: "record",
            allocateId: () => "scope",
            now: () => 1,
          }),
          persistence: createActionHistoryCaptureHooks({
            ...identity,
            id: "scope-set",
            source: "origin",
            schemaVersion: migrations.at(-1)!.idx,
            hlc: "opaque-scope",
          }),
        },
      })();
    const id = await claim(f, ns.id, scoped);
    const [[actionId, kind, version, input]] = await rows(
      f.db,
      sql`SELECT id,kind,contract_ver,input FROM action WHERE kind LIKE 'taskspaces.%'`,
    );
    expect([kind, version, JSON.parse(String(input))]).toEqual([
      scoped ? "taskspaces.create" : "taskspaces.createExact",
      scoped ? 3 : 7,
      {
        args: { namespaceId: ns.id },
        body: { name: "Exact label", scopeId: scoped ? "scope" : null },
      },
    ]);
    expect(await rows(f.db, sql`SELECT state,error FROM local_file_operation`)).toEqual([
      ["confirmed", null],
    ]);
    expect(await rows(f.db, sql`SELECT taskspace_id,path FROM taskspace_local`)).toEqual([
      [id, "claimed"],
    ]);
    const marker = JSON.parse(
      await fs.readFile(join(f.root, "claimed", TASKSPACE_MARKER_FILE), "utf8"),
    );
    expect(marker).toMatchObject({ taskspaceId: id, namespaceId: ns.id });
    expect(
      await rows(
        f.db,
        sql`SELECT owner_id,state FROM local_asset_manifest WHERE owner_id=${actionId}`,
      ),
    ).toEqual([[actionId, "retained"]]);
    expect(
      await rows(f.db, sql`SELECT DISTINCT tbl FROM action_effect WHERE action_id=${actionId}`),
    ).toEqual([["taskspace"]]);
    expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
  },
);

it("captures exact creation and compensation while retaining failed directory evidence", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  await fs.mkdir(join(f.root, "claimed"));
  await fs.writeFile(join(f.root, "claimed", "keep.txt"), "Existing files");
  await expect(claim(f, ns.id)).rejects.toBeInstanceOf(TaskspaceClaimError);
  expect(
    await rows(
      f.db,
      sql`SELECT kind,contract_ver FROM action WHERE kind LIKE 'taskspaces.%' ORDER BY seq`,
    ),
  ).toEqual([
    ["taskspaces.createExact", 7],
    ["taskspaces.remove", 3],
  ]);
  expect(await rows(f.db, sql`SELECT 1 FROM taskspace`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT 1 FROM taskspace_local`)).toEqual([]);
  const [[state, error]] = await rows(f.db, sql`SELECT state,error FROM local_file_operation`);
  expect(state).toBe("pending");
  expect(String(error)).toContain("exist");
  expect(await fs.readFile(join(f.root, "claimed", "keep.txt"), "utf8")).toBe("Existing files");
  expect(
    await rows(
      f.db,
      sql`SELECT 1 FROM local_asset_manifest WHERE owner_kind='effect-set' AND state='retained'`,
    ),
  ).toHaveLength(3);
});

it.each(["intent", "publication", "commit"] as const)(
  "rolls back exact creation after %s failure before directory work and permits retry",
  async (phase) => {
    const f = await fixture();
    const ns = await createNamespace(f.db, context, { name: "Workspace" });
    const failure = Error(`Exact creation ${phase} refused`);
    const db = createDatabaseAdapter(new Proxy(f.db, {}) as unknown as DatabaseHandle, {
      read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
      write: (operation) =>
        withTx(f.db, async (tx) => {
          const handle = new Proxy(tx, {
            get(target, key) {
              if (key === "insert")
                return (table: Parameters<typeof target.insert>[0]) => {
                  if (
                    (phase === "intent" && table === localFileOperationTable) ||
                    (phase === "publication" && table === localAssetManifestTable)
                  )
                    throw failure;
                  return target.insert(table);
                };
              const value = Reflect.get(target, key, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
          const result = await operation(handle as unknown as DatabaseHandle);
          if (phase === "commit") throw failure;
          return result;
        }),
    });
    bindEnrolledServiceActions(db, serviceWorkspaceFile(f.db)!);
    const before = await state(f.db);
    await expect(claim({ ...f, db }, ns.id)).rejects.toBe(failure);
    expect(await state(f.db)).toEqual(before);
    await expect(fs.lstat(join(f.root, "claimed"))).rejects.toMatchObject({ code: "ENOENT" });
    await claim(f, ns.id);
    expect(
      await rows(f.db, sql`SELECT 1 FROM action WHERE kind='taskspaces.createExact'`),
    ).toHaveLength(1);
  },
);

it("owns exact creation input and completion before automatic capture and preserves explicit recording", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const input = { name: " Exact label ", scopeId: null };
  const complete = vi.fn(async () => {});
  const options = {
    db: f.db,
    context,
    namespaceId: ns.id,
    body: input,
    complete: async () => {
      await complete();
    },
  };
  const execute = prepareExactTaskspaceCreationAction(options);
  const pending = execute();
  input.name = "Changed";
  options.complete = async () => {
    throw Error("Changed completion");
  };
  const result = await pending;
  expect(result.result.name).toBe(" Exact label ");
  expect(complete).toHaveBeenCalledTimes(1);
  await prepareExactTaskspaceCreationAction({
    ...options,
    body: { name: "Explicit", scopeId: null },
    complete,
    recording: {
      id: "exact-explicit",
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => "explicit-taskspace",
        now: () => 1,
      }),
      persistence: createActionHistoryCaptureHooks({
        ...identity,
        id: "exact-explicit-set",
        source: "origin",
        schemaVersion: migrations.at(-1)!.idx,
        hlc: "opaque-exact",
      }),
    },
  })();
  expect(await rows(f.db, sql`SELECT id,hlc FROM action WHERE id='exact-explicit'`)).toEqual([
    ["exact-explicit", "opaque-exact"],
  ]);
  expect(
    await rows(f.db, sql`SELECT id FROM action_effect_set WHERE root_id='exact-explicit'`),
  ).toEqual([["exact-explicit-set"]]);
  expect(
    await rows(f.db, sql`SELECT 1 FROM local_asset_manifest WHERE owner_id='exact-explicit-set'`),
  ).toEqual([]);
});

it("keeps managed unenrolled exact claims unrecorded", async () => {
  const f = await fixture(false);
  const ns = await createNamespace(f.db, context, { name: "Ordinary" });
  await claim(f, ns.id);
  expect(await rows(f.db, sql`SELECT 1 FROM action`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT 1 FROM local_asset_manifest`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT state FROM local_file_operation`)).toEqual([["confirmed"]]);
});

it("captures the HTTP label-only path, preserves its attachment and rolls back reply-read failure", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const id = await claim(f, ns.id);
  const local = await rows(f.db, sql`SELECT * FROM taskspace_local`);
  const params = { namespaceId: ns.id, taskspaceId: id };
  const result = await renameTaskspaceLabel({ db: f.db }, params, { name: " Label only " });
  expect(result).toEqual({
    id,
    name: "Label only",
    path: "claimed",
    pathKind: "workspace_relative",
  });
  expect(await rows(f.db, sql`SELECT * FROM taskspace_local`)).toEqual(local);
  expect((await fs.lstat(join(f.root, "claimed", TASKSPACE_MARKER_FILE))).isFile()).toBe(true);
  expect(await rows(f.db, sql`SELECT 1 FROM action WHERE kind='taskspaces.rename'`)).toHaveLength(
    1,
  );
  const before = await state(f.db),
    failure = Error("Reply read refused");
  await expect(
    prepareTaskspaceLabelAction({
      db: f.db,
      namespaceId: ns.id,
      taskspaceId: id,
      body: { name: "Failed" },
      readReply: async () => {
        throw failure;
      },
    })(),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  await renameTaskspaceLabel({ db: f.db }, params, { name: "Retried" });
  expect(await rows(f.db, sql`SELECT name FROM taskspace WHERE id=${id}`)).toEqual([["Retried"]]);
});

it("separates enrolled file work from captured directory rename and removal roots", async () => {
  const f = await fixture();
  await fs.writeFile(
    join(f.root, ".kozane", "config.json"),
    JSON.stringify({
      name: "Workspace",
      taskspace: { defaultDir: ".", namespaceDirs: false },
    }),
  );
  vi.stubEnv("KOZANE_WORKSPACE_ROOT", f.root);
  _resetWorkspaceRootForTest();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const id = await claim(f, ns.id);
  const params = { namespaceId: ns.id, taskspaceId: id };
  const history = await rows(f.db, sql`SELECT * FROM action ORDER BY seq`);
  await createDirectory({ db: f.db }, params, { path: "notes" });
  expect(await rows(f.db, sql`SELECT * FROM action ORDER BY seq`)).toEqual(history);
  expect(await rows(f.db, sql`SELECT kind,state FROM local_file_operation ORDER BY rowid`)).toEqual(
    [
      ["taskspace.claim", "confirmed"],
      ["taskspace.file", "confirmed"],
    ],
  );
  await renameTaskspace({ db: f.db }, params, { name: "Renamed" });
  expect((await fs.lstat(join(f.root, "Renamed", "notes"))).isDirectory()).toBe(true);
  expect(await rows(f.db, sql`SELECT name FROM taskspace WHERE id=${id}`)).toEqual([["Renamed"]]);
  await removeTaskspace({ db: f.db }, params);
  await expect(fs.lstat(join(f.root, "Renamed"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    await rows(
      f.db,
      sql`SELECT kind,contract_ver FROM action WHERE kind LIKE 'taskspaces.%' ORDER BY seq`,
    ),
  ).toEqual([
    ["taskspaces.createExact", 7],
    ["taskspaces.rename", 3],
    ["taskspaces.remove", 3],
  ]);
  expect(await rows(f.db, sql`SELECT kind,state FROM local_file_operation ORDER BY rowid`)).toEqual(
    [
      ["taskspace.claim", "confirmed"],
      ["taskspace.file", "confirmed"],
      ["taskspace.directory", "confirmed"],
      ["taskspace.directory", "confirmed"],
    ],
  );
  expect(
    await rows(
      f.db,
      sql`SELECT DISTINCT e.tbl FROM action_effect e JOIN action a ON a.id=e.action_id WHERE a.kind='taskspaces.remove' ORDER BY e.tbl`,
    ),
  ).toEqual([["taskspace"]]);
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
});

it("retains moved files and pending local evidence after captured rename commit failure and recovers once", async () => {
  const f = await fixture();
  await fs.writeFile(
    join(f.root, ".kozane", "config.json"),
    JSON.stringify({
      name: "Workspace",
      taskspace: { defaultDir: ".", namespaceDirs: false },
    }),
  );
  vi.stubEnv("KOZANE_WORKSPACE_ROOT", f.root);
  _resetWorkspaceRootForTest();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const id = await claim(f, ns.id);
  const history = await rows(f.db, sql`SELECT * FROM action ORDER BY seq`);
  const failure = Error("Directory confirmation commit refused");
  const proxy = createDatabaseAdapter(new Proxy(f.db, {}) as unknown as DatabaseHandle, {
    read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(f.db, async (tx) => {
        const result = await operation(tx as unknown as DatabaseHandle);
        if ((await tx.values(sql`SELECT 1 FROM action WHERE kind='taskspaces.rename'`)).length)
          throw failure;
        return result;
      }),
  });
  bindEnrolledServiceActions(proxy, serviceWorkspaceFile(f.db)!);
  await expect(
    renameTaskspace({ db: proxy }, { namespaceId: ns.id, taskspaceId: id }, { name: "Renamed" }),
  ).rejects.toThrow("needs recovery");
  expect(await rows(f.db, sql`SELECT * FROM action ORDER BY seq`)).toEqual(history);
  expect(await rows(f.db, sql`SELECT name FROM taskspace WHERE id=${id}`)).toEqual([
    ["Exact label"],
  ]);
  expect((await fs.lstat(join(f.root, "Renamed", TASKSPACE_MARKER_FILE))).isFile()).toBe(true);
  const [[operationId]] = await rows(
    f.db,
    sql`SELECT id FROM local_file_operation WHERE state='pending'`,
  );
  expect((await recoverDirectoryOperation(f.db, f.root, String(operationId), true)).status).toBe(
    "confirmed",
  );
  const restored = await rows(f.db, sql`SELECT * FROM action ORDER BY seq`);
  expect((await recoverDirectoryOperation(f.db, f.root, String(operationId), true)).status).toBe(
    "already-confirmed",
  );
  expect(await rows(f.db, sql`SELECT * FROM action ORDER BY seq`)).toEqual(restored);
  expect(await rows(f.db, sql`SELECT name FROM taskspace WHERE id=${id}`)).toEqual([["Renamed"]]);
  expect(await rows(f.db, sql`SELECT path FROM taskspace_local WHERE taskspace_id=${id}`)).toEqual([
    ["Renamed"],
  ]);
  expect(await rows(f.db, sql`SELECT 1 FROM action WHERE kind='taskspaces.rename'`)).toHaveLength(
    1,
  );
}, 30_000);

it("protects exact-name image references and refuses changed bytes without publishing history", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Images" });
  const url = await storeImage(
    f.root,
    f.db,
    "label.svg",
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>'),
  );
  const complete = vi.fn(async (tx: Tx, shared: { readonly id: string }) => {
    await tx.run(
      sql`INSERT INTO taskspace_local VALUES(${shared.id},'local/image-label','workspace_relative',NULL)`,
    );
  });
  const execute = (name: string) =>
    prepareExactTaskspaceCreationAction({
      db: f.db,
      context,
      namespaceId: ns.id,
      body: { name, scopeId: null },
      complete,
    })();
  const result = await execute(`kozane-image:${url}`);
  const [[manifest, state]] = await rows(
    f.db,
    sql`SELECT manifest,state FROM local_asset_manifest WHERE owner_id=${result.group.invocation.id}`,
  );
  const [entry] = JSON.parse(String(manifest)).entries;
  expect(entry.name).toBe(`.kozane/assets/images/${url.split("/").at(-1)}`);
  expect(state).toBe("retained");
  await fs.writeFile(join(f.root, entry.name), "Changed image evidence");
  const before = await captureHistoryWriterState(f.db as unknown as SourceDB);
  await expect(execute(`kozane-image:${url}`)).rejects.toThrow("Conflicting asset bytes");
  expect(await captureHistoryWriterState(f.db as unknown as SourceDB)).toEqual(before);
  expect(await fs.readFile(join(f.root, entry.name), "utf8")).toBe("Changed image evidence");
  expect(complete).toHaveBeenCalledTimes(2);
});

it("automatically captures namespace and layer services and a no-effect root without supplied recording", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const layer = await createLayer(f.db, context, ns.id, { name: "Draft" });
  await renameLayer(f.db, context, ns.id, layer.id, { name: "Finished" });
  const scope = await prepareServiceAction({
    db: f.db,
    context,
    kind: "scopes.create",
    input: { args: { namespaceId: ns.id }, body: { name: "Unused" } },
  })();
  const partitionId = String(
    (await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`))[0][0],
  );
  const card = await createCard(f.db, context, ns.id, { partitionId, content: "Ungrouped" });
  const noop = await prepareServiceAction({
    db: f.db,
    context,
    kind: "scopes.removeMembers",
    input: { args: { namespaceId: ns.id, scopeId: scope.result.id }, body: { cardIds: [card.id] } },
  })();
  expect(await rows(f.db, sql`SELECT kind FROM action ORDER BY seq`)).toEqual([
    ["namespaces.create"],
    ["layers.create"],
    ["layers.rename"],
    ["scopes.create"],
    ["cards.create"],
    ["scopes.removeMembers"],
  ]);
  expect(await rows(f.db, sql`SELECT name FROM layer WHERE id=${layer.id}`)).toEqual([
    ["Finished"],
  ]);
  expect(
    await rows(f.db, sql`SELECT source,complete FROM action_effect_set ORDER BY rowid`),
  ).toEqual(Array.from({ length: 6 }, () => ["origin", 1]));
  expect(
    await rows(f.db, sql`SELECT 1 FROM action_effect WHERE action_id=${noop.group.invocation.id}`),
  ).toEqual([]);
  expect(
    await rows(
      f.db,
      sql`SELECT owner_kind,state,manifest FROM local_asset_manifest ORDER BY rowid`,
    ),
  ).toEqual(
    Array.from({ length: 6 }, () => ["effect-set", "retained", '{"version":1,"entries":[]}']),
  );
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT root_id,action_id,effect_set_id FROM action_context`)).toEqual(
    [[null, null, null]],
  );
  await expect(f.db.run(sql`UPDATE layer SET name='Raw' WHERE id=${layer.id}`)).rejects.toThrow();
});

it("retains image history in the same transaction that completes a pending upload", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Images" });
  const partitionId = String(
    (await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`))[0][0],
  );
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
  const url = await storeImage(f.root, f.db, "drawing.svg", bytes);
  const [upload] = await rows(f.db, sql`SELECT filename,state FROM local_image_upload`);
  expect(upload[1]).toBe("installed");
  const card = await createCard(f.db, context, ns.id, {
    partitionId,
    content: `kozane-image:${url}`,
  });
  expect(await rows(f.db, sql`SELECT state FROM local_image_upload`)).toEqual([["completed"]]);
  await updateCard(f.db, context, ns.id, card.id, { content: "Image removed from live rows" });
  const manifests = await rows(
    f.db,
    sql`SELECT a.kind,m.state,m.manifest FROM action a JOIN local_asset_manifest m ON m.owner_kind='effect-set' AND m.owner_id=a.id WHERE a.kind IN ('cards.create','cards.update') ORDER BY a.seq`,
  );
  expect(manifests.map((row) => row.slice(0, 2))).toEqual([
    ["cards.create", "retained"],
    ["cards.update", "retained"],
  ]);
  for (const row of manifests)
    expect(JSON.parse(String(row[2])).entries.map((entry: { name: string }) => entry.name)).toEqual(
      [`.kozane/assets/images/${upload[0]}`],
    );
  await collectUnusedImages(f.root, f.db);
  expect(await fs.readFile(join(imageDirectory(f.root), String(upload[0])))).toEqual(bytes);
});

it("rolls back rows, history, sequence and manifests after local completion fails and permits retry", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const before = await state(f.db);
  const failure = Error("Local completion refused");
  await expect(
    prepareServiceAction({
      db: f.db,
      context,
      kind: "layers.create",
      input: { args: { namespaceId: ns.id }, body: { name: "Retry" } },
      completeLocal: async () => {
        throw failure;
      },
    })(),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  await createLayer(f.db, context, ns.id, { name: "Retry" });
  expect(await rows(f.db, sql`SELECT 1 FROM action WHERE kind='layers.create'`)).toHaveLength(1);
});

it("advances the host clock under the writer lock across connections, reopen and a backwards wall clock", async () => {
  const f = await fixture();
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const second = await f.connect();
  const layer = await createLayer(second.db, context, ns.id, { name: "Layer" });
  f.opened.close();
  connections.delete(f.opened);
  now.mockReturnValue(999);
  const reopened = await f.connect();
  await renameLayer(reopened.db, context, ns.id, layer.id, { name: "Renamed" });
  expect(await rows(reopened.db, sql`SELECT hlc FROM action ORDER BY seq`)).toEqual([
    ["node-service-v1:1000:0"],
    ["node-service-v1:1000:1"],
    ["node-service-v1:1000:2"],
  ]);
});

it("installs capture on the server's cached connection once and preserves its database identity", async () => {
  const f = await fixture();
  resetDb();
  vi.stubEnv("DATABASE_URL", fileDbUrl(f.path));
  const db = await getServiceDb();
  expect(await getServiceDb()).toBe(db);
  await createNamespace(db, context, { name: "Server connection" });
  expect(await rows(f.db, sql`SELECT kind FROM action`)).toEqual([["namespaces.create"]]);
});

it.each([true, false])("keeps unenrolled service behavior (managed=%s)", async (managed) => {
  const f = await fixture(false, managed);
  const ns = await createNamespace(f.db, context, { name: "Ordinary" });
  await createLayer(f.db, context, ns.id, { name: "Layer" });
  expect(await rows(f.db, sql`SELECT 1 FROM action`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT 1 FROM local_asset_manifest`)).toEqual([]);
});

it("keeps historical unenrolled managed databases writable before the enrollment migration", async () => {
  const f = await fixture(false);
  await withMigration(f.db, async () => [
    ...UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL.map((text) => ({ sql: text, args: [] })),
    { sql: "DELETE FROM __drizzle_migrations WHERE created_at=?", args: [migrations.at(-1)!.when] },
  ]);
  await createNamespace(f.db, context, { name: "Historical" });
  expect(await rows(f.db, sql`SELECT 1 FROM action`)).toEqual([]);
});

it("preserves domain conflict identity and owns prepared inputs before host admission yields", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const input = { args: { namespaceId: ns.id }, body: { name: "Owned" } };
  const prepared = prepareServiceAction({ db: f.db, context, kind: "layers.create", input });
  const pending = prepared();
  input.args.namespaceId = "changed";
  input.body.name = "Changed";
  const result = await pending;
  expect(result.result.name).toBe("Owned");
  const before = await state(f.db);
  await expect(createLayer(f.db, context, ns.id, { name: "Owned" })).rejects.toBeInstanceOf(
    ConflictError,
  );
  expect(await state(f.db)).toEqual(before);
});

it("rolls back a rejected outer commit without advancing history or the host clock", async () => {
  const f = await fixture();
  const before = await state(f.db),
    failure = Error("Commit refused");
  const proxy = createDatabaseAdapter(new Proxy(f.db, {}) as unknown as DatabaseHandle, {
    read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(f.db, async (tx) => {
        await operation(tx as unknown as DatabaseHandle);
        throw failure;
      }),
  });
  bindEnrolledServiceActions(proxy, serviceWorkspaceFile(f.db)!);
  await expect(createNamespace(proxy, context, { name: "Retry" })).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  await createNamespace(f.db, context, { name: "Retry" });
  expect(await rows(f.db, sql`SELECT 1 FROM action`)).toHaveLength(1);
});

it("keeps explicitly supplied capture hooks authoritative without automatic double publication", async () => {
  const f = await fixture();
  const id = "explicit";
  let allocation = 0;
  await createNamespace(
    f.db,
    context,
    { name: "Explicit" },
    {
      id,
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => `allocated-${++allocation}`,
        now: () => 1,
      }),
      persistence: createActionHistoryCaptureHooks({
        ...identity,
        id: "explicit-set",
        source: "origin",
        schemaVersion: migrations.at(-1)!.idx,
        hlc: "opaque-host-clock",
      }),
    },
  );
  expect(await rows(f.db, sql`SELECT id,hlc FROM action`)).toEqual([[id, "opaque-host-clock"]]);
  expect(await rows(f.db, sql`SELECT id FROM action_effect_set`)).toEqual([["explicit-set"]]);
  expect(await rows(f.db, sql`SELECT 1 FROM local_asset_manifest`)).toEqual([]);
});

it("preserves installed upload pins and changed image evidence after capture refuses bytes", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Images" });
  const partitionId = String(
    (await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`))[0][0],
  );
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
  const url = await storeImage(f.root, f.db, "drawing.svg", bytes);
  const filename = String((await f.db.values(sql`SELECT filename FROM local_image_upload`))[0][0]);
  const path = join(imageDirectory(f.root), filename);
  await fs.writeFile(path, "changed bytes");
  const before = await state(f.db);
  await expect(
    createCard(f.db, context, ns.id, { partitionId, content: `kozane-image:${url}` }),
  ).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
  expect(await fs.readFile(path, "utf8")).toBe("changed bytes");
  await fs.writeFile(path, bytes);
  await createCard(f.db, context, ns.id, { partitionId, content: `kozane-image:${url}` });
  expect(await rows(f.db, sql`SELECT state FROM local_image_upload`)).toEqual([["completed"]]);
});

it.each(["entry", "completion"])(
  "refuses a replaced managed directory at %s while preserving changed filesystem evidence",
  async (phase) => {
    const f = await fixture();
    const ns = await createNamespace(f.db, context, { name: "Workspace" });
    const before = await state(f.db);
    const managed = join(f.root, ".kozane"),
      saved = join(f.root, "saved-managed");
    const replace = async () => {
      await fs.rename(managed, saved);
      await fs.mkdir(managed);
      // Even a hard link to the same database must not authorize a new directory.
      await fs.link(join(saved, "kozane.db"), f.path);
    };
    try {
      await expect(
        prepareServiceAction({
          db: f.db,
          context,
          kind: "layers.create",
          input: { args: { namespaceId: ns.id }, body: { name: "Refused" } },
          ...(phase === "entry" ? { beforeLocal: replace } : { completeLocal: replace }),
        })(),
      ).rejects.toThrow("workspace changed after opening");
      expect((await fs.stat(join(saved, "kozane.db"), { bigint: true })).ino).toBe(
        (await fs.stat(f.path, { bigint: true })).ino,
      );
    } finally {
      await fs.rm(managed, { recursive: true, force: true });
      await fs.rename(saved, managed);
    }
    expect(await state(f.db)).toEqual(before);
    await createLayer(f.db, context, ns.id, { name: "Refused" });
  },
);

it.each(["opaque-external-clock", "node-service-v1:invalid"])(
  "handles prior %s metadata without interpreting another host's opaque clock",
  async (hlc) => {
    const f = await fixture();
    const registry = defineActionRegistry<{ root: {} }, {}>({
      contractVersion: 1,
      schemaVersions: [migrations.at(-1)!.idx],
      definitions: {
        root: { eligibility: "syncable", prepare: () => ({}), replay: async () => undefined },
      },
    });
    await runActionGroup({
      db: f.db,
      schemaVersion: migrations.at(-1)!.idx,
      registry,
      invocation: { id: "prior", kind: "root", contractVersion: 1, input: {} },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected allocation");
        },
        now: () => 1,
      }),
      createContext: () => ({}),
      ...createActionHistoryCaptureHooks({
        ...identity,
        id: "prior-set",
        source: "origin",
        schemaVersion: migrations.at(-1)!.idx,
        hlc,
      }),
    });
    if (hlc.startsWith("node-service-v1:")) {
      const before = await state(f.db);
      await expect(createNamespace(f.db, context, { name: "Refused" })).rejects.toThrow(
        "persisted service action clock",
      );
      expect(await state(f.db)).toEqual(before);
    } else {
      await createNamespace(f.db, context, { name: "Allowed" });
      expect(await rows(f.db, sql`SELECT hlc FROM action WHERE id='prior'`)).toEqual([[hlc]]);
    }
  },
);
