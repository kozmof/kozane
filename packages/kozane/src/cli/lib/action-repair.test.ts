import { migrations } from "../../../../core/src/generated/migrations.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash, webcrypto } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  createServiceActionRegistry,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createTestDB } from "../../test-utils/db.js";
import { failedCommit } from "../../test-utils/workspace-maintenance-fixture.js";
import { createServiceContext, type Tx } from "../../db/database.js";
import {
  inspectAssetManifest,
  reserveAssetManifest,
  reserveAssetManifestInTx,
} from "../../db/api/asset-manifest.js";
import { retainImageManifestInTx } from "../../lib/server/image-manifest-retention.js";
import {
  type ActionCaptureFactory,
  type ActionImagePublisher,
} from "../../lib/server/captured-action-images.js";
import { recordImageActionFixture } from "../../test-utils/record-image-action.js";
import {
  createCapturedWorkspace,
  openCapturedWorkspace,
  captureApplicationRows,
} from "../../test-utils/captured-workspace.js";
import { type DB as SourceDB, type Tx as SourceTx } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";

let parent: string, root: string, db: Awaited<ReturnType<typeof createTestDB>>;
const filename = "00000000-0000-4000-8000-000000000001.svg";
const name = `.kozane/assets/images/${filename}`,
  bytes = "<svg/>";
const effectId = "repair-effect";
const manifest = {
  version: 1 as const,
  entries: [
    { name, byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") },
  ],
};
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", webcrypto);
  parent = await fs.mkdtemp(join(tmpdir(), "kozane-captured-repair-"));
  root = join(parent, "workspace");
  await fs.mkdir(join(root, ".kozane/assets/images"), { recursive: true });
  await fs.writeFile(join(root, name), bytes);
  db = await createTestDB(join(parent, "db.sqlite"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(parent, { recursive: true, force: true });
});

async function localState(except?: string, stableOnly = false) {
  const rows: Record<string, unknown[]> = {};
  for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
    if (
      stableOnly &&
      ["action_workspace_selection", "action_workspace_run_context"].includes(table)
    )
      continue;
    const columns = (await db.values(sql.raw(`PRAGMA main.table_info("${table}")`))).map((row) =>
      String(row[1]),
    );
    const where =
      table === "local_asset_manifest" && except
        ? sql`WHERE NOT (owner_kind='effect-set' AND owner_id=${except})`
        : sql``;
    rows[table] = (
      await db.values(
        sql`SELECT ${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(table)} ${where}`,
      )
    )
      .map((row) => row[0])
      .sort();
  }
  return rows;
}

async function fixture() {
  await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1)`);
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('l','n','Base',0,1)`,
  );
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('i','n','Box')`);
  for (const [id, content, slot] of [
    ["a", "word ".repeat(40), 0],
    ["b", "kozane-image:/api/images/" + filename, 6],
  ] as const)
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,created_at,updated_at) VALUES(${id},'p','l',${content},'i',${slot},1600000000,1600000001)`,
    );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9007199254740993)`,
  );
  await reserveAssetManifest(db, { kind: "recovery", id: "other" }, { version: 1, entries: [] });
  await db.run(
    sql`UPDATE local_asset_manifest SET created_at=9007199254740993 WHERE owner_id='other'`,
  );
  const source = db as unknown as SourceDB;
  const history = await createCapturedWorkspace(
    source,
    manifest,
    async (tx, publication) => {
      const owner = { kind: "baseline" as const, id: "repair-baseline" };
      await reserveAssetManifestInTx(tx as unknown as Tx, owner, publication.manifest);
      await retainImageManifestInTx(tx as unknown as Tx, root, owner);
    },
    { readAsset: (name) => fs.readFile(join(root, name)) },
  );
  const now = vi.fn(() => {
    throw Error("Repair must not allocate clocks");
  });
  const allocateId = vi.fn(() => {
    throw Error("Repair must not allocate IDs");
  });
  const bindings = () => createActionBindings({ mode: "record", now, allocateId });
  const recover = vi.fn(async () => {
    throw Error("Unexpected file recovery");
  });
  const recoveryHandlers = {
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  };
  let published: ActionImagePublisher, transaction: Tx;
  const captureFor =
    (id = effectId): ActionCaptureFactory =>
    async (publish) => {
      published = publish;
      const opened = await openCapturedWorkspace(source, manifest, async (tx, publication) => {
        if (publication.kind !== "effect-set") throw Error("Unexpected baseline publication");
        transaction = tx as unknown as Tx;
        await publish(transaction, publication);
      });
      const hooks = opened.hooks(id);
      const persistence: Required<CompositionPersistence> = {
        enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
        leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
        complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
      };
      return persistence;
    };
  const run = (
    overrides: Partial<{
      db: typeof db;
      id: string;
      effectSetId: string;
      schemaVersion: number;
      bindings: ReturnType<typeof bindings>;
      capture: ActionCaptureFactory;
    }> = {},
  ) => {
    const options = {
      id: "repair-request",
      effectSetId: effectId,
      schemaVersion: migrations.at(-1)!.idx,
      bindings: bindings(),
      capture: captureFor(),
      ...overrides,
    };
    return recordImageActionFixture({
      db: overrides.db ?? db,
      root,
      effectSetId: options.effectSetId,
      capture: options.capture,
      action: {
        registry: createServiceActionRegistry(recoveryHandlers),
        schemaVersion: options.schemaVersion,
        bindings: options.bindings,
        invocation: {
          id: options.id,
          kind: "system.repair",
          contractVersion: 1,
          input: { args: {}, body: { target: "inventories" } },
        },
        createContext: (actions, db) => ({ actions, db, value: createServiceContext() }),
      },
    });
  };
  const state = async () => ({
    rows: await captureApplicationRows(source),
    local: await localState(),
    runs: await history.runs(),
    selection: await history.selection(),
    marker: await history.marker(),
  });
  return {
    history,
    state,
    run,
    captureFor,
    now,
    allocateId,
    recover,
    bindings,
    publish: () => published,
    transaction: () => transaction,
  };
}

it("records requested repair with retained images and preserves local authorities and card timestamps", async () => {
  const f = await fixture(),
    local = await localState(undefined, true);
  const group = await f.run();
  expect(group.invocation).toMatchObject({
    id: "repair-request",
    kind: "system.repair",
    contractVersion: 1,
    input: { args: {}, body: { target: "inventories" } },
  });
  expect(group.executions).toHaveLength(1);
  expect(group.generated).toEqual({});
  expect(group.result).toMatchObject({
    moved: [expect.objectContaining({ cardId: "b", inventoryId: "i" })],
  });
  expect(
    (await db.values(sql`SELECT inventory_slot FROM card WHERE id='b'`))[0][0],
  ).toBeGreaterThan(6);
  expect(
    (await db.values(sql`SELECT created_at,updated_at FROM card ORDER BY id`)).map((row) => [
      row[0],
      row[1],
    ]),
  ).toEqual([
    [1600000000, 1600000001],
    [1600000000, 1600000001],
  ]);
  expect(await localState(effectId, true)).toEqual(local);
  expect((await inspectAssetManifest(db, { kind: "effect-set", id: effectId })).manifest).toEqual(
    manifest,
  );
  expect((await inspectAssetManifest(db, { kind: "effect-set", id: effectId })).record.state).toBe(
    "retained",
  );
  expect(f.now).not.toHaveBeenCalled();
  expect(f.allocateId).not.toHaveBeenCalled();
  expect(f.recover).not.toHaveBeenCalled();
  await f.history.verify();
  const before = await f.state();
  await expect(
    f.publish()(f.transaction(), { kind: "effect-set", id: effectId, manifest }),
  ).rejects.toThrow("owning completion transaction");
  expect(await f.state()).toEqual(before);
});

it("captures a no-op repair with an empty manifest and no allocations", async () => {
  const f = await fixture();
  await f.run();
  const before = await captureApplicationRows(db as unknown as SourceDB),
    local = await localState(undefined, true);
  const group = await f.run({
    id: "noop-request",
    effectSetId: "noop-effect",
    capture: f.captureFor("noop-effect"),
  });
  expect(group.result).toEqual({ moved: [], cleared: [], unglued: [] });
  expect(group.generated).toEqual({});
  expect(await captureApplicationRows(db as unknown as SourceDB)).toEqual(before);
  expect(await localState("noop-effect", true)).toEqual(local);
  expect(
    (await inspectAssetManifest(db, { kind: "effect-set", id: "noop-effect" })).manifest.entries,
  ).toEqual([]);
  expect(await f.history.runs()).toHaveLength(2);
  expect(f.now).not.toHaveBeenCalled();
  expect(f.allocateId).not.toHaveBeenCalled();
  await f.history.verify();
});

it("rolls back repair and history after missing image bytes and permits a fresh retry", async () => {
  const f = await fixture(),
    before = await f.state();
  await fs.unlink(join(root, name));
  await expect(f.run()).rejects.toThrow("Required image");
  expect(await f.state()).toEqual(before);
  await fs.writeFile(join(root, name), bytes);
  await f.run();
  await f.history.verify();
});

it.each([
  "missing",
  "duplicate",
  "wrong transaction",
  "wrong ID",
  "later failure",
  "commit",
  "repair SQL",
] as const)(
  "rolls back rows, history and image ownership after %s and retries with a fresh provider",
  async (failure) => {
    const f = await fixture();
    const before = await f.state();
    const capture: ActionCaptureFactory = async (publish) => {
      const hooks = await f.captureFor()(async (tx, publication) => {
        if (failure === "missing") return;
        if (failure === "wrong transaction") {
          await publish(new Proxy(tx, {}), publication).catch(() => {});
          return;
        }
        if (failure === "wrong ID") {
          await publish(tx, { ...publication, id: "other" }).catch(() => {});
          return;
        }
        await publish(tx, publication);
        if (failure === "duplicate") await publish(tx, publication).catch(() => {});
        if (failure === "later failure") throw Error("Capture refused after publication");
      });
      return {
        ...hooks,
        enter: async (tx, entry) => {
          await hooks.enter!(tx, entry);
          if (failure === "repair SQL" && entry.kind === "system.repair")
            await tx.run(
              sql`CREATE TRIGGER fail_repair_sql BEFORE UPDATE OF inventory_slot ON card BEGIN SELECT RAISE(ABORT,'Repair refused'); END`,
            );
        },
      };
    };
    const operation = f.run({
      capture,
      ...(failure === "commit"
        ? { db: failedCommit(db as unknown as SourceDB) as unknown as typeof db }
        : {}),
    });
    if (failure === "repair SQL")
      await expect(operation).rejects.toHaveProperty(
        "cause.message",
        expect.stringContaining("Repair refused"),
      );
    else
      await expect(operation).rejects.toThrow(failure === "commit" ? "Commit refused" : undefined);
    expect(await f.state()).toEqual(before);
    await f.run();
    expect(await f.history.runs()).toHaveLength(1);
    await f.history.verify();
  },
);

it.each(["schema", "id", "effect ID", "replay", "missing hook", "early publication"] as const)(
  "refuses invalid %s before repair or allocation",
  async (failure) => {
    const f = await fixture(),
      before = await f.state();
    type Options = NonNullable<Parameters<typeof f.run>[0]>;
    const overrides: { -readonly [K in keyof Options]?: Options[K] } = {};
    if (failure === "schema") overrides.schemaVersion = 18;
    if (failure === "id") overrides.id = "\0";
    if (failure === "effect ID") overrides.effectSetId = "";
    if (failure === "replay")
      overrides.bindings = createActionBindings({ mode: "replay", bindings: {} });
    if (failure === "missing hook")
      overrides.capture = async (publish) => {
        const hooks = await f.captureFor()(publish);
        Reflect.deleteProperty(hooks, "complete");
        return hooks;
      };
    if (failure === "early publication")
      overrides.capture = async (publish) => {
        await publish(db as unknown as Tx, { kind: "effect-set", id: effectId, manifest }).catch(
          () => {},
        );
        return f.captureFor()(publish);
      };
    await expect(f.run(overrides)).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    expect(f.now).not.toHaveBeenCalled();
    expect(f.allocateId).not.toHaveBeenCalled();
  },
);

it("preserves other owners' exact protection when capture changes metadata after publication", async () => {
  const f = await fixture(),
    before = await f.state();
  const capture: ActionCaptureFactory = (publish) =>
    f.captureFor()(async (tx, publication) => {
      await publish(tx, publication);
      await tx.run(
        sql`UPDATE local_asset_manifest SET created_at=9007199254740994 WHERE owner_id='other'`,
      );
    });
  await expect(f.run({ capture })).rejects.toThrow("Image protection changed");
  expect(await f.state()).toEqual(before);
  await f.run();
});
