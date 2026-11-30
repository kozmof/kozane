import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash, webcrypto } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import { withTx, type Tx } from "../../db/database.js";
import { openDb } from "../../db/client.js";
import { namespaceTable, taskspaceLocalTable, localAssetManifestTable } from "../../db/schema.js";
import * as manifests from "../../db/api/asset-manifest.js";
import * as evidence from "./image-upload-evidence.js";
import { retainImageManifestInTx } from "./image-manifest-retention.js";
import { stageSharedImportImages, publishSharedImportImagesInTx } from "./shared-import-images.js";
import { collectUnusedImages, retryImageDeletions } from "./image-assets.js";
import {
  captureApplicationRows,
  installCapturePrototype,
  openCapturePrototype,
  type CaptureAssetPublisher,
} from "../../test-utils/action-capture.js";
import type { DB as CoreDB, Tx as CoreTx } from "../../../../core/src/database.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import { createServiceActionRegistryV3 } from "../../../../core/src/actions/service-registry.js";
import { runActionGroup } from "../../../../core/src/actions/execution.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import { createServiceContext } from "../../services/context.js";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
}));

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
const local = (tx: CoreTx) => tx as unknown as Tx;
const baseline = { kind: "baseline" as const, id: "import-baseline" };
const effect = { kind: "effect-set" as const, id: "import-effect" };

async function fixture(emptyImport = false) {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", webcrypto);
  const parent = await fs.mkdtemp(join(tmpdir(), "kozane-import-publication-"));
  roots.push(parent);
  const root = join(parent, "workspace");
  const dbPath = join(parent, "db.sqlite");
  const db = await createTestDB(dbPath);
  const core = db as unknown as CoreDB;
  const names = [1, 2].map(
    (n) => `.kozane/assets/images/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.svg`,
  );
  const bytes = names.map((_, n) => `<svg><text>${n}</text></svg>`);
  const catalog = {
    version: 1 as const,
    entries: names.map((name, n) => ({
      name,
      byteLength: Buffer.byteLength(bytes[n]),
      sha256: createHash("sha256").update(bytes[n]).digest("hex"),
    })),
  };
  await fs.mkdir(join(root, ".kozane/assets/images"), { recursive: true });
  for (const [n, name] of names.entries()) await fs.writeFile(join(root, name), bytes[n]);
  const ref = (n: number) => `kozane-image:/api/images/${names[n].split("/").pop()}`;
  await db.insert(namespaceTable).values({ id: "old", name: ref(0), isDefault: true });
  await db
    .insert(taskspaceLocalTable)
    .values({ taskspaceId: "orphan", path: "local/keep", lastSeenAt: new Date(123000) });
  const tables = Object.fromEntries(
    sharedRecoveryPlan.loadOrder.map(({ name }) => [name, [] as Record<string, unknown>[]]),
  );
  if (!emptyImport) tables.namespace.push({ id: "incoming", name: ref(1), is_default: 1 });
  const staged = await stageSharedImportImages({ db, root, id: "import-root", tables, catalog });
  let afterPublish = async () => {};
  const publish: CaptureAssetPublisher = async (tx, publication) => {
    if (publication.kind === "baseline") {
      await manifests.reserveAssetManifestInTx(local(tx), baseline, publication.manifest);
      await retainImageManifestInTx(local(tx), root, baseline);
    } else {
      await publishSharedImportImagesInTx(local(tx), staged, publication);
      await afterPublish();
    }
  };
  const capture = await installCapturePrototype(core, catalog, publish);
  const recover = async () => {};
  const registry = createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  const run = () =>
    runActionGroup({
      db: core,
      registry,
      schemaVersion: 39,
      invocation: {
        id: staged.id,
        kind: staged.kind,
        contractVersion: staged.contractVersion,
        input: staged.input,
      },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected ID allocation");
        },
        now: () => 123,
      }),
      createContext: (actions, db) => ({ db, actions, value: createServiceContext() }),
      ...capture.hooks(effect.id),
    });
  const state = async () => ({
    rows: await captureApplicationRows(core),
    local: await db.select().from(taskspaceLocalTable),
    owners: await db
      .select()
      .from(localAssetManifestTable)
      .orderBy(localAssetManifestTable.ownerKind, localAssetManifestTable.ownerId),
    runs: await capture.runs(),
    selection: await capture.selection(),
    marker: await capture.marker(),
  });
  return {
    parent,
    root,
    dbPath,
    db,
    core,
    names,
    bytes,
    catalog,
    staged,
    capture,
    run,
    state,
    failPublication: (callback: () => Promise<void>) => {
      afterPublish = callback;
    },
  };
}

function changeFinalRead(path: string, mutate: () => Promise<void>) {
  const open = fs.open;
  let reads = 0,
    changed = false;
  let observed: Awaited<ReturnType<typeof fs.open>> | undefined;
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]) !== path || ++reads !== 3) return handle;
    observed = handle;
    // The third read verifies retained bytes after staging release in the same transaction.
    return new Proxy(handle, {
      get(target, property) {
        if (property === "read")
          return async (...args: unknown[]) => {
            const result = await Reflect.apply(target.read, target, args);
            if (!result.bytesRead && !changed) {
              changed = true;
              await mutate();
            }
            return result;
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
  return { changed: () => changed, handle: () => observed! };
}

it.each(["edit", "growth", "truncation"] as const)(
  "rolls back import and image handoff when final verification observes %s after EOF",
  async (change) => {
    const f = await fixture();
    const path = join(f.root, f.names[1]);
    await fs.utimes(path, 0, 0);
    const before = await f.state();
    const read = changeFinalRead(path, async () => {
      if (change === "edit") {
        await fs.writeFile(path, f.bytes[1].replace("svg", "SVG"));
        await fs.utimes(path, 0, 0);
      }
      if (change === "growth") await fs.appendFile(path, "more");
      if (change === "truncation") await fs.truncate(path, 1);
    });
    await expect(f.run()).rejects.toThrow("Required image is different-content");
    expect(read.changed()).toBe(true);
    expect(read.handle().fd).toBe(-1);
    expect(await f.state()).toEqual(before);
    expect((await manifests.inspectAssetManifest(f.db, f.staged.owner)).record.state).toBe(
      "retained",
    );
    expect(await fs.readFile(path, "utf8")).toBe(
      change === "edit"
        ? f.bytes[1].replace("svg", "SVG")
        : change === "growth"
          ? f.bytes[1] + "more"
          : "<",
    );
    vi.restoreAllMocks();
    await fs.writeFile(path, f.bytes[1]);
    await f.run();
    expect((await manifests.inspectAssetManifest(f.db, f.staged.owner)).record.state).toBe(
      "released",
    );
    expect((await manifests.inspectAssetManifest(f.db, effect)).record.state).toBe("retained");
    await f.capture.verify();
  },
);

it.each(["symlink", "replacement"] as const)(
  "rolls back the final image handoff when a managed directory changes by %s",
  async (change) => {
    const f = await fixture();
    const path = join(f.root, ".kozane"),
      saved = join(f.parent, "saved-images");
    const before = await f.state();
    const read = changeFinalRead(join(f.root, f.names[1]), async () => {
      await fs.rename(path, saved);
      if (change === "symlink") await fs.symlink(saved, path);
      else {
        await fs.mkdir(path);
        await fs.rename(join(saved, "assets"), join(path, "assets"));
      }
    });
    await expect(f.run()).rejects.toThrow("Required image is unsafe-path");
    expect(read.changed()).toBe(true);
    expect(read.handle().fd).toBe(-1);
    expect(await f.state()).toEqual(before);
    expect(await fs.readFile(join(f.root, f.names[1]), "utf8")).toBe(f.bytes[1]);
    expect((await manifests.inspectAssetManifest(f.db, f.staged.owner)).record.state).toBe(
      "retained",
    );
    vi.restoreAllMocks();
    if (change === "symlink") await fs.unlink(path);
    else {
      await fs.rename(join(path, "assets"), join(saved, "assets"));
      await fs.rmdir(path);
    }
    await fs.rename(saved, path);
    await f.run();
    expect((await manifests.inspectAssetManifest(f.db, f.staged.owner)).record.state).toBe(
      "released",
    );
    await f.capture.verify();
  },
);

it("preserves staging and newer live bytes when they appear during the final archive read", async () => {
  const f = await fixture();
  const live = join(f.root, f.names[1]);
  const archive = join(f.root, ".kozane/assets/images/.retained");
  await fs.mkdir(archive);
  const archived = join(archive, f.names[1].split("/").pop()!);
  await fs.rename(live, archived);
  const before = await f.state();
  const read = changeFinalRead(archived, async () => {
    await fs.writeFile(live, "Newer live bytes");
  });
  await expect(f.run()).rejects.toThrow("Required image is different-content");
  expect(read.changed()).toBe(true);
  expect(read.handle().fd).toBe(-1);
  expect(await f.state()).toEqual(before);
  expect(await fs.readFile(live, "utf8")).toBe("Newer live bytes");
  expect(await fs.readFile(archived, "utf8")).toBe(f.bytes[1]);
  expect((await manifests.inspectAssetManifest(f.db, f.staged.owner)).record.state).toBe(
    "retained",
  );
  vi.restoreAllMocks();
  await fs.unlink(live);
  await f.run();
  expect((await manifests.inspectAssetManifest(f.db, effect)).record.state).toBe("retained");
  await f.capture.verify();
});

it("publishes full import history and hands off protection before cleanup or restoration", async () => {
  const f = await fixture();
  const previous = await f.state();
  await f.run();
  const retained = await manifests.inspectAssetManifest(f.db, effect);
  expect(retained.record.state).toBe("retained");
  expect(retained.manifest.entries.map(({ name }) => name)).toEqual(f.names);
  expect((await manifests.inspectAssetManifest(f.db, f.staged.owner)).record.state).toBe(
    "released",
  );
  expect((await f.state()).local).toEqual(previous.local);
  expect((await f.state()).owners.find(({ ownerKind }) => ownerKind === "baseline")).toEqual(
    previous.owners.find(({ ownerKind }) => ownerKind === "baseline"),
  );
  const reopened = await openDb(`file:${f.dbPath}`);
  try {
    const history = await openCapturePrototype(reopened.db as unknown as CoreDB);
    const read = async (name: string) => new Uint8Array(await fs.readFile(join(f.root, name)));
    await history.restore(async () => (await createTestDB()) as unknown as CoreDB, [], read);
    expect((await reopened.db.select().from(namespaceTable))[0].id).toBe("old");
    const directory = join(f.root, ".kozane/assets/images/.pending-delete");
    await fs.mkdir(directory);
    for (const name of f.names) {
      await fs.utimes(join(f.root, name), new Date(0), new Date(0));
      await fs.writeFile(join(directory, name.split("/").pop()!), "");
    }
    await collectUnusedImages(f.root, reopened.db);
    await retryImageDeletions(f.root, reopened.db);
    for (const [n, name] of f.names.entries())
      expect(await fs.readFile(join(f.root, name), "utf8")).toBe(f.bytes[n]);
    await history.restore(
      async () => (await createTestDB()) as unknown as CoreDB,
      [effect.id],
      read,
    );
    expect((await reopened.db.select().from(namespaceTable))[0].id).toBe("incoming");
    expect(await manifests.inspectAssetManifest(reopened.db, effect)).toEqual(retained);
    expect(await history.runs()).toHaveLength(1);
    await history.verify();
  } finally {
    reopened.close();
  }
});

it("retains replaced images when an empty import has no incoming requirements", async () => {
  const f = await fixture(true);
  expect(f.staged.manifest.entries).toEqual([]);
  await f.run();
  expect(await f.db.select().from(namespaceTable)).toEqual([]);
  expect(
    (await manifests.inspectAssetManifest(f.db, effect)).manifest.entries.map(({ name }) => name),
  ).toEqual([f.names[0]]);
  expect((await manifests.inspectAssetManifest(f.db, f.staged.owner)).record.state).toBe(
    "released",
  );
  await f.capture.verify();
});

it.each([
  "incoming bytes",
  "replaced bytes",
  "release trigger",
  "commit",
  "later publication",
] as const)(
  "rolls back import history and preserves staging after %s failure, then retries",
  async (failure) => {
    const f = await fixture();
    if (failure.endsWith("bytes"))
      await fs.writeFile(
        join(f.root, f.names[failure === "incoming bytes" ? 1 : 0]),
        "Changed bytes",
      );
    if (failure === "release trigger")
      await f.db.run(
        sql.raw(
          `CREATE TRIGGER change_import_owner AFTER UPDATE ON local_asset_manifest WHEN NEW.state='released' BEGIN UPDATE local_asset_manifest SET verified_at=999 WHERE owner_kind='effect-set'; END`,
        ),
      );
    if (failure === "commit") {
      await f.db.run(sql`CREATE TABLE import_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE import_child(id TEXT REFERENCES import_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await f.db.run(
        sql.raw(
          `CREATE TRIGGER reject_import_commit AFTER UPDATE ON local_asset_manifest WHEN NEW.state='released' BEGIN INSERT INTO import_child VALUES('missing'); END`,
        ),
      );
    }
    if (failure === "later publication")
      f.failPublication(async () => {
        throw Error("Publication refused");
      });
    const before = await f.state();
    await expect(f.run()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    expect((await manifests.inspectAssetManifest(f.db, f.staged.owner)).record.state).toBe(
      "retained",
    );
    for (const [n, name] of f.names.entries()) await fs.writeFile(join(f.root, name), f.bytes[n]);
    if (failure === "release trigger") await f.db.run(sql`DROP TRIGGER change_import_owner`);
    if (failure === "commit") await f.db.run(sql`DROP TRIGGER reject_import_commit`);
    f.failPublication(async () => {});
    await f.run();
    expect((await manifests.inspectAssetManifest(f.db, f.staged.owner)).record.state).toBe(
      "released",
    );
    expect(await f.capture.runs()).toHaveLength(1);
    await f.capture.verify();
  },
);

it("rechecks files after staging release and preserves newer corrupt bytes on refusal", async () => {
  const f = await fixture();
  const release = manifests.releaseAssetManifestInTx;
  vi.spyOn(manifests, "releaseAssetManifestInTx").mockImplementationOnce(async (...args) => {
    const result = await release(...args);
    await fs.writeFile(join(f.root, f.names[1]), "Newer bytes after release");
    return result;
  });
  const before = await f.state();
  await expect(f.run()).rejects.toThrow("Required image");
  expect(await f.state()).toEqual(before);
  expect(await fs.readFile(join(f.root, f.names[1]), "utf8")).toBe("Newer bytes after release");
});

it("refuses workspace replacement during publication even if replacement files match", async () => {
  const f = await fixture();
  const inspect = evidence.inspectRetainedImage;
  vi.spyOn(evidence, "inspectRetainedImage").mockImplementationOnce(async (...args) => {
    const result = await inspect(...args);
    await fs.rename(f.root, join(f.parent, "previous-workspace"));
    await fs.mkdir(join(f.root, ".kozane/assets/images"), { recursive: true });
    for (const [n, name] of f.names.entries()) await fs.writeFile(join(f.root, name), f.bytes[n]);
    return result;
  });
  const before = await f.state();
  await expect(f.run()).rejects.toThrow("workspace root changed");
  expect(await f.state()).toEqual(before);
  await f.run();
  expect((await manifests.inspectAssetManifest(f.db, effect)).record.state).toBe("retained");
});

it.each(["pending", "released", "manifest"] as const)(
  "refuses changed staging %s evidence",
  async (change) => {
    const f = await fixture();
    if (change === "released")
      await manifests.releaseAssetManifest(f.db, f.staged.owner, "Import abandoned after review");
    else
      await withTx(f.db, (tx) =>
        tx
          .update(localAssetManifestTable)
          .set(
            change === "pending"
              ? { state: "pending", verifiedAt: null }
              : { manifest: JSON.stringify({ version: 1, entries: [] }) },
          )
          .where(sql`owner_kind='pending-work'`),
      );
    const before = await f.state();
    await expect(f.run()).rejects.toThrow("staging is no longer retained or has changed");
    expect(await f.state()).toEqual(before);
  },
);

it.each(["root ID", "input", "envelope", "owner", "coverage"] as const)(
  "refuses mismatched staged %s before changing protection",
  async (change) => {
    const f = await fixture();
    let staged = f.staged;
    if (change === "root ID") staged = { ...staged, id: "different-root" };
    if (change === "owner") staged = { ...staged, owner: baseline };
    if (change === "coverage") staged = { ...staged, manifest: { version: 1, entries: [] } };
    if (change === "input" || change === "envelope") {
      const input = structuredClone(staged.input);
      if (change === "input")
        Object.assign(input.body.tables.namespace[0], { id: "different-row" });
      else Object.assign(input.args, { unexpected: "routing" });
      staged = { ...staged, input };
    }
    const before = await f.state();
    await expect(
      withTx(f.db, (tx) =>
        publishSharedImportImagesInTx(tx, staged, { id: effect.id, manifest: f.catalog }),
      ),
    ).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  },
);

it("refuses captured manifests that omit incoming requirements", async () => {
  const f = await fixture();
  const before = await f.state();
  await expect(
    withTx(f.db, (tx) =>
      publishSharedImportImagesInTx(tx, f.staged, {
        id: effect.id,
        manifest: { version: 1, entries: [f.catalog.entries[0]] },
      }),
    ),
  ).rejects.toThrow("does not cover staged import images");
  expect(await f.state()).toEqual(before);
});

it("owns publication metadata before waiting for the writer lock", async () => {
  const f = await fixture();
  const publication = { id: effect.id, manifest: structuredClone(f.catalog) };
  await withTx(f.db, async (tx) => {
    const pending = publishSharedImportImagesInTx(tx, f.staged, publication);
    publication.id = "changed-after-admission";
    publication.manifest.entries[0].sha256 = "0".repeat(64);
    await pending;
  });
  expect((await manifests.inspectAssetManifest(f.db, effect)).manifest.entries).toEqual(
    f.catalog.entries,
  );
  await expect(
    manifests.inspectAssetManifest(f.db, { kind: "effect-set", id: publication.id }),
  ).rejects.toThrow("not found");
});
