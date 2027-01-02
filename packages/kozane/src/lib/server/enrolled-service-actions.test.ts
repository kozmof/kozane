import { journalTaskspaceDirectoryChange } from "./taskspace-service/directory-operation.js";
import { readDirectoryTaskspace } from "./taskspace-service/directory-state.js";
import { moveTaskspaceDirectory } from "./taskspace-directory.js";
import { updateTaskspaceLocationInTx } from "../../db/api/taskspace.js";
import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import { openDb as openRawDb, type OpenedDb, resetDb } from "../../db/client.js";
import { openServiceFixtureDb as openDb } from "../../test-utils/service-database.js";
import { getServiceDb } from "./service-database.js";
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
  readActionHistoryRoot,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { create as createNamespace } from "../../services/namespaces.js";
import { create as createLayer, rename as renameLayer } from "../../services/layers.js";
import {
  create as createPartition,
  rename as renamePartition,
  remove as removePartition,
} from "../../services/partitions.js";
import {
  create as createCard,
  update as updateCard,
  squash as squashCard,
  removeOne as removeOneCard,
  remove as removeCards,
  updatePositions as updateCardPositions,
  setLayer as setCardLayer,
  setPartition as setCardPartition,
  setStacking as setCardStacking,
  move as moveCards,
} from "../../services/cards.js";
import * as inventories from "../../services/inventories.js";
import * as glues from "../../services/glues.js";
import * as scopes from "../../services/scopes.js";
import {
  create as createWarp,
  update as updateWarp,
  remove as removeWarp,
} from "../../services/warps.js";
import { prepareHostedServiceAction } from "../../db/service-actions.js";
import { prepareExactTaskspaceCreationAction } from "../../db/taskspace-exact-creation-action.js";
import { prepareTaskspaceLabelAction } from "../../db/taskspace-label-action.js";
import { renameTaskspaceLabel } from "./taskspace-service/label.js";
import { localFileOperationTable, localAssetManifestTable } from "../../db/schema.js";
import { claimRecordedTaskspace, TaskspaceClaimError } from "./taskspace-service/claim.js";
import { removeTaskspace } from "./taskspace-service/mutate.js";
import { createDirectory } from "./taskspace-service/files.js";
import { recoverDirectoryOperation } from "./taskspace-service/recover-directory.js";
import { _resetWorkspaceRootForTest } from "../../db/internal/config.js";
import { TASKSPACE_MARKER_FILE } from "../taskspace-marker.js";
import { fileDbUrl } from "../db-url.js";
import { bindEnrolledServiceActions } from "./enrolled-service-actions.js";
import {
  storeImage,
  imageDirectory,
  collectUnusedImages,
  prepareImageDeletion,
} from "./image-assets.js";
import { captureHistoryWriterState } from "../../test-utils/action-history-writer.js";
import type { DB as SourceDB } from "../../../../core/src/database.js";
import { withMigration } from "../../db/database.js";
import { UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL } from "../../test-utils/legacy-migrations.js";
import { ConflictError } from "@kozane/core";
import { fork } from "node:child_process";
import { captureActionWorkspaceCheckpoint } from "@kozane/core/recovery";
import {
  stageActionWorkspaceInitialization,
  prepareActionWorkspaceBaseline,
  activateActionWorkspaceBaseline,
  inspectActionWorkspaceTransition,
  beginActionWorkspaceEpochTransition,
  runActionWorkspaceMigrationBatch,
  readActionWorkspaceMaterialization,
} from "@kozane/core/recovery";
import { createTestDB } from "../../test-utils/db.js";
import {
  initializeManagedActionWorkspace,
  prepareManagedWorkspaceRecoveryBundle,
  publishManagedWorkspaceRecoveryBundle,
} from "./workspace-recovery.js";

// Native migrations and multi-step capture workflows also run with V8 coverage in CI.
vi.setConfig({ testTimeout: 30_000 });

const identity = { workspaceId: "workspace", deviceId: "device", epochId: "epoch" };
const context = createServiceContext();
const state = (db: OpenedDb["db"]) => captureHistoryWriterState(db as unknown as SourceDB);
const roots: string[] = [];
const connections = new Set<OpenedDb>();
const crashBoundaries = (["stage", "batch", "reservation", "prepare", "activate"] as const).flatMap(
  (phase) => (["before", "after"] as const).map((side) => ({ phase, side })),
);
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

function claim(f: Awaited<ReturnType<typeof fixture>>, namespaceId: string, scopeId?: string) {
  return claimRecordedTaskspace(
    {
      db: f.db,
      namespaceId,
      name: "Exact label",
      path: "claimed",
      pathKind: "workspace_relative",
      ...(scopeId && { scopeId }),
    },
    {
      workspaceRoot: f.root,
      targetDir: join(f.root, "claimed"),
      adoptExisting: false,
      parentsInside: true,
      ownIfCreated: true,
    },
    scopeId ? { name: "Exact label", scopeId } : undefined,
  );
}

it.each(crashBoundaries)(
  "recovers a killed production workspace $phase $side commit without repeating progress",
  async ({ phase, side }) => {
    const f = await fixture(false);
    await f.db.run(sql`INSERT INTO namespace VALUES('seeded','Source baseline',0)`);
    const initialization = { id: "initialize", identity };
    let request;
    if (phase !== "stage") {
      const initial = await stageActionWorkspaceInitialization(f.db, initialization);
      await prepareActionWorkspaceBaseline(f.db, initial.request, createTestDB);
      await activateActionWorkspaceBaseline(f.db, initial.request);
      const staged = await beginActionWorkspaceEpochTransition(f.db, {
        id: "transition",
        source: identity,
        epochId: "next",
        batches: ["rename"],
      });
      request = staged.request;
      if (phase !== "batch")
        await runActionWorkspaceMigrationBatch(f.db, request, 0, async (tx) => {
          await tx.run(sql`UPDATE namespace SET name='Candidate baseline'`);
        });
      if (phase === "activate") await prepareActionWorkspaceBaseline(f.db, request, createTestDB);
    }
    const plan = join(f.root, "crash-plan.json");
    await fs.writeFile(
      plan,
      JSON.stringify({ root: f.root, phase, side, initialization, request }),
    );
    const child = fork(
      resolve("packages/kozane/src/test-utils/workspace-maintenance-crash-worker.ts"),
      [plan],
      {
        execArgv: ["--import", "tsx"],
        silent: true,
        env: {
          ...process.env,
          UV_THREADPOOL_SIZE: "1",
          TOKIO_WORKER_THREADS: "1",
          RAYON_NUM_THREADS: "1",
        },
      },
    );
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-8000);
    });
    const exit = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(Error(`Workspace crash probe did not acknowledge its boundary: ${stderr}`)),
          20000,
        );
        child.once("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        child.once("exit", (code, signal) => {
          clearTimeout(timeout);
          reject(Error(`Workspace crash probe exited early (${code}/${signal}): ${stderr}`));
        });
        child.on("message", (message) => {
          if (message && typeof message === "object" && "paused" in message && message.paused) {
            clearTimeout(timeout);
            resolve();
          }
        });
      });
      child.kill("SIGKILL");
      await exit;
      const reopened = await f.connect();
      expect(await rows(reopened.db, sql`PRAGMA integrity_check`)).toEqual([["ok"]]);
      expect(await rows(reopened.db, sql`PRAGMA foreign_key_check`)).toEqual([]);
      expect(await rows(reopened.db, sql`SELECT 1 FROM action_workspace_boundary`)).toEqual([]);
      expect(
        await rows(
          reopened.db,
          sql`SELECT root_id,action_id,effect_set_id,mode FROM action_context`,
        ),
      ).toEqual([[null, null, null, "record"]]);
      if (phase === "stage") {
        expect(await rows(reopened.db, sql`SELECT state FROM action_workspace_transition`)).toEqual(
          side === "after" ? [["pending"]] : [],
        );
        const staged = await stageActionWorkspaceInitialization(reopened.db, initialization);
        request = staged.request;
      } else {
        const expected = phase === "batch" && side === "before" ? 0 : 1;
        expect(
          (
            await rows(
              reopened.db,
              sql`SELECT next_batch FROM action_workspace_transition WHERE id='transition'`,
            )
          )[0][0],
        ).toBe(expected);
        if (phase === "batch") {
          expect((await rows(reopened.db, sql`SELECT name FROM namespace`))[0][0]).toBe(
            side === "before" ? "Source baseline" : "Candidate baseline",
          );
          const callback = vi.fn(async (tx: Tx) => {
            await tx.run(sql`UPDATE namespace SET name='Candidate baseline'`);
          });
          await runActionWorkspaceMigrationBatch(reopened.db, request!, 0, callback);
          expect(callback).toHaveBeenCalledTimes(side === "before" ? 1 : 0);
        }
      }
      if (!(phase === "activate" && side === "after")) {
        await expect(
          createNamespace(reopened.db, context, { name: "Blocked during recovery" }),
        ).rejects.toThrow("blocked by a transition");
        await prepareActionWorkspaceBaseline(reopened.db, request!, createTestDB);
      }
      await activateActionWorkspaceBaseline(reopened.db, request!);
      await createNamespace(reopened.db, context, { name: "Recorded after recovery" });
      expect(await rows(reopened.db, sql`SELECT count(*) FROM action`)).toEqual([[1]]);
      expect((await rows(reopened.db, sql`SELECT epoch_id FROM action`))[0][0]).toBe(
        phase === "stage" ? "epoch" : "next",
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exit;
    }
  },
  45000,
);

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

it("resumes populated initialization after reopen while another connection and no-op services remain blocked", async () => {
  const f = await fixture(false);
  await f.db.run(sql`INSERT INTO namespace VALUES('seeded','Seeded workspace',0)`);
  const staged = await stageActionWorkspaceInitialization(f.db, { id: "initialize", identity });
  const other = await f.connect();
  await expect(createNamespace(other.db, context, { name: "Blocked" })).rejects.toThrow(
    "blocked by a transition",
  );
  f.opened.close();
  connections.delete(f.opened);
  const reopened = await f.connect();
  expect((await inspectActionWorkspaceTransition(reopened.db, staged.request)).phase).toBe(
    "validation-pending",
  );
  await prepareActionWorkspaceBaseline(reopened.db, staged.request, createTestDB);
  reopened.close();
  connections.delete(reopened);
  const activation = await f.connect();
  await activateActionWorkspaceBaseline(activation.db, staged.request);
  await createNamespace(activation.db, context, { name: "Captured after activation" });
  expect((await rows(activation.db, sql`SELECT count(*) FROM action`))[0][0]).toBe(1);
  expect(
    (
      await captureActionWorkspaceCheckpoint(activation.db, identity, "restart")
    ).shared.projection.tables.find((table) => table.name === "namespace")!.rows,
  ).toHaveLength(2);
});

it("initializes managed image baselines, preserves retention through cleanup and refuses changed bytes", async () => {
  const f = await fixture(false),
    image = await storeImage(f.root, f.db, "baseline.svg", Buffer.from("<svg/>"));
  await f.db.run(sql`INSERT INTO namespace VALUES('seeded',${"kozane-image:" + image},0)`);
  const manifests = await rows(
    f.db,
    sql`SELECT filename,byte_length,sha256 FROM local_image_upload`,
  );
  const catalog = {
    version: 1 as const,
    entries: manifests.map((row) => ({
      name: ".kozane/assets/images/" + String(row[0]),
      byteLength: Number(row[1]),
      sha256: String(row[2]),
    })),
  };
  const options = {
    db: f.db,
    initialization: { id: "managed", identity },
    catalog,
    createValidationDatabase: createTestDB,
  };
  await stageActionWorkspaceInitialization(f.db, options.initialization, catalog);
  const imageFile = join(imageDirectory(f.root), image.split("/").at(-1)!);
  await fs.writeFile(imageFile, "changed image bytes");
  await expect(initializeManagedActionWorkspace(options)).rejects.toThrow("needs review");
  expect(await rows(f.db, sql`SELECT 1 FROM action_workspace_enrollment`)).toEqual([]);
  expect(await fs.readFile(imageFile, "utf8")).toBe("changed image bytes");
  await fs.writeFile(imageFile, "<svg/>");
  await initializeManagedActionWorkspace(options);
  await prepareHostedServiceAction({
    db: f.db,
    context,
    kind: "namespaces.rename",
    input: { args: { namespaceId: "seeded" }, body: { name: "No longer live" } },
  })();
  await collectUnusedImages(f.root, f.db, Date.now() + 1000 * 60 * 60 * 24 * 100);
  expect(
    await fs
      .readFile(join(imageDirectory(f.root), image.split("/").at(-1)!), "utf8")
      .catch(() =>
        fs.readFile(join(imageDirectory(f.root), ".retained", image.split("/").at(-1)!), "utf8"),
      ),
  ).toBe("<svg/>");
  const before = await state(f.db);
  expect((await initializeManagedActionWorkspace(options)).changed).toBe(false);
  expect(await state(f.db)).toEqual(before);
});

it("publishes a complete managed recovery bundle from one captured plan and reuses it after local publication writes", async () => {
  const f = await fixture();
  await createNamespace(f.db, context, { name: "Captured bundle source" });
  const plan = await prepareManagedWorkspaceRecoveryBundle({
    db: f.db,
    identity,
    checkpointId: "bundle",
    catalog: { version: 1, entries: [] },
  });
  const saved = await publishManagedWorkspaceRecoveryBundle(f.db, plan, createTestDB);
  expect(saved.contents).toEqual(plan.contents.contents);
  expect(saved.publication.changed).toBe(true);
  expect(
    (await publishManagedWorkspaceRecoveryBundle(f.db, plan, createTestDB)).publication.changed,
  ).toBe(false);
  expect(await fs.readFile(saved.publication.path, "utf8")).toBe(
    JSON.stringify(plan.contents.bundle.index),
  );
}, 90000);

it.each([false, true])(
  "captures directory creation before confirming only local evidence (scoped=%s)",
  async (scoped) => {
    const f = await fixture();
    const ns = await createNamespace(f.db, context, { name: "Workspace" });
    const scope = scoped
      ? await prepareHostedServiceAction({
          db: f.db,
          context,
          kind: "scopes.create",
          input: { args: { namespaceId: ns.id }, body: { name: "Scope" } },
        })()
      : undefined;
    const scopeId = scope?.result.id;
    const id = await claim(f, ns.id, scopeId);
    const [[actionId, kind, version, input]] = await rows(
      f.db,
      sql`SELECT id,kind,contract_ver,input FROM action WHERE kind LIKE 'taskspaces.%'`,
    );
    expect([kind, version, JSON.parse(String(input))]).toEqual([
      scoped ? "taskspaces.create" : "taskspaces.createExact",
      1,
      {
        args: { namespaceId: ns.id },
        body: { name: "Exact label", scopeId: scopeId ?? null },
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

it("captures exact creation and compensation and closes the record of a refused directory", async () => {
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
    ["taskspaces.createExact", 1],
    ["taskspaces.remove", 1],
  ]);
  expect(await rows(f.db, sql`SELECT 1 FROM taskspace`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT 1 FROM taskspace_local`)).toEqual([]);
  const [[state, error, reason]] = await rows(
    f.db,
    sql`SELECT state,error,abandon_reason FROM local_file_operation`,
  );
  expect(state).toBe("abandoned");
  expect(String(error)).toContain("exist");
  expect(String(reason)).toContain("Refused without changing the disk");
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

it("owns exact creation input and completion and ignores the removed recording option", async () => {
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
  const nextOptions = { ...options, body: { name: "Explicit", scopeId: null }, complete };
  const getter = vi.fn(() => {
    throw Error("Removed recording option was read");
  });
  Object.defineProperty(nextOptions, "recording", { get: getter });
  const next = await prepareExactTaskspaceCreationAction(nextOptions)();
  expect(next.result.name).toBe("Explicit");
  expect(getter).not.toHaveBeenCalled();
  expect(complete).toHaveBeenCalledTimes(2);
  expect(
    await rows(f.db, sql`SELECT id FROM action WHERE kind='taskspaces.createExact' ORDER BY seq`),
  ).toEqual([[result.group.invocation.id], [next.group.invocation.id]]);
  expect(
    await rows(
      f.db,
      sql`SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${next.group.invocation.id}`,
    ),
  ).toEqual([["retained"]]);
});

it("refuses managed unenrolled exact claims before shared or local directory work", async () => {
  const f = await fixture(false);
  await f.db.run(sql`INSERT INTO namespace VALUES('namespace','Ordinary',0)`);
  const before = await state(f.db);
  await expect(claim(f, "namespace")).rejects.toThrow("require workspace enrollment");
  expect(await state(f.db)).toEqual(before);
  expect(await fs.readdir(f.root)).toEqual([".kozane"]);
  expect(await rows(f.db, sql`SELECT 1 FROM action`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT 1 FROM local_asset_manifest`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT state FROM local_file_operation`)).toEqual([]);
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

it("separates enrolled file and layout work from captured label and removal roots", async () => {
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
  await renameTaskspaceLabel({ db: f.db }, params, { name: "Renamed" });
  expect(await rows(f.db, sql`SELECT path FROM taskspace_local WHERE taskspace_id=${id}`)).toEqual([
    ["claimed"],
  ]);
  const labelled = await rows(f.db, sql`SELECT * FROM action ORDER BY seq`);
  await journalTaskspaceDirectoryChange(
    {
      db: f.db,
      root: f.root,
      namespaceId: ns.id,
      original: (await readDirectoryTaskspace(f.db, id))!,
      request: { operation: "layout", targetPath: "Renamed" },
      recheck: async () => {},
    },
    () =>
      moveTaskspaceDirectory({
        workspaceRoot: f.root,
        storedPath: "claimed",
        taskspaceId: id,
        nextStored: "Renamed",
      }),
    (tx, next) => updateTaskspaceLocationInTx({ db: tx, taskspaceId: id, path: next }),
  );
  expect(await rows(f.db, sql`SELECT * FROM action ORDER BY seq`)).toEqual(labelled);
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
    ["taskspaces.createExact", 1],
    ["taskspaces.rename", 1],
    ["taskspaces.remove", 1],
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

it.each(["kept", "missing"] as const)(
  "captures shared removal through the native host when the directory is %s",
  async (outcome) => {
    const f = await fixture();
    await fs.writeFile(
      join(f.root, ".kozane", "config.json"),
      JSON.stringify({
        name: "Workspace",
        taskspace: { defaultDir: outcome === "kept" ? "elsewhere" : ".", namespaceDirs: false },
      }),
    );
    vi.stubEnv("KOZANE_WORKSPACE_ROOT", f.root);
    _resetWorkspaceRootForTest();
    const ns = await createNamespace(f.db, context, { name: "Workspace" });
    const id = await claim(f, ns.id);
    await f.db.run(
      sql`UPDATE taskspace_local SET last_seen_at=9007199254740993 WHERE taskspace_id=${id}`,
    );
    const observation = () =>
      rows(
        f.db,
        sql`SELECT path,path_kind,typeof(last_seen_at),hex(last_seen_at) FROM taskspace_local WHERE taskspace_id=${id}`,
      );
    const local = await observation();
    const journal = await rows(f.db, sql`SELECT * FROM local_file_operation`);
    const marker = await fs.readFile(join(f.root, "claimed", TASKSPACE_MARKER_FILE));
    if (outcome === "missing") await fs.rm(join(f.root, "claimed"), { recursive: true });
    expect(await removeTaskspace({ db: f.db }, { namespaceId: ns.id, taskspaceId: id })).toEqual({
      ok: true,
      directory: outcome,
    });
    expect(await observation()).toEqual(local);
    expect(await rows(f.db, sql`SELECT * FROM local_file_operation`)).toEqual(journal);
    expect(await rows(f.db, sql`SELECT id FROM taskspace WHERE id=${id}`)).toEqual([]);
    const [[root]] = await rows(f.db, sql`SELECT id FROM action WHERE kind='taskspaces.remove'`);
    expect(
      await rows(
        f.db,
        sql`SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${String(root)}`,
      ),
    ).toEqual([["retained"]]);
    expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
    if (outcome === "kept")
      expect(await fs.readFile(join(f.root, "claimed", TASKSPACE_MARKER_FILE))).toEqual(marker);
    else await expect(fs.lstat(join(f.root, "claimed"))).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("retains pending local evidence after captured removal commit failure and recovers once", async () => {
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
        if ((await tx.values(sql`SELECT 1 FROM action WHERE kind='taskspaces.remove'`)).length)
          throw failure;
        return result;
      }),
  });
  bindEnrolledServiceActions(proxy, serviceWorkspaceFile(f.db)!);
  await expect(
    removeTaskspace({ db: proxy }, { namespaceId: ns.id, taskspaceId: id }),
  ).rejects.toThrow("needs recovery");
  expect(await rows(f.db, sql`SELECT * FROM action ORDER BY seq`)).toEqual(history);
  expect(await rows(f.db, sql`SELECT name FROM taskspace WHERE id=${id}`)).toEqual([
    ["Exact label"],
  ]);
  await expect(fs.lstat(join(f.root, "claimed"))).rejects.toMatchObject({ code: "ENOENT" });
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
  expect(await rows(f.db, sql`SELECT name FROM taskspace WHERE id=${id}`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT path FROM taskspace_local WHERE taskspace_id=${id}`)).toEqual([
    ["claimed"],
  ]);
  expect(await rows(f.db, sql`SELECT 1 FROM action WHERE kind='taskspaces.remove'`)).toHaveLength(
    1,
  );
});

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

it("captures card placement and namespace moves through the native host", async () => {
  const f = await fixture();
  const source = await createNamespace(f.db, context, { name: "Placement source" });
  const target = await createNamespace(f.db, context, { name: "Placement destination" });
  const partitionId = String(
    (await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${source.id}`))[0][0],
  );
  const partition = await createPartition(f.db, context, source.id, { name: "Archive" });
  const layer = await createLayer(f.db, context, source.id, { name: "Sketch" });
  const first = await createCard(f.db, context, source.id, { partitionId, content: "First" });
  const second = await createCard(f.db, context, source.id, { partitionId, content: "Second" });
  await createCard(f.db, context, source.id, {
    partitionId,
    layerId: layer.id,
    content: "Resident",
  });
  const timestamps = () =>
    rows(
      f.db,
      sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    );
  const before = await timestamps();
  const cardIds = [second.id, first.id];
  const operations = [
    {
      kind: "cards.updatePositions",
      body: {
        positions: [
          { cardId: first.id, posX: 99999.6, posY: -20.6 },
          { cardId: second.id, posX: 10.6, posY: 20.4 },
        ],
      },
      run: updateCardPositions,
    },
    { kind: "cards.setLayer", body: { cardIds, layerId: layer.id }, run: setCardLayer },
    {
      kind: "cards.setPartition",
      body: { cardIds, partitionId: partition.id },
      run: setCardPartition,
    },
    { kind: "cards.setStacking", body: { cardIds, direction: "front" }, run: setCardStacking },
  ];
  for (const operation of operations)
    expect(await operation.run(f.db, context, source.id, operation.body)).toMatchObject({
      ok: true,
    });
  const body = { cardIds, targetNamespaceId: target.id };
  expect(await moveCards(f.db, context, source.id, body)).toEqual({ ok: true });
  expect(await timestamps()).toEqual(before);
  expect(await rows(f.db, sql`SELECT pos_x,pos_y FROM card WHERE id=${first.id}`)).toEqual([
    [5600, 0],
  ]);
  expect(await rows(f.db, sql`SELECT pos_x,pos_y FROM card WHERE id=${second.id}`)).toEqual([
    [11, 20],
  ]);
  const roots = await rows(
    f.db,
    sql`SELECT id,kind,contract_ver FROM action WHERE kind IN ('cards.updatePositions','cards.setLayer','cards.setPartition','cards.setStacking','cards.move') ORDER BY seq`,
  );
  expect(roots.map((row) => row.slice(1))).toEqual([
    ...operations.map((operation) => [operation.kind, 1]),
    ["cards.move", 1],
  ]);
  for (const [index, [id]] of roots.entries()) {
    const history = await readActionHistoryRoot(f.db, String(id));
    expect(history!.root.input).toEqual({
      args: { namespaceId: source.id },
      body: index < operations.length ? operations[index].body : body,
    });
    if (index < operations.length) expect(history!.root.generated).toEqual({});
    else {
      const [[partitionId]] = await rows(
        f.db,
        sql`SELECT id FROM partition WHERE namespace_id=${target.id} AND name='Archive'`,
      );
      const [[layerId]] = await rows(
        f.db,
        sql`SELECT id FROM layer WHERE namespace_id=${target.id} AND name='Sketch'`,
      );
      expect(Object.values(history!.root.generated)).toHaveLength(2);
      expect(Object.values(history!.root.generated)).toEqual(
        expect.arrayContaining([
          { type: "entity-id", value: partitionId },
          { type: "entity-id", value: layerId },
        ]),
      );
      expect(
        await rows(
          f.db,
          sql`SELECT partition_id,layer_id FROM card WHERE id IN (${first.id},${second.id})`,
        ),
      ).toEqual([
        [partitionId, layerId],
        [partitionId, layerId],
      ]);
    }
  }
  await readActionWorkspaceMaterialization(f.db, identity);
});

it("captures card splitting with one shared clock and inherited memberships through the native host", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const [[partitionId]] = await rows(
    f.db,
    sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`,
  );
  const scope = await scopes.create(f.db, context, { name: "Inherited" });
  const source = await createCard(f.db, context, ns.id, {
    partitionId,
    content: "First thought. Second thought。第三の考え",
    posX: 50,
    posY: 60,
  });
  await updateCard(f.db, context, ns.id, source.id, { width: 180 });
  await scopes.addMembers(f.db, context, ns.id, scope.id, { cardIds: [source.id] });
  const clock = 1700000000;
  vi.spyOn(Date, "now").mockReturnValue(clock * 1000);
  const body = { cardId: source.id };
  const result = await squashCard(f.db, context, ns.id, body);
  expect(result.inventory.name).toBe("Squash 1");
  expect(result.cards.map((card) => card.content)).toEqual([
    "First thought",
    "Second thought",
    "第三の考え",
  ]);
  expect(result.cards.map((card) => card.inventory)).toEqual(
    [0, 1, 2].map((slot) => ({ id: result.inventory.id, slot })),
  );
  for (const card of result.cards) {
    expect(card.partitionId).toBe(partitionId);
    expect(card.width).toBe(180);
    expect(card.glueId).toBeNull();
    expect(card.createdAt).toEqual(new Date(clock * 1000));
    expect(card.updatedAt).toEqual(new Date(clock * 1000));
  }
  expect(await rows(f.db, sql`SELECT id FROM card WHERE id=${source.id}`)).toEqual([]);
  expect(
    new Set(
      (await rows(f.db, sql`SELECT card_id FROM scope_rel WHERE scope_id=${scope.id}`)).map(
        (row) => row[0],
      ),
    ),
  ).toEqual(new Set(result.cards.map((card) => card.id)));
  const [[rootId]] = await rows(f.db, sql`SELECT id FROM action WHERE kind='cards.squash'`);
  const history = await readActionHistoryRoot(f.db, String(rootId));
  expect(history).not.toBeNull();
  expect(history!.root.input).toEqual({ args: { namespaceId: ns.id }, body });
  expect(Object.values(history!.root.generated)).toEqual(
    expect.arrayContaining([
      ...[result.inventory.id, ...result.cards.map((card) => card.id)].map((value) => ({
        type: "entity-id",
        value,
      })),
      { type: "clock", value: clock },
    ]),
  );
  expect(Object.values(history!.root.generated)).toHaveLength(5);
  expect(
    await rows(
      f.db,
      sql`SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${rootId}`,
    ),
  ).toEqual([["retained"]]);
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
});

it("captures global scopes, membership and area services through the native host", async () => {
  const f = await fixture();
  const limits = createServiceContext({ canvasWidth: 12000, canvasHeight: 9000 });
  const scope = await scopes.create(f.db, limits, { name: " Global " });
  expect(await rows(f.db, sql`SELECT id FROM namespace`)).toEqual([]);
  const [[createId]] = await rows(f.db, sql`SELECT id FROM action WHERE kind='scopes.create'`);
  const created = await readActionHistoryRoot(f.db, String(createId));
  expect(created!.root.input).toEqual({
    args: { namespaceId: "" },
    body: { name: " Global " },
  });
  expect(await scopes.rename(f.db, limits, "missing", scope.id, { name: " Renamed " })).toEqual({
    id: scope.id,
    name: "Renamed",
  });
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const [[partitionId]] = await rows(
    f.db,
    sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`,
  );
  const first = await createCard(f.db, context, ns.id, { partitionId, content: "First" });
  const second = await createCard(f.db, context, ns.id, { partitionId, content: "Second" });
  const before = await rows(f.db, sql`SELECT * FROM card ORDER BY id`);
  expect(
    await scopes.addMembers(f.db, limits, ns.id, scope.id, {
      cardIds: [first.id, second.id],
    }),
  ).toEqual({ ok: true });
  expect(
    await scopes.removeMembers(f.db, limits, ns.id, scope.id, {
      cardIds: [first.id],
    }),
  ).toEqual({ ok: true });
  const area = await scopes.createArea(f.db, limits, ns.id, scope.id, {
    posX: 12345.6,
    posY: -40.6,
    width: 10.4,
    height: 200.6,
  });
  expect(area).toEqual({
    id: area.id,
    scopeId: scope.id,
    namespaceId: ns.id,
    posX: 11880,
    posY: 0,
    width: 120,
    height: 201,
  });
  const body = { posX: 10.6, posY: 20.4, width: 640.5, height: 480.2 };
  expect(await scopes.updateArea(f.db, limits, ns.id, scope.id, area.id, body)).toEqual({
    id: area.id,
    scopeId: scope.id,
    namespaceId: ns.id,
    posX: 11,
    posY: 20,
    width: 641,
    height: 480,
  });
  const [[updateId]] = await rows(f.db, sql`SELECT id FROM action WHERE kind='scopes.updateArea'`);
  const updated = await readActionHistoryRoot(f.db, String(updateId));
  expect(updated!.root.input).toEqual({
    args: { namespaceId: ns.id, scopeId: scope.id, areaId: area.id },
    body,
  });
  expect(updated!.root.generated).toEqual({});
  expect(await scopes.removeArea(f.db, limits, ns.id, scope.id, area.id)).toEqual({ ok: true });
  expect(await scopes.remove(f.db, limits, ns.id, scope.id)).toEqual({ ok: true });
  expect(await rows(f.db, sql`SELECT id FROM scope`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT scope_id FROM scope_rel`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT id FROM scope_area`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT * FROM card ORDER BY id`)).toEqual(before);
  expect(
    await rows(
      f.db,
      sql`SELECT kind,contract_ver FROM action WHERE kind LIKE 'scopes.%' ORDER BY seq`,
    ),
  ).toEqual([
    ["scopes.create", 1],
    ["scopes.rename", 1],
    ["scopes.addMembers", 1],
    ["scopes.removeMembers", 1],
    ["scopes.createArea", 1],
    ["scopes.updateArea", 1],
    ["scopes.removeArea", 1],
    ["scopes.remove", 1],
  ]);
  expect(
    await rows(
      f.db,
      sql`SELECT count(*) FROM local_asset_manifest WHERE owner_kind='effect-set' AND state='retained'
    AND owner_id IN (SELECT id FROM action WHERE kind LIKE 'scopes.%')`,
    ),
  ).toEqual([[8]]);
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
});

it("captures glue replacement, orphan cleanup and no-effect removal through the native host", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const [[partitionId]] = await rows(
    f.db,
    sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`,
  );
  const first = await createCard(f.db, context, ns.id, { partitionId, content: "First" });
  const second = await createCard(f.db, context, ns.id, { partitionId, content: "Second" });
  const third = await createCard(f.db, context, ns.id, { partitionId, content: "Third" });
  const before = await rows(f.db, sql`SELECT * FROM card ORDER BY id`);
  const original = await glues.create(f.db, context, ns.id, { cardIds: [first.id, second.id] });
  const body = { cardIds: [third.id, first.id] };
  const replacement = await glues.create(f.db, context, ns.id, body);
  expect(replacement).toEqual({ glueId: replacement.glueId, clearedCardIds: [second.id] });
  expect(replacement.glueId).not.toBe(original.glueId);
  expect(await rows(f.db, sql`SELECT id FROM glue`)).toEqual([[replacement.glueId]]);
  expect(await rows(f.db, sql`SELECT card_id FROM glue_rel ORDER BY card_id`)).toEqual([
    [first.id],
    [third.id],
  ]);
  const [[rootId]] = await rows(
    f.db,
    sql`SELECT id FROM action WHERE kind='glues.create' ORDER BY seq DESC LIMIT 1`,
  );
  const history = await readActionHistoryRoot(f.db, String(rootId));
  expect(history).not.toBeNull();
  expect(history!.root.input).toEqual({ args: { namespaceId: ns.id }, body });
  expect(Object.values(history!.root.generated)).toEqual([
    { type: "entity-id", value: replacement.glueId },
  ]);
  expect(await glues.remove(f.db, context, ns.id, { cardIds: [first.id] })).toEqual({
    ok: true,
    clearedCardIds: [first.id, third.id],
  });
  expect(await glues.remove(f.db, context, ns.id, { cardIds: [second.id] })).toEqual({
    ok: true,
    clearedCardIds: [second.id],
  });
  const [[noopId]] = await rows(
    f.db,
    sql`SELECT id FROM action WHERE kind='glues.remove' ORDER BY seq DESC LIMIT 1`,
  );
  const noop = await readActionHistoryRoot(f.db, String(noopId));
  expect(noop).not.toBeNull();
  expect(noop!.root.generated).toEqual({});
  expect(noop!.effectSets.flatMap((set) => set.effects)).toEqual([]);
  expect(await rows(f.db, sql`SELECT id FROM glue`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT card_id FROM glue_rel`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT * FROM card ORDER BY id`)).toEqual(before);
  expect(
    await rows(
      f.db,
      sql`SELECT kind,contract_ver FROM action WHERE kind LIKE 'glues.%' ORDER BY seq`,
    ),
  ).toEqual([
    ["glues.create", 1],
    ["glues.create", 1],
    ["glues.remove", 1],
    ["glues.remove", 1],
  ]);
  expect(
    await rows(
      f.db,
      sql`SELECT count(*) FROM local_asset_manifest WHERE owner_kind='effect-set' AND state='retained'
    AND owner_id IN (SELECT id FROM action WHERE kind LIKE 'glues.%')`,
    ),
  ).toEqual([[4]]);
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
});

it("captures inventory services and card storage through the native host", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const [[partitionId]] = await rows(
    f.db,
    sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`,
  );
  const first = await createCard(f.db, context, ns.id, {
    partitionId,
    content: "First",
    posX: 40,
    posY: 80,
  });
  const second = await createCard(f.db, context, ns.id, {
    partitionId,
    content: "Second",
    posX: 60,
    posY: 100,
  });
  const timestamps = () =>
    rows(
      f.db,
      sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
    );
  const before = await timestamps();
  const limits = createServiceContext({ canvasWidth: 12000, canvasHeight: 9000 });
  const tray = await inventories.create(f.db, limits, ns.id, {
    name: " Tools ",
    posX: 12345.6,
    posY: -40.6,
  });
  expect(tray).toEqual({ id: tray.id, namespaceId: ns.id, name: "Tools", posX: 12000, posY: 0 });
  expect(
    await inventories.update(f.db, limits, ns.id, tray.id, {
      name: " Later ",
      posX: 9000.4,
      posY: 7000.6,
    }),
  ).toEqual({ id: tray.id, namespaceId: ns.id, name: "Later", posX: 9000, posY: 7001 });
  const body = { cardIds: [first.id, second.id], slot: 0 };
  expect(await inventories.stow(f.db, limits, ns.id, tray.id, body)).toEqual({
    placements: [
      { cardId: first.id, inventoryId: tray.id, slot: 0 },
      { cardId: second.id, inventoryId: tray.id, slot: 1 },
    ],
    clearedCardIds: [first.id, second.id],
  });
  const [[rootId]] = await rows(f.db, sql`SELECT id FROM action WHERE kind='inventories.stow'`);
  const history = await readActionHistoryRoot(f.db, String(rootId));
  expect(history).not.toBeNull();
  expect(history!.root.input).toEqual({ args: { namespaceId: ns.id, inventoryId: tray.id }, body });
  expect(history!.root.generated).toEqual({});
  expect(
    await inventories.take(f.db, limits, ns.id, {
      cards: [{ cardId: first.id, posX: 12345.6, posY: -40.6 }],
    }),
  ).toEqual({ cards: [{ cardId: first.id, posX: 12000, posY: 0 }] });
  expect(await inventories.remove(f.db, limits, ns.id, tray.id)).toEqual({
    releasedCardIds: [second.id],
  });
  expect(await timestamps()).toEqual(before);
  expect(
    await rows(
      f.db,
      sql`SELECT inventory_id,inventory_slot,pos_x,pos_y FROM card WHERE id=${first.id}`,
    ),
  ).toEqual([[null, null, 12000, 0]]);
  expect(
    await rows(
      f.db,
      sql`SELECT inventory_id,inventory_slot,pos_x,pos_y FROM card WHERE id=${second.id}`,
    ),
  ).toEqual([[null, null, 60, 100]]);
  expect(await rows(f.db, sql`SELECT id FROM inventory`)).toEqual([]);
  expect(
    await rows(
      f.db,
      sql`SELECT kind,contract_ver FROM action WHERE kind LIKE 'inventories.%' ORDER BY seq`,
    ),
  ).toEqual([
    ["inventories.create", 1],
    ["inventories.update", 1],
    ["inventories.stow", 1],
    ["inventories.take", 1],
    ["inventories.remove", 1],
  ]);
  expect(
    await rows(
      f.db,
      sql`SELECT count(*) FROM local_asset_manifest WHERE owner_kind='effect-set' AND state='retained'
      AND owner_id IN (SELECT id FROM action WHERE kind LIKE 'inventories.%')`,
    ),
  ).toEqual([[5]]);
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
});

it("captures warp services with original coordinates and configured limits through the native host", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const limits = createServiceContext({ canvasWidth: 12000, canvasHeight: 9000 });
  const created = await createWarp(f.db, limits, ns.id, { posX: 12345.6, posY: -40.6 });
  expect(created).toEqual({ id: created.id, namespaceId: ns.id, posX: 12000, posY: 0 });
  const body = { posX: 9000.4, posY: 7000.6 };
  expect(await updateWarp(f.db, limits, ns.id, created.id, body)).toEqual({
    id: created.id,
    namespaceId: ns.id,
    posX: 9000,
    posY: 7001,
  });
  const [[rootId]] = await rows(f.db, sql`SELECT id FROM action WHERE kind='warps.update'`);
  const history = await readActionHistoryRoot(f.db, String(rootId));
  expect(history).not.toBeNull();
  expect(history!.root.input).toEqual({ args: { namespaceId: ns.id, warpId: created.id }, body });
  expect(history!.root.generated).toEqual({});
  expect(await removeWarp(f.db, limits, ns.id, created.id)).toEqual({ ok: true });
  expect(await rows(f.db, sql`SELECT id FROM warp`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT kind,contract_ver FROM action ORDER BY seq`)).toEqual([
    ["namespaces.create", 1],
    ["warps.create", 1],
    ["warps.update", 1],
    ["warps.remove", 1],
  ]);
  expect(
    await rows(
      f.db,
      sql`SELECT count(*) FROM local_asset_manifest WHERE owner_kind='effect-set' AND state='retained'
        AND owner_id IN (SELECT id FROM action WHERE kind LIKE 'warps.%')`,
    ),
  ).toEqual([[3]]);
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
});

it("captures partition services and card reassignment through the native host", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const [[defaultPartitionId]] = await rows(
    f.db,
    sql`SELECT id FROM partition WHERE namespace_id=${ns.id} AND is_default=1`,
  );
  const partition = await createPartition(f.db, context, ns.id, { name: "Draft" });
  await renamePartition(f.db, context, ns.id, partition.id, { name: "Finished" });
  const card = await createCard(f.db, context, ns.id, {
    partitionId: partition.id,
    content: "Retained",
  });
  const retainedCard = () =>
    rows(
      f.db,
      sql`SELECT layer_id,content,z_index,pos_x,pos_y,inventory_id,inventory_slot,taskspace_id,
        CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id=${card.id}`,
    );
  const before = await retainedCard();
  expect(await removePartition(f.db, context, ns.id, partition.id)).toEqual({
    ok: true,
    defaultPartitionId,
  });
  expect(await retainedCard()).toEqual(before);
  expect(await rows(f.db, sql`SELECT partition_id FROM card WHERE id=${card.id}`)).toEqual([
    [defaultPartitionId],
  ]);
  expect(await rows(f.db, sql`SELECT kind,contract_ver FROM action ORDER BY seq`)).toEqual([
    ["namespaces.create", 1],
    ["partitions.create", 1],
    ["partitions.rename", 1],
    ["cards.create", 1],
    ["partitions.remove", 1],
  ]);
  const [[rootId]] = await rows(f.db, sql`SELECT id FROM action WHERE kind='partitions.remove'`);
  const history = await readActionHistoryRoot(f.db, String(rootId));
  expect(history).not.toBeNull();
  expect(history!.root.generated).toEqual({});
  expect(
    await rows(
      f.db,
      sql`SELECT DISTINCT tbl FROM action_effect WHERE root_id=${rootId} ORDER BY tbl`,
    ),
  ).toEqual([["card"], ["partition"]]);
  expect(
    await rows(
      f.db,
      sql`SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${rootId}`,
    ),
  ).toEqual([["retained"]]);
  const actions = await rows(f.db, sql`SELECT * FROM action ORDER BY seq`);
  await expect(removePartition(f.db, context, ns.id, String(defaultPartitionId))).rejects.toThrow(
    "Cannot delete the default partition",
  );
  expect(await rows(f.db, sql`SELECT * FROM action ORDER BY seq`)).toEqual(actions);
  expect(await rows(f.db, sql`SELECT 1 FROM action_capture_scope`)).toEqual([]);
});

it("automatically captures namespace and layer services and a no-effect root without supplied recording", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const layer = await createLayer(f.db, context, ns.id, { name: "Draft" });
  await renameLayer(f.db, context, ns.id, layer.id, { name: "Finished" });
  const scope = await prepareHostedServiceAction({
    db: f.db,
    context,
    kind: "scopes.create",
    input: { args: { namespaceId: ns.id }, body: { name: "Unused" } },
  })();
  const partitionId = String(
    (await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`))[0][0],
  );
  const card = await createCard(f.db, context, ns.id, { partitionId, content: "Ungrouped" });
  const noop = await prepareHostedServiceAction({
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
  ).toEqual([
    ["baseline", "retained", '{"version":1,"entries":[]}'],
    ...Array.from({ length: 6 }, () => ["effect-set", "retained", '{"version":1,"entries":[]}']),
  ]);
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

it("captures card edits and pending upload completion through the native host", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Card edits" });
  const partitionId = String(
    (await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`))[0][0],
  );
  const card = await createCard(f.db, context, ns.id, { partitionId, content: "Original" });
  const before = await rows(
    f.db,
    sql`SELECT CAST(created_at AS TEXT) FROM card WHERE id=${card.id}`,
  );
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"></svg>');
  const url = await storeImage(f.root, f.db, "edited.svg", bytes);
  const filename = url.split("/").pop()!;
  expect(await rows(f.db, sql`SELECT state FROM local_image_upload`)).toEqual([["installed"]]);
  const clock = 1700000000;
  vi.spyOn(Date, "now").mockReturnValue(clock * 1000);
  const body = { content: `kozane-image:${url}`, posX: 99999.6, posY: -30.6, width: 360 };
  expect(await updateCard(f.db, context, ns.id, card.id, body)).toEqual({
    ok: true,
    stacking: [],
    content: body.content,
  });
  expect(await rows(f.db, sql`SELECT state FROM local_image_upload`)).toEqual([["completed"]]);
  expect(
    await rows(
      f.db,
      sql`SELECT CAST(created_at AS TEXT),updated_at,pos_x,pos_y,width FROM card WHERE id=${card.id}`,
    ),
  ).toEqual([[before[0][0], clock, 5600, 0, 360]]);
  const [[rootId]] = await rows(f.db, sql`SELECT id FROM action WHERE kind='cards.update'`);
  const history = await readActionHistoryRoot(f.db, String(rootId));
  expect(history!.root.input).toEqual({ args: { namespaceId: ns.id, cardId: card.id }, body });
  expect(Object.values(history!.root.generated)).toEqual([{ type: "clock", value: clock }]);
  const [[manifestState, manifest]] = await rows(
    f.db,
    sql`SELECT state,manifest FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${String(rootId)}`,
  );
  expect(manifestState).toBe("retained");
  expect(JSON.parse(String(manifest)).entries.map((entry: { name: string }) => entry.name)).toEqual(
    [`.kozane/assets/images/${filename}`],
  );

  // Field-only edits allocate no clock and preserve timestamps, including a no-effect root.
  await updateCard(f.db, context, ns.id, card.id, { layerId: card.layerId });
  const [[noopId]] = await rows(
    f.db,
    sql`SELECT id FROM action WHERE kind='cards.update' ORDER BY seq DESC LIMIT 1`,
  );
  const noop = await readActionHistoryRoot(f.db, String(noopId));
  expect(noop!.root.generated).toEqual({});
  expect(noop!.effectSets.flatMap((set) => set.effects)).toEqual([]);
  const beforeFailure = await state(f.db);
  await fs.writeFile(join(imageDirectory(f.root), filename), "changed bytes");
  await expect(updateCard(f.db, context, ns.id, card.id, { content: "Removed" })).rejects.toThrow(
    "Conflicting asset bytes",
  );
  expect(await state(f.db)).toEqual(beforeFailure);
  expect(await fs.readFile(join(imageDirectory(f.root), filename), "utf8")).toBe("changed bytes");
  await fs.writeFile(join(imageDirectory(f.root), filename), bytes);
  await updateCard(f.db, context, ns.id, card.id, { content: "Removed" });
  await collectUnusedImages(f.root, f.db);
  expect(await fs.readFile(join(imageDirectory(f.root), filename))).toEqual(bytes);
  await readActionWorkspaceMaterialization(f.db, identity);
});

it("captures single and batch card deletion with durable image cleanup through the native host", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Card deletion" });
  const partitionId = String(
    (await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${ns.id}`))[0][0],
  );
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="3"></svg>');
  const url = await storeImage(f.root, f.db, "retained.svg", bytes);
  const name = url.split("/").pop()!;
  const first = await createCard(f.db, context, ns.id, {
    partitionId,
    content: `kozane-image:${url}`,
  });
  const second = await createCard(f.db, context, ns.id, {
    partitionId,
    content: `kozane-image:${url}`,
  });
  const pending = join(imageDirectory(f.root), ".pending-delete");
  const single = async () => {
    const images = prepareImageDeletion(f.root, f.db);
    const result = await removeOneCard(f.db, context, ns.id, first.id, {
      before: images.capture,
      complete: images.complete,
    });
    await images.committed();
    return result;
  };
  await fs.writeFile(pending, "blocked");
  const before = await state(f.db);
  await expect(single()).rejects.toThrow("Image cleanup directory is unsafe");
  expect(await state(f.db)).toEqual(before);
  expect(await fs.readFile(pending, "utf8")).toBe("blocked");
  await fs.rm(pending);
  expect(await single()).toEqual({ ok: true });
  const images = prepareImageDeletion(f.root, f.db);
  const body = { cardIds: [second.id] };
  expect(
    await removeCards(f.db, context, ns.id, body, {
      before: images.capture,
      complete: images.complete,
    }),
  ).toEqual({ ok: true });
  await images.committed();
  expect(await rows(f.db, sql`SELECT id FROM card`)).toEqual([]);
  expect(await fs.readdir(pending)).toEqual([name]);
  expect(await fs.readFile(join(imageDirectory(f.root), name))).toEqual(bytes);
  const roots = await rows(
    f.db,
    sql`SELECT id,kind FROM action WHERE kind IN ('cards.removeOne','cards.remove') ORDER BY seq`,
  );
  expect(roots.map((row) => row[1])).toEqual(["cards.removeOne", "cards.remove"]);
  for (const [id, kind] of roots) {
    const history = await readActionHistoryRoot(f.db, String(id));
    expect(history!.root.generated).toEqual({});
    expect(history!.root.input).toEqual(
      kind === "cards.removeOne"
        ? { args: { namespaceId: ns.id, cardId: first.id } }
        : { args: { namespaceId: ns.id }, body },
    );
    const [[manifestState, manifest]] = await rows(
      f.db,
      sql`SELECT state,manifest FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${String(id)}`,
    );
    expect(manifestState).toBe("retained");
    expect(
      JSON.parse(String(manifest)).entries.map((entry: { name: string }) => entry.name),
    ).toEqual([`.kozane/assets/images/${name}`]);
  }
  await collectUnusedImages(f.root, f.db);
  expect(await fs.readFile(join(imageDirectory(f.root), name))).toEqual(bytes);
  await readActionWorkspaceMaterialization(f.db, identity);
});

it("rolls back rows, history, sequence and manifests after local completion fails and permits retry", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const before = await state(f.db);
  const failure = Error("Local completion refused");
  await expect(
    prepareHostedServiceAction({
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

it("refuses unenrolled service writes without changing shared rows or capture evidence", async () => {
  const f = await fixture(false);
  const before = await state(f.db);
  await expect(createNamespace(f.db, context, { name: "Ordinary" })).rejects.toThrow(
    "Managed service writes require workspace enrollment",
  );
  expect(await state(f.db)).toEqual(before);
  expect(await rows(f.db, sql`SELECT 1 FROM action`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT 1 FROM local_asset_manifest`)).toEqual([]);
});

it.each(["service", "exact"])(
  "refuses a raw managed %s write before a host is installed",
  async (kind) => {
    const f = await fixture(false);
    await f.db.run(sql`INSERT INTO namespace VALUES('namespace','Ordinary',0)`);
    const raw = await openRawDb(fileDbUrl(f.path));
    connections.add(raw);
    const before = await state(f.db);
    const execute =
      kind === "service"
        ? prepareHostedServiceAction({
            db: raw.db,
            context,
            kind: "namespaces.create",
            input: { args: {}, body: { name: "Uncaptured" } },
          })
        : prepareExactTaskspaceCreationAction({
            db: raw.db,
            context,
            namespaceId: "namespace",
            body: { name: "Uncaptured", scopeId: null },
            complete: async () => {
              throw Error("Unexpected local completion");
            },
          });
    await expect(execute()).rejects.toThrow(
      "Managed service writes require an enrolled action host",
    );
    expect(await state(f.db)).toEqual(before);
  },
);

it("uses the managed host installed after preparing a service action", async () => {
  const f = await fixture();
  const raw = await openRawDb(fileDbUrl(f.path));
  connections.add(raw);
  const execute = prepareHostedServiceAction({
    db: raw.db,
    context,
    kind: "namespaces.create",
    input: { args: {}, body: { name: "Prepared before host installation" } },
  });
  bindEnrolledServiceActions(raw.db, serviceWorkspaceFile(raw.db)!);
  await execute();
  expect(await rows(f.db, sql`SELECT kind FROM action`)).toEqual([["namespaces.create"]]);
  expect(
    await rows(f.db, sql`SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set'`),
  ).toEqual([["retained"]]);
});

it("refuses managed writes before the enrollment migration without changing historical rows", async () => {
  const f = await fixture(false);
  await withMigration(f.db, async () => [
    ...UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL.map((text) => ({ sql: text, args: [] })),
    { sql: "DELETE FROM __drizzle_migrations WHERE created_at=?", args: [migrations.at(-1)!.when] },
  ]);
  await expect(createNamespace(f.db, context, { name: "Historical" })).rejects.toThrow(
    "Managed service writes require workspace enrollment migrations",
  );
  expect(await rows(f.db, sql`SELECT 1 FROM namespace`)).toEqual([]);
  expect(await rows(f.db, sql`SELECT 1 FROM action`)).toEqual([]);
});

it("preserves domain conflict identity and owns prepared inputs before host admission yields", async () => {
  const f = await fixture();
  const ns = await createNamespace(f.db, context, { name: "Workspace" });
  const input = { args: { namespaceId: ns.id }, body: { name: "Owned" } };
  const prepared = prepareHostedServiceAction({ db: f.db, context, kind: "layers.create", input });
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

it("owns shared service preparation inputs and ignores the removed recording option", async () => {
  const f = await fixture(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  const options = {
    db: f.db,
    context,
    kind: "namespaces.create" as const,
    input: { args: {}, body: { name: "Captured" } },
  };
  Object.defineProperty(options, "recording", { get: getter });
  const { result, group } = await prepareHostedServiceAction(options)();
  expect(getter).not.toHaveBeenCalled();
  expect(result.name).toBe("Captured");
  expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
    group.invocation.input,
  );
  expect(
    await rows(
      f.db,
      sql`SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${group.invocation.id}`,
    ),
  ).toEqual([["retained"]]);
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
        prepareHostedServiceAction({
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
