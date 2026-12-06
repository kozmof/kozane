import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash, webcrypto } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  composeActionsV3,
  createActionBindings,
  createServiceActionRegistryV3,
} from "@kozane/core/actions";
import {
  createDatabaseAdapter,
  createServiceContext,
  withTx,
  withReadTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { createTestDB } from "../../test-utils/db.js";
import { runCapturedInventoryRepair } from "./action-repair.js";
import { inspectAssetManifest, reserveAssetManifestInTx } from "../../db/api/asset-manifest.js";
import { createActionHistoryImageCapture } from "../../lib/server/action-history-image-capture.js";
import { runWithCapturedActionImages } from "../../lib/server/captured-action-images.js";
import { retainImageManifestInTx } from "../../lib/server/image-manifest-retention.js";
import { collectUnusedImages } from "../../lib/server/image-assets.js";
import { captureHistoryWriterState as state } from "../../test-utils/action-history-writer.js";
import type { DB as SourceDB } from "../../../../core/src/database.js";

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
  schemaVersion: 40,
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
  const repair = (overrides: Partial<Parameters<typeof runCapturedInventoryRepair>[0]> = {}) =>
    runCapturedInventoryRepair({
      db,
      root,
      id: "repair-root",
      schemaVersion: 40,
      effectSetId: "repair-set",
      bindings: createActionBindings({ mode: "record", now, allocateId: allocate }),
      recoveryHandlers,
      capture: createActionHistoryImageCapture({ ...metadata, id: "repair-set" }, catalog),
      ...overrides,
    });
  return { now, allocate, recover, recoveryHandlers, repair };
}
const snapshot = () => state(db as unknown as SourceDB);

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
    1: 3,
  });
  expect(
    (await db.values(sql`SELECT count(*) FROM sqlite_schema WHERE name GLOB 'capture_*'`))[0][0],
  ).toBe(0);
  expect((await snapshot()).schema).toEqual(before.schema);
  expect((await snapshot()).taskspace_local).toEqual(before.taskspace_local);
  expect(
    (await db.values(sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`)).map(
      (row) => [row[0], row[1]],
    ),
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
  const result = await f.repair();
  expect(result.result).toMatchObject({ moved: [] });
  expect((await db.values(sql`SELECT count(*) FROM action_effect`))[0][0]).toBe(0);
  const owner = await inspectAssetManifest(db, { kind: "effect-set", id: "repair-set" });
  expect(owner.record.state).toBe("retained");
  expect(owner.manifest.entries).toEqual([]);
});

it("protects an image that existed only between two real composition updates", async () => {
  const f = setup(),
    registry = createServiceActionRegistryV3(f.recoveryHandlers);
  let allocated = 0;
  await runWithCapturedActionImages({
    root,
    effectSetId: "edit-set",
    capture: createActionHistoryImageCapture({ ...metadata, id: "edit-set" }, catalog),
    commitImages: async (tx, publication) => {
      const owner = { kind: "effect-set" as const, id: publication.id };
      await reserveAssetManifestInTx(tx, owner, publication.manifest);
      return [(await retainImageManifestInTx(tx, root, owner)).record];
    },
    execute: (persistence) =>
      composeActionsV3({
        db,
        id: "edit-root",
        schemaVersion: 40,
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

it.each(["missing", "changed", "symlink"])(
  "rolls back repair and canonical history when a required image is %s",
  async (fault) => {
    const f = setup(),
      path = join(root, catalog.entries[1].name);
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
