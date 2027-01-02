import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { missingAssetEntry } from "@kozane/core";
import { createTestDB } from "../../test-utils/db.js";
import { openDb } from "../../db/client.js";
import { withTx } from "../../db/database.js";
import { localAssetManifestTable } from "../../db/schema.js";
import * as manifests from "../../db/api/asset-manifest.js";
import * as evidence from "./image-upload-evidence.js";
import * as discovery from "./image-manifest-discovery.js";
import * as protection from "../../db/api/image-protection-state.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import { collectUnusedImages, imageDirectory, retryImageDeletions } from "./image-assets.js";
import { stageSharedImportImages } from "./shared-import-images.js";

let parent: string;
let root: string;
let db: Awaited<ReturnType<typeof createTestDB>>;
const filename = "00000000-0000-4000-8000-000000000001.svg";
const name = `.kozane/assets/images/${filename}`;
const source = '<svg xmlns="http://www.w3.org/2000/svg"/>';
const entry = {
  name,
  byteLength: Buffer.byteLength(source),
  sha256: createHash("sha256").update(source).digest("hex"),
};
function tables() {
  const result = Object.fromEntries(
    sharedRecoveryPlan.loadOrder.map(({ name }) => [name, [] as Record<string, unknown>[]]),
  );
  const columns = sharedRecoveryPlan.loadOrder.find(({ name }) => name === "namespace")!.columns;
  result.namespace.push({
    ...Object.fromEntries(columns.map((column) => [column, null])),
    id: "imported",
    name: `kozane-image:/api/images/${filename}`,
    is_default: 1,
  });
  return result;
}
function stage(overrides: Partial<Parameters<typeof stageSharedImportImages>[0]> = {}) {
  return stageSharedImportImages({
    db,
    root,
    id: "import-root",
    tables: tables(),
    catalog: { version: 1, entries: [entry] },
    ...overrides,
  });
}
async function owners() {
  return db.select().from(localAssetManifestTable);
}
async function writeImage() {
  await fs.mkdir(imageDirectory(root), { recursive: true });
  await fs.writeFile(join(imageDirectory(root), filename), source);
}
beforeEach(async () => {
  parent = await fs.mkdtemp(join(tmpdir(), "kozane-import-images-"));
  root = join(parent, "workspace");
  await fs.mkdir(root);
  db = await createTestDB(join(parent, "db.sqlite"));
  await writeImage();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(parent, { recursive: true, force: true });
});

it("commits only required protection before reading bytes and owns the prepared request", async () => {
  const input = tables();
  const catalog = {
    version: 1,
    entries: [{ ...entry }, { ...entry, name: name.replace("001.svg", "002.svg") }],
  };
  const inspect = evidence.inspectRetainedImage;
  const states: string[] = [];
  vi.spyOn(evidence, "inspectRetainedImage").mockImplementation(async (...args) => {
    states.push((await owners())[0].state);
    return inspect(...args);
  });
  const pending = stage({ tables: input, catalog });
  input.namespace[0].name = "Changed after admission";
  catalog.entries[0].sha256 = "0".repeat(64);
  const staged = await pending;
  expect(states).toEqual(["pending", "pending"]);
  expect(staged).toMatchObject({
    id: "import-root",
    root,
    contractVersion: 1,
    kind: "system.import",
    changed: true,
  });
  expect(staged.input.body.tables.namespace[0].name).toContain(filename);
  expect(staged.requiredImages).toEqual([name]);
  expect(staged.manifest.entries).toEqual([entry]);
  expect((await manifests.inspectAssetManifest(db, staged.owner)).record.state).toBe("retained");
  for (const value of [
    staged,
    staged.owner,
    staged.manifest,
    staged.manifest.entries,
    staged.input,
    staged.input.body.tables.namespace[0],
  ])
    expect(Object.isFrozen(value)).toBe(true);
  expect(await db.values(sql`SELECT id FROM namespace`)).toHaveLength(0);
});

it.each(["missing", "corrupt", "symlink"] as const)(
  "preserves a durable pending owner after %s bytes and resumes with corrected files",
  async (failure) => {
    const file = join(imageDirectory(root), filename);
    if (failure === "missing") await fs.rm(file);
    if (failure === "corrupt") await fs.writeFile(file, "Wrong bytes");
    if (failure === "symlink") {
      await fs.rename(file, join(parent, "outside.svg"));
      await fs.symlink(join(parent, "outside.svg"), file);
    }
    await expect(stage()).rejects.toThrow("Required image");
    const [pending] = await owners();
    expect(pending.state).toBe("pending");
    const reopened = await openDb(`file:${join(parent, "db.sqlite")}`);
    try {
      expect(
        (
          await manifests.inspectAssetManifest(reopened.db, {
            kind: pending.ownerKind,
            id: pending.ownerId,
          })
        ).record,
      ).toEqual(pending);
      await fs.rm(file, { force: true });
      await writeImage();
      const staged = await stage({ db: reopened.db });
      expect(staged.owner.id).toBe(pending.ownerId);
      expect(staged.changed).toBe(true);
      expect((await stage({ db: reopened.db })).changed).toBe(false);
    } finally {
      reopened.close();
    }
  },
);

it("protects aged unreferenced files and queued deletions until explicit release", async () => {
  const inspect = evidence.inspectRetainedImage;
  vi.spyOn(evidence, "inspectRetainedImage").mockRejectedValueOnce(
    new Error("Interrupted before verification"),
  );
  await expect(stage()).rejects.toThrow("Interrupted");
  const [pending] = await owners();
  const owner = { kind: pending.ownerKind, id: pending.ownerId };
  const file = join(imageDirectory(root), filename);
  const queue = join(imageDirectory(root), ".pending-delete");
  await fs.mkdir(queue);
  await fs.writeFile(join(queue, filename), "");
  await fs.utimes(file, new Date(0), new Date(0));
  for (const retain of [false, true]) {
    if (retain) {
      vi.mocked(evidence.inspectRetainedImage).mockImplementation(inspect);
      await stage();
    }
    await collectUnusedImages(root, db);
    await retryImageDeletions(root, db);
    expect(await fs.readFile(file, "utf8")).toBe(source);
    expect(await fs.readFile(join(queue, filename), "utf8")).toBe("");
  }
  await manifests.releaseAssetManifest(db, owner, "Import abandoned after review");
  await retryImageDeletions(root, db);
  await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stage()).rejects.toThrow("Released manifest owners cannot be reused");
});

it("binds retry ownership to the action ID and complete shared input", async () => {
  const first = await stage();
  expect((await stage()).owner).toEqual(first.owner);
  const anotherRoot = await stage({ id: "another-root" });
  const input = tables();
  input.namespace[0].id = "different-imported-row";
  const anotherInput = await stage({ tables: input });
  expect(new Set([first.owner.id, anotherRoot.owner.id, anotherInput.owner.id]).size).toBe(3);
});

it("refuses missing catalog requirements before creating any reservation", async () => {
  const inspect = vi.spyOn(evidence, "inspectRetainedImage");
  await expect(stage({ catalog: { version: 1, entries: [] } })).rejects.toThrow(
    "missing from the catalog",
  );
  expect(await owners()).toEqual([]);
  expect(inspect).not.toHaveBeenCalled();
});

it("supports imports without image requirements", async () => {
  const input = tables();
  input.namespace[0].name = "No images";
  const inspect = vi.spyOn(evidence, "inspectRetainedImage");
  const staged = await stage({ tables: input, catalog: { version: 1, entries: [] } });
  expect(staged.requiredImages).toEqual([]);
  expect((await owners())[0].state).toBe("retained");
  expect(inspect).not.toHaveBeenCalled();
});

it("rolls back retention when the workspace root is replaced during byte verification", async () => {
  const inspect = evidence.inspectRetainedImage;
  vi.spyOn(evidence, "inspectRetainedImage").mockImplementationOnce(async (...args) => {
    const result = await inspect(...args);
    await fs.rename(root, join(parent, "previous-workspace"));
    await writeImage();
    return result;
  });
  await expect(stage()).rejects.toThrow("workspace root changed");
  expect((await owners())[0].state).toBe("pending");
  expect((await stage()).changed).toBe(true);
});

it("refuses a reservation replaced before verification without reading files", async () => {
  const reserve = manifests.reserveAssetManifest;
  vi.spyOn(manifests, "reserveAssetManifest").mockImplementationOnce(async (...args) => {
    const result = await reserve(...args);
    await withTx(db, (tx) =>
      tx
        .update(localAssetManifestTable)
        .set({ manifest: JSON.stringify({ version: 1, entries: [] }) }),
    );
    return result;
  });
  const inspect = vi.spyOn(evidence, "inspectRetainedImage");
  await expect(stage()).rejects.toThrow("reservation changed before verification");
  expect(inspect).not.toHaveBeenCalled();
  expect((await owners())[0].state).toBe("pending");
  expect(JSON.parse((await owners())[0].manifest).entries).toEqual([]);
});

it("reverifies retained retries and preserves protection if their bytes are later corrupt", async () => {
  const staged = await stage();
  const previous = (await manifests.inspectAssetManifest(db, staged.owner)).record;
  await fs.writeFile(join(imageDirectory(root), filename), "Changed bytes");
  await expect(stage()).rejects.toThrow("Required image");
  expect((await manifests.inspectAssetManifest(db, staged.owner)).record).toEqual(previous);
  await writeImage();
  expect((await stage()).changed).toBe(false);
});

it("discovers only incoming metadata under the writer lock and reuses it on matching retries", async () => {
  const describe = vi.spyOn(discovery, "describeRetainedImage");
  const staged = await stage({ catalog: undefined });
  expect(staged.manifest.entries).toEqual([entry]);
  expect(staged.changed).toBe(true);
  expect((await stage({ catalog: undefined })).changed).toBe(false);
  expect(describe).toHaveBeenCalledOnce();
  expect((await owners())[0].state).toBe("retained");
});

it("discovers archived images without moving them back to the live directory", async () => {
  const archive = join(imageDirectory(root), ".retained");
  await fs.mkdir(archive);
  await fs.rename(join(imageDirectory(root), filename), join(archive, filename));
  expect((await stage({ catalog: undefined })).manifest.entries).toEqual([entry]);
  await expect(fs.lstat(join(imageDirectory(root), filename))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

const withSecondImage = () => {
  const input = tables();
  input.namespace.push({
    ...input.namespace[0],
    id: "second",
    name: input.namespace[0].name!.toString().replace("001.svg", "002.svg"),
  });
  return input;
};
it("records an image without a file as missing and still protects the others", async () => {
  const { manifest } = await stage({ catalog: undefined, tables: withSecondImage() });
  expect(manifest.entries).toEqual([entry, missingAssetEntry(name.replace("001.svg", "002.svg"))]);
  expect((await owners()).map(({ state }) => state)).toEqual(["retained"]);
});

it("does not install a partial reservation when an image is unsafe or a lost upload", async () => {
  const second = filename.replace("001.svg", "002.svg");
  const input = withSecondImage();
  await fs.symlink(join(imageDirectory(root), filename), join(imageDirectory(root), second));
  await expect(stage({ catalog: undefined, tables: input })).rejects.toThrow();
  await fs.rm(join(imageDirectory(root), second));
  await db.run(sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at)
    VALUES(${second},1,${entry.sha256},'pending',1)`);
  await expect(stage({ catalog: undefined, tables: input })).rejects.toThrow(
    `Uploaded image file is missing: ${second}`,
  );
  expect(await owners()).toEqual([]);
  expect(await fs.readFile(join(imageDirectory(root), filename), "utf8")).toBe(source);
});

it("keeps the first discovered hash after verification fails, refuses changed retries and resumes after reopen", async () => {
  const describe = discovery.describeRetainedImage;
  const spy = vi
    .spyOn(discovery, "describeRetainedImage")
    .mockImplementationOnce(async (...args) => {
      const result = await describe(...args);
      await fs.writeFile(join(imageDirectory(root), filename), "Newer bytes");
      return result;
    });
  await expect(stage({ catalog: undefined })).rejects.toThrow("Required image");
  const [pending] = await owners();
  expect(pending.state).toBe("pending");
  expect(JSON.parse(pending.manifest).entries).toEqual([entry]);
  await expect(stage({ catalog: undefined })).rejects.toThrow("Required image");
  expect(await owners()).toEqual([pending]);
  expect(spy).toHaveBeenCalledOnce();
  const reopened = await openDb(`file:${join(parent, "db.sqlite")}`);
  try {
    await writeImage();
    const resumed = await stage({ catalog: undefined, db: reopened.db });
    expect(resumed.owner.id).toBe(pending.ownerId);
    expect(resumed.changed).toBe(true);
    expect(spy).toHaveBeenCalledOnce();
  } finally {
    reopened.close();
  }
});

it("never discovers replacement metadata for a retained or released staging owner", async () => {
  const staged = await stage({ catalog: undefined });
  const describe = vi.spyOn(discovery, "describeRetainedImage");
  await fs.writeFile(join(imageDirectory(root), filename), "Different bytes");
  await expect(stage({ catalog: undefined })).rejects.toThrow("Required image");
  expect((await manifests.inspectAssetManifest(db, staged.owner)).record.state).toBe("retained");
  await manifests.releaseAssetManifest(db, staged.owner, "Abandoned after review");
  await expect(stage({ catalog: undefined })).rejects.toThrow(
    "Released manifest owners cannot be reused",
  );
  expect(describe).not.toHaveBeenCalled();
});

it.each(["reservation", "retention"] as const)(
  "preserves the right reservation boundary after a discovered %s commit fails",
  async (phase) => {
    await db.run(sql`CREATE TABLE discovery_parent(id TEXT PRIMARY KEY)`);
    await db.run(
      sql`CREATE TABLE discovery_child(id TEXT REFERENCES discovery_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
    );
    await db.run(
      sql.raw(
        `CREATE TRIGGER reject_discovery_commit AFTER ${phase === "reservation" ? "INSERT" : "UPDATE"} ON local_asset_manifest WHEN NEW.state='${phase === "reservation" ? "pending" : "retained"}' BEGIN INSERT INTO discovery_child VALUES('missing'); END`,
      ),
    );
    await expect(stage({ catalog: undefined })).rejects.toThrow();
    if (phase === "reservation") expect(await owners()).toEqual([]);
    else expect((await owners())[0].state).toBe("pending");
    await db.run(sql`DROP TRIGGER reject_discovery_commit`);
    expect((await stage({ catalog: undefined })).manifest.entries).toEqual([entry]);
  },
);

it("serializes cleanup before discovered names have durable protection", async () => {
  const entered = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  const describe = discovery.describeRetainedImage;
  vi.spyOn(discovery, "describeRetainedImage").mockImplementationOnce(async (...args) => {
    entered.resolve();
    await proceed.promise;
    return describe(...args);
  });
  await fs.utimes(join(imageDirectory(root), filename), new Date(0), new Date(0));
  const other = await openDb(`file:${join(parent, "db.sqlite")}`, 1);
  const running = stage({ catalog: undefined });
  void running.catch(() => {});
  try {
    await entered.promise;
    expect(await owners()).toEqual([]);
    await expect(collectUnusedImages(root, other.db)).rejects.toThrow();
    expect(await fs.readFile(join(imageDirectory(root), filename), "utf8")).toBe(source);
  } finally {
    proceed.resolve();
    await running;
    other.close();
  }
  await collectUnusedImages(root, db);
  expect(await fs.readFile(join(imageDirectory(root), filename), "utf8")).toBe(source);
});

it("runs a competing discovery after the first one and reuses its committed metadata", async () => {
  const entered = Promise.withResolvers<void>(),
    proceed = Promise.withResolvers<void>();
  const read = discovery.describeRetainedImage;
  const describe = vi
    .spyOn(discovery, "describeRetainedImage")
    .mockImplementationOnce(async (...args) => {
      entered.resolve();
      await proceed.promise;
      return read(...args);
    });
  const running = stage({ catalog: undefined });
  void running.catch(() => {});
  await entered.promise;
  let settled = false;
  const competing = stage({ catalog: undefined }).finally(() => (settled = true));
  void competing.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(settled).toBe(false);
  proceed.resolve();
  const [first, second] = await Promise.all([running, competing]);
  expect(first.owner).toEqual(second.owner);
  expect(first.manifest).toEqual(second.manifest);
  expect(await owners()).toHaveLength(1);
  expect(describe).toHaveBeenCalledOnce();
});

it("refuses discovered bytes that conflict with an earlier immutable image identity", async () => {
  await manifests.reserveAssetManifest(
    db,
    { kind: "recovery", id: "earlier" },
    { version: 1, entries: [entry] },
  );
  await fs.writeFile(join(imageDirectory(root), filename), "Changed bytes");
  await expect(stage({ catalog: undefined })).rejects.toThrow();
  expect(await owners()).toHaveLength(1);
  expect((await owners())[0].ownerId).toBe("earlier");
});

it("preserves exact existing protection when an observation changes unrelated metadata", async () => {
  await manifests.reserveAssetManifest(
    db,
    { kind: "recovery", id: "existing" },
    { version: 1, entries: [] },
  );
  await db.run(sql`UPDATE local_asset_manifest SET created_at=9007199254740993`);
  const state = async () =>
    (
      await db.values(
        sql`SELECT owner_id,CAST(created_at AS TEXT),manifest,state FROM local_asset_manifest ORDER BY owner_id`,
      )
    ).map((row) => Array.from(row));
  const before = await state();
  let active: Parameters<typeof protection.readImageProtectionStateInTx>[0] | undefined;
  const read = protection.readImageProtectionStateInTx;
  vi.spyOn(protection, "readImageProtectionStateInTx").mockImplementation(async (...args) => {
    active ??= args[0];
    return read(...args);
  });
  const describe = discovery.describeRetainedImage;
  vi.spyOn(discovery, "describeRetainedImage").mockImplementationOnce(async (...args) => {
    const result = await describe(...args);
    await active!.run(
      sql`UPDATE local_asset_manifest SET created_at=created_at+1 WHERE owner_id='existing'`,
    );
    return result;
  });
  await expect(stage({ catalog: undefined })).rejects.toThrow("Image protection changed");
  expect(await state()).toEqual(before);
  expect((await stage({ catalog: undefined })).manifest.entries).toEqual([entry]);
});

it("refuses root replacement after observation without installing protection for a different directory", async () => {
  const describe = discovery.describeRetainedImage;
  vi.spyOn(discovery, "describeRetainedImage").mockImplementationOnce(async (...args) => {
    const result = await describe(...args);
    await fs.rename(root, join(parent, "previous-workspace"));
    await writeImage();
    return result;
  });
  await expect(stage({ catalog: undefined })).rejects.toThrow("workspace root changed");
  expect(await owners()).toEqual([]);
  expect((await stage({ catalog: undefined })).manifest.entries).toEqual([entry]);
});
