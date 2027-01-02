import { missingAssetEntry } from "@kozane/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash, webcrypto } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { brandDb } from "../../db/tx.js";
import * as schema from "../../db/schema.js";
import { classifyLibsqlFailure } from "../../db/internal/classify-failure.js";
import {
  composeActions,
  createActionBindings,
  createServiceActionRegistry,
  runActionGroup,
  type ActionHistoryCaptureOptions,
  withActionRecordingTransaction,
  inspectActionHistoryOrigin,
  readActionHistoryRoot,
  type ActionRecordingSession,
  type ActionBindings,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import {
  createDatabaseAdapter,
  createServiceContext,
  withTx,
  withReadTx,
  type DatabaseHandle,
  type DB,
} from "@kozane/core/database";
import { createTestDB } from "../../test-utils/db.js";
import { recordImageActionFixture } from "../../test-utils/record-image-action.js";
import {
  inspectAssetManifest,
  reserveAssetManifest,
  reserveAssetManifestInTx,
  releaseAssetManifest,
} from "../../db/api/asset-manifest.js";
import { createActionHistoryImageCapture } from "../../lib/server/action-history-image-capture.js";
import { createDiscoveredActionHistoryImageCapture } from "../../lib/server/discovered-action-history-image-capture.js";
import * as discovery from "../../lib/server/image-manifest-discovery.js";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import {
  runWithCapturedActionImages,
  type ActionCaptureFactory,
} from "../../lib/server/captured-action-images.js";
import { retainImageManifestInTx } from "../../lib/server/image-manifest-retention.js";
import { collectUnusedImages } from "../../lib/server/image-assets.js";
import { captureHistoryWriterState as state } from "../../test-utils/action-history-writer.js";
import { type DB as SourceDB } from "../../../../core/src/database.js";

let parent: string, root: string, db: Awaited<ReturnType<typeof createTestDB>>;
const filenames = [
  "00000000-0000-4000-8000-000000000001.svg",
  "00000000-0000-4000-8000-000000000002.svg",
  "00000000-0000-4000-8000-000000000003.svg",
];
const images = filenames.map((name) => `kozane-image:/api/images/${name}`);
const contents = ["<svg>A</svg>", "<svg>B</svg>", "<svg>C</svg>"];
const catalog = {
  version: 1 as const,
  entries: filenames.map((filename, n) => ({
    name: `.kozane/assets/images/${filename}`,
    byteLength: Buffer.byteLength(contents[n]),
    sha256: createHash("sha256").update(contents[n]).digest("hex"),
  })),
};
const metadata = {
  source: "origin" as const,
  deviceId: "device",
  epochId: "epoch",
  hlc: "1:0",
  schemaVersion: migrations.at(-1)!.idx,
};
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", webcrypto);
  parent = await fs.mkdtemp(join(tmpdir(), "kozane-history-images-"));
  root = join(parent, "workspace");
  await fs.mkdir(join(root, ".kozane/assets/images"), { recursive: true });
  for (const [n, entry] of catalog.entries.entries())
    await fs.writeFile(join(root, entry.name), contents[n]);
  db = await createTestDB(join(parent, "data.sqlite"));
  await db.run(sql`INSERT INTO namespace VALUES('n','Main',1)`);
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)`,
  );
  await db.run(sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)`);
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('i','n','Box')`);
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,created_at,updated_at) VALUES('a','p','l',${"word ".repeat(40)},'i',0,1600000000,1600000001),('b','p','l',${images[1]},'i',6,1600000000,1600000001)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('outside','p','l',${images[0]},1600000000,1600000001)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','Opaque'||char(0)||'path','workspace_relative',9007199254740993)`,
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(parent, { recursive: true, force: true });
});
describe.each(["supplied", "discovered"] as const)("%s image catalog", (mode) => {
  function capture(options: ActionHistoryCaptureOptions) {
    return mode === "supplied"
      ? createActionHistoryImageCapture(options, catalog)
      : createDiscoveredActionHistoryImageCapture(options, root);
  }
  const commitImages: Parameters<typeof runWithCapturedActionImages>[0]["commitImages"] = async (
    tx,
    publication,
  ) => {
    const owner = { kind: "effect-set" as const, id: publication.id };
    await reserveAssetManifestInTx(tx, owner, publication.manifest);
    return [(await retainImageManifestInTx(tx, root, owner)).record];
  };
  function setup() {
    const now = vi.fn(() => 1700000000),
      allocate = vi.fn(() => {
        throw Error("Repair must not allocate identities");
      }),
      recover = vi.fn(async () => {
        throw Error("Unexpected file recovery");
      });
    const recoveryHandlers = {
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    };
    const options = () => ({
      id: "repair-root",
      schemaVersion: metadata.schemaVersion,
      effectSetId: "repair-set",
      bindings: createActionBindings({ mode: "record", now, allocateId: allocate }),
      capture: capture({ ...metadata, id: "repair-set" }),
    });
    type Overrides = Partial<{
      id: string;
      effectSetId: string;
      schemaVersion: number;
      bindings: ActionBindings;
      capture: ActionCaptureFactory;
    }>;
    const record = (
      owner: { db: DB } | { session: ActionRecordingSession },
      overrides: Overrides,
    ) => {
      const value = { ...options(), ...overrides };
      return recordImageActionFixture({
        ...owner,
        root,
        effectSetId: value.effectSetId,
        capture: value.capture,
        action: {
          registry: createServiceActionRegistry(recoveryHandlers),
          schemaVersion: value.schemaVersion,
          bindings: value.bindings,
          invocation: {
            id: value.id,
            kind: "system.repair",
            contractVersion: 1,
            input: { args: {}, body: { target: "inventories" } },
          },
          createContext: (actions, db) => ({ actions, db, value: createServiceContext() }),
        },
      });
    };
    const repair = ({ db: owner = db, ...overrides }: Overrides & { db?: DB } = {}) =>
      record({ db: owner }, overrides);
    const repairInSession = (session: ActionRecordingSession, overrides: Overrides = {}) =>
      record({ session }, overrides);
    return { now, allocate, recover, recoveryHandlers, repair, repairInSession };
  }
  const snapshot = () => state(db as unknown as SourceDB);

  it("shares origin preflight, canonical repair and image ownership in one recording transaction", async () => {
    const f = setup();
    let writers = 0;
    const owning = createDatabaseAdapter(new Proxy(db, {}), {
      write: (work) => {
        writers++;
        return withTx(db, work);
      },
      read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
    });
    const expected = {
      capture: { ...metadata, id: "repair-set" },
      invocation: {
        id: "repair-root",
        kind: "system.repair",
        contractVersion: 1,
        input: { args: {}, body: { target: "inventories" } },
      },
      generated: {},
    };
    await withActionRecordingTransaction(owning, async (session) => {
      expect((await inspectActionHistoryOrigin(session.db, expected)).status).toBe("absent");
      await f.repairInSession(session);
      expect((await inspectActionHistoryOrigin(session.db, expected)).status).toBe("recorded");
      const fail = Error("Refuse completed repair publication");
      const factory = capture({ ...metadata, id: "failed-set" });
      await expect(
        f.repairInSession(session, {
          id: "failed-root",
          effectSetId: "failed-set",
          capture: async (publish) => {
            const hooks = await factory(publish);
            return {
              ...hooks,
              complete: async (tx, group) => {
                await hooks.complete(tx, group);
                throw fail;
              },
            };
          },
        }),
      ).rejects.toBe(fail);
      expect(await readActionHistoryRoot(session.db, "failed-root")).toBeNull();
      expect(
        (
          await session.db.values(
            sql`SELECT 1 FROM local_asset_manifest WHERE owner_id='failed-set'`,
          )
        ).length,
      ).toBe(0);
      await f.repairInSession(session, {
        id: "last-root",
        effectSetId: "last-set",
        capture: capture({ ...metadata, id: "last-set" }),
      });
      await session.db.run(
        sql`INSERT INTO taskspace_local VALUES('session-local','Retained','workspace_relative',9007199254740993)`,
      );
    });
    expect(writers).toBe(1);
    expect(
      (await db.values(sql`SELECT root_id FROM action_effect_set ORDER BY root_id`)).map(
        (row) => row[0],
      ),
    ).toEqual(["last-root", "repair-root"]);
    expect(
      (await inspectAssetManifest(db, { kind: "effect-set", id: "repair-set" })).manifest.entries,
    ).toEqual([catalog.entries[1]]);
    expect(
      (await inspectAssetManifest(db, { kind: "effect-set", id: "last-set" })).manifest.entries,
    ).toEqual([]);
    expect((await db.values(sql`SELECT count(*) FROM action_capture_scope`))[0][0]).toBe(0);
    expect((await db.values(sql`SELECT count(*) FROM sqlite_temp_schema`))[0][0]).toBe(0);
    expect(f.now).not.toHaveBeenCalled();
    expect(f.allocate).not.toHaveBeenCalled();
  });

  it.each(["callback", "commit"])(
    "rolls session repair, history and image ownership back after outer %s failure",
    async (phase) => {
      const f = setup();
      const before = await snapshot();
      await expect(
        withActionRecordingTransaction(db, async (session) => {
          await f.repairInSession(session);
          if (phase === "callback") throw Error("Outer orchestration refused");
          await session.db.run(sql`CREATE TABLE session_parent(id TEXT PRIMARY KEY)`);
          await session.db.run(
            sql`CREATE TABLE session_deferred(id TEXT REFERENCES session_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await session.db.run(sql`INSERT INTO session_deferred VALUES('missing')`);
        }),
      ).rejects.toThrow();
      expect(await snapshot()).toEqual(before);
      expect(
        (await db.values(sql`SELECT 1 FROM sqlite_schema WHERE name='session_deferred'`)).length,
      ).toBe(0);
      expect(await fs.readFile(join(root, catalog.entries[1].name), "utf8")).toBe(contents[1]);
      await withActionRecordingTransaction(db, (session) => f.repairInSession(session));
      expect(
        (await inspectAssetManifest(db, { kind: "effect-set", id: "repair-set" })).record.state,
      ).toBe("retained");
    },
  );

  it("retains required image bytes with a real canonical captured repair and no prototype tables", async () => {
    const f = setup(),
      before = await snapshot(),
      result = await f.repair();
    expect(result.result).toMatchObject({
      moved: [expect.objectContaining({ cardId: "b", inventoryId: "i" })],
    });
    const owner = await inspectAssetManifest(db, { kind: "effect-set", id: "repair-set" });
    expect(owner.record.state).toBe("retained");
    expect(owner.manifest).toEqual({ version: 1, entries: [catalog.entries[1]] });
    expect((await db.values(sql`SELECT source,complete FROM action_effect_set`))[0]).toMatchObject({
      0: "origin",
      1: 1,
    });
    expect((await db.values(sql`SELECT kind,contract_ver FROM action`))[0]).toMatchObject({
      0: "system.repair",
      1: 1,
    });
    expect(
      (await db.values(sql`SELECT count(*) FROM sqlite_schema WHERE name GLOB 'capture_*'`))[0][0],
    ).toBe(0);
    expect((await snapshot()).schema).toEqual(before.schema);
    expect((await snapshot()).taskspace_local).toEqual(before.taskspace_local);
    expect(
      (
        await db.values(sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`)
      ).map((row) => [row[0], row[1]]),
    ).toEqual([
      ["1600000000", "1600000001"],
      ["1600000000", "1600000001"],
      ["1600000000", "1600000001"],
    ]);
    expect(f.now).not.toHaveBeenCalled();
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.recover).not.toHaveBeenCalled();
  });

  it("commits no-op repair history with a retained empty image owner", async () => {
    const f = setup();
    await db.run(sql`UPDATE card SET inventory_slot=99 WHERE id='b'`);
    await fs.rm(join(root, ".kozane/assets/images"), { recursive: true });
    const result = await f.repair();
    expect(result.result).toMatchObject({ moved: [] });
    expect((await db.values(sql`SELECT count(*) FROM action_effect`))[0][0]).toBe(0);
    const owner = await inspectAssetManifest(db, { kind: "effect-set", id: "repair-set" });
    expect(owner.record.state).toBe("retained");
    expect(owner.manifest.entries).toEqual([]);
  });

  it("protects an image that existed only between two real composition updates", async () => {
    const f = setup(),
      registry = createServiceActionRegistry(f.recoveryHandlers);
    let allocated = 0;
    await runWithCapturedActionImages({
      root,
      effectSetId: "edit-set",
      capture: capture({ ...metadata, id: "edit-set" }),
      commitImages,
      execute: (persistence) =>
        composeActions({
          db,
          id: "edit-root",
          schemaVersion: metadata.schemaVersion,
          registry,
          bindings: createActionBindings({
            mode: "record",
            allocateId: () => `child-${++allocated}`,
            now: () => 1700000000,
          }),
          value: createServiceContext(),
          readers: {},
          operation: async (actions) => {
            await actions.dispatch(["transient"], "cards.update", {
              args: { namespaceId: "n", cardId: "b" },
              body: { content: images[2] },
            });
            await actions.dispatch(["final"], "cards.update", {
              args: { namespaceId: "n", cardId: "b" },
              body: { content: "Plain" },
            });
          },
          ...persistence,
        }),
    });
    const owner = await inspectAssetManifest(db, { kind: "effect-set", id: "edit-set" });
    expect(owner.record.state).toBe("retained");
    expect(owner.manifest.entries).toEqual(catalog.entries.slice(1));
    await collectUnusedImages(root, db, Date.now() + 1000 * 60 * 60 * 24 * 100);
    for (const n of [1, 2])
      expect(await fs.readFile(join(root, catalog.entries[n].name), "utf8")).toBe(contents[n]);
    expect((await db.values(sql`SELECT content FROM card WHERE id='b'`))[0][0]).toBe("Plain");
  });

  // Discovery records a missing file instead, as the next test shows.
  it.each(mode === "supplied" ? ["missing", "changed", "symlink"] : ["changed", "symlink"])(
    "rolls back repair and canonical history when a required image is %s",
    async (fault) => {
      const f = setup(),
        path = join(root, catalog.entries[1].name);
      if (fault === "changed" && mode === "discovered") {
        const owner = { kind: "recovery" as const, id: "known-identity" };
        await reserveAssetManifest(db, owner, catalog);
        await releaseAssetManifest(db, owner, "Previously reviewed identity");
      }
      if (fault === "missing") await fs.rm(path);
      if (fault === "changed") await fs.writeFile(path, "Wrong bytes");
      if (fault === "symlink") {
        await fs.rm(path);
        await fs.symlink(join(root, catalog.entries[0].name), path);
      }
      const before = await snapshot();
      await expect(f.repair()).rejects.toThrow();
      expect(await snapshot()).toEqual(before);
      expect((await db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(0);
      expect(
        (
          await db.values(
            sql`SELECT count(*) FROM local_asset_manifest WHERE owner_kind='effect-set'`,
          )
        )[0][0],
      ).toBe(0);
    },
  );

  if (mode === "discovered")
    it("records a card change whose image file is gone", async () => {
      const f = setup();
      await fs.rm(join(root, catalog.entries[1].name));
      await f.repair();
      const owner = await inspectAssetManifest(db, { kind: "effect-set", id: "repair-set" });
      expect(owner.record.state).toBe("retained");
      expect(owner.manifest.entries).toContainEqual(missingAssetEntry(catalog.entries[1].name));
      expect((await db.values(sql`SELECT count(*) FROM action`))[0][0]).not.toBe(0);
    });

  it("rolls back retained image ownership, application rows and history after a failed outer commit", async () => {
    const f = setup(),
      before = await snapshot();
    const wrapped = createDatabaseAdapter(new Proxy(db, {}), {
      read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(db, async (tx) => {
          const result = await work(tx);
          await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO deferred_child VALUES('missing')`);
          return result;
        }),
    });
    await expect(f.repair({ db: wrapped })).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
    expect(await fs.readFile(join(root, catalog.entries[1].name), "utf8")).toBe(contents[1]);
    await f.repair();
    expect(
      (await inspectAssetManifest(db, { kind: "effect-set", id: "repair-set" })).record.state,
    ).toBe("retained");
  });

  it("retains invocation-only image requirements with no SQL effects", async () => {
    const f = setup();
    const registry = defineActionRegistry<{ noop: unknown }, {}>({
      contractVersion: 1,
      schemaVersions: [metadata.schemaVersion],
      definitions: {
        noop: { eligibility: "syncable", prepare: (input) => input, replay: async () => null },
      },
    });
    await runWithCapturedActionImages({
      root,
      effectSetId: "input-set",
      capture: capture({ ...metadata, id: "input-set" }),
      commitImages,
      execute: (persistence) =>
        runActionGroup({
          db,
          registry,
          schemaVersion: metadata.schemaVersion,
          invocation: {
            id: "input-root",
            kind: "noop",
            contractVersion: 1,
            input: { reference: images[2] },
          },
          bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
          createContext: () => ({}),
          ...persistence,
        }),
    });
    expect((await db.values(sql`SELECT count(*) FROM action_effect`))[0][0]).toBe(0);
    expect(
      (await inspectAssetManifest(db, { kind: "effect-set", id: "input-set" })).manifest.entries,
    ).toEqual([catalog.entries[2]]);
    await collectUnusedImages(root, db, Date.now() + 100 * 86400000);
    expect(await fs.readFile(join(root, catalog.entries[2].name), "utf8")).toBe(contents[2]);
  });

  it("accepts verified archives without creating replacement live files", async () => {
    const archive = join(root, ".kozane/assets/images/.retained");
    await fs.mkdir(archive);
    await fs.rename(join(root, catalog.entries[1].name), join(archive, filenames[1]));
    await setup().repair();
    expect(
      (await inspectAssetManifest(db, { kind: "effect-set", id: "repair-set" })).manifest.entries,
    ).toEqual([catalog.entries[1]]);
    await expect(fs.lstat(join(root, catalog.entries[1].name))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await fs.readFile(join(archive, filenames[1]), "utf8")).toBe(contents[1]);
  });

  if (mode === "discovered") {
    it("excludes competing cleanup while discovering bytes before owner publication", async () => {
      const original = discovery.describeRetainedImage;
      let refused = false;
      vi.spyOn(discovery, "describeRetainedImage").mockImplementationOnce(async (...args) => {
        const entry = await original(...args);
        const client = createClient({ url: `file:${join(parent, "data.sqlite")}` });
        try {
          await client.execute("PRAGMA busy_timeout=1");
          const other = brandDb(drizzle(client, { schema }));
          try {
            await collectUnusedImages(root, other, Date.now() + 100 * 86400000);
          } catch (error) {
            expect(classifyLibsqlFailure(error).kind).toBe("transient");
            refused = true;
          }
        } finally {
          client.close();
        }
        return entry;
      });
      await setup().repair();
      expect(refused).toBe(true);
      expect(
        (await inspectAssetManifest(db, { kind: "effect-set", id: "repair-set" })).record.state,
      ).toBe("retained");
      expect(await fs.readFile(join(root, catalog.entries[1].name), "utf8")).toBe(contents[1]);
    });
    it("owns metadata eagerly and discovers only the completed group's required images", async () => {
      const options = { ...metadata, id: "repair-set" };
      const factory = createDiscoveredActionHistoryImageCapture(options, root);
      options.id = "changed";
      options.deviceId = "changed";
      const describe = vi.spyOn(discovery, "describeRetainedImage");
      await setup().repair({ capture: factory });
      expect(describe.mock.calls.map(([, name]) => name)).toEqual([catalog.entries[1].name]);
      expect(
        (
          await db.values(
            sql`SELECT action_effect_set.id,action.device_id FROM action_effect_set JOIN action ON action.id=action_effect_set.root_id`,
          )
        )[0],
      ).toMatchObject({ 0: "repair-set", 1: metadata.deviceId });
    });
    it("rolls discovery and history back if bytes change before retained publication", async () => {
      const original = discovery.describeRetainedImage;
      vi.spyOn(discovery, "describeRetainedImage").mockImplementationOnce(async (...args) => {
        const entry = await original(...args);
        await fs.writeFile(join(root, entry.name), "Changed bytes");
        return entry;
      });
      const before = await snapshot();
      await expect(setup().repair()).rejects.toThrow();
      expect(await snapshot()).toEqual(before);
      expect(await fs.readFile(join(root, catalog.entries[1].name), "utf8")).toBe("Changed bytes");
      await fs.writeFile(join(root, catalog.entries[1].name), contents[1]);
      await setup().repair();
    });
  }
});
