import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { openDb } from "../../db/client.js";
import { identity } from "../../test-utils/retained-recovery-assets.js";
import { imageDirectory } from "./image-assets.js";
import { inspectAssetManifest, releaseAssetManifest } from "../../db/api/asset-manifest.js";
import * as imageEvidence from "./image-upload-evidence.js";
import {
  reserveRegisteredRecoveryCheckpointImages,
  retainRegisteredRecoveryCheckpointImages,
} from "./recovery-checkpoint-images.js";
import { saveRegisteredRecoveryBundle, loadRegisteredRecoveryBundle } from "./recovery-bundle.js";
import {
  root,
  db,
  bundle,
  uploads,
  required,
  owner,
  factory,
  file,
  tables,
  type Name,
  path,
  temporary,
  options,
  bundleOptions,
  save,
  load,
  inspectOwner,
  inspect,
  directory,
  published,
  pending,
  bytes,
  contents,
  catalogs,
  cleanup,
  handoff,
} from "../../test-utils/recovery-bundle.js";
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));
vi.mock("./run-archive-asset-payload.js", async (original) => ({
  ...(await original<typeof import("./run-archive-asset-payload.js")>()),
}));

it("publishes only after pending pins commit and physical images verify, then reopens exact contents", async () => {
  const before = await catalogs(),
    other = await openDb(`file:${join(root, "db.sqlite")}`),
    read = imageEvidence.inspectRetainedImage,
    link = fs.link;
  let reads = 0;
  vi.spyOn(imageEvidence, "inspectRetainedImage").mockImplementation(async (...args) => {
    expect((await inspectAssetManifest(other.db, owner())).record.state).toBe("pending");
    reads++;
    return read(...args);
  });
  vi.spyOn(fs, "link").mockImplementationOnce(async (...args) => {
    expect(reads).toBeGreaterThanOrEqual(required.length);
    expect(await fs.readFile(String(args[0]))).toEqual(bytes());
    expect(existsSync(String(args[1]))).toBe(false);
    return link(...args);
  });
  try {
    expect(await save()).toEqual({
      path: published(),
      index: bundle.index,
      checkpoint: bundle.checkpoint,
      owner: owner(),
      changed: true,
    });
  } finally {
    other.close();
  }
  vi.restoreAllMocks();
  expect((await inspectOwner()).record.state).toBe("retained");
  expect(await fs.readFile(published())).toEqual(bytes());
  expect(existsSync(pending())).toBe(false);
  if (process.platform !== "win32") expect((await fs.stat(published())).mode & 0o777).toBe(0o600);
  const stat = await fs.stat(published(), { bigint: true }),
    record = (await inspectOwner()).record;
  expect((await save()).changed).toBe(false);
  expect(await fs.stat(published(), { bigint: true })).toMatchObject({
    ino: stat.ino,
    mtimeNs: stat.mtimeNs,
  });
  const result = await load();
  expect(result).toEqual({
    index: bundle.index,
    checkpoint: bundle.checkpoint,
    owner: owner(),
    contents: contents(),
  });
  expect(Object.isFrozen(result.contents)).toBe(true);
  expect(Object.isFrozen(result.contents.localSnapshot.tables)).toBe(true);
  expect(await catalogs()).toEqual(before);
  expect((await inspectOwner()).record).toEqual(record);
  expect(await db.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
});

it("keeps all broader, original and local images protected after staging handoff", async () => {
  await save();
  await handoff();
  await cleanup();
  for (const n of required) expect(existsSync(file(n))).toBe(true);
  expect(existsSync(file(3))).toBe(false);
  expect((await load()).index).toEqual(bundle.index);
});

it("verifies archived images without installing or rewriting them", async () => {
  const archive = join(imageDirectory(root), ".retained");
  await fs.mkdir(archive);
  for (const n of [8, 19, 27, 31]) await fs.rename(file(n), join(archive, uploads[n].filename));
  await save();
  expect((await load()).index).toEqual(bundle.index);
  for (const n of [8, 19, 27, 31]) {
    expect(existsSync(file(n))).toBe(false);
    expect(await fs.readFile(join(archive, uploads[n].filename), "utf8")).toBe(
      `<svg><text>${n}</text></svg>`,
    );
  }
});

it("inspects absent or orphaned evidence without creating directories or authorizing use", async () => {
  const mkdir = vi.spyOn(fs, "mkdir");
  expect(await inspect()).toMatchObject({ published: "absent", temporary: "absent" });
  expect(mkdir).not.toHaveBeenCalled();
  await save();
  await db.run(sql`DELETE FROM local_recovery_run_assets`);
  expect(await inspect()).toMatchObject({ published: "matching-content", temporary: "absent" });
  await expect(load()).rejects.toThrow();
  await expect(save()).rejects.toThrow();
});

it.each([
  "maxBytes",
  "localMaxBytes",
  "sharedMaxBytes",
  "executionMaxBytes",
  "actionMaxBytes",
  "actionArchiveMaxBytes",
  "runArchiveMaxBytes",
  "assetMaxBytes",
  "runAssetMaxBytes",
] as const)("refuses %s below the registered length before reads or allocation", async (field) => {
  const input = bundleOptions();
  input[field]--;
  const open = vi.spyOn(fs, "open"),
    create = vi.fn(factory);
  await expect(
    loadRegisteredRecoveryBundle({ ...input, createValidationDatabase: create }),
  ).rejects.toThrow("exceeds read limit");
  expect(open).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  await expect(inspectOwner()).rejects.toThrow("not found");
});

it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  "refuses invalid byte limit %s before reads",
  async (limit) => {
    const open = vi.spyOn(fs, "open"),
      create = vi.fn(factory);
    for (const field of [
      "maxBytes",
      "localMaxBytes",
      "sharedMaxBytes",
      "executionMaxBytes",
      "actionMaxBytes",
      "actionArchiveMaxBytes",
      "runArchiveMaxBytes",
      "assetMaxBytes",
      "runAssetMaxBytes",
    ])
      await expect(
        loadRegisteredRecoveryBundle({
          ...bundleOptions(),
          [field]: limit,
          createValidationDatabase: create,
        }),
      ).rejects.toThrow("positive safe integer");
    expect(open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  },
);

it.each(["workspaceId", "deviceId", "epochId", "checkpointId", "schemaId"] as const)(
  "requires the full original %s before reads",
  async (field) => {
    const open = vi.spyOn(fs, "open"),
      create = vi.fn(factory);
    await expect(
      loadRegisteredRecoveryBundle({
        ...bundleOptions(),
        expected: { ...identity, [field]: "other" },
        createValidationDatabase: create,
      }),
    ).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  },
);

it.each(Object.keys(tables) as Name[])(
  "requires %s registration before any file reads",
  async (name) => {
    await db.run(sql.raw(`DELETE FROM ${tables[name]}`));
    const open = vi.spyOn(fs, "open"),
      create = vi.fn(factory);
    await expect(
      saveRegisteredRecoveryBundle({
        ...bundleOptions(),
        input: bundle.index,
        createValidationDatabase: create,
      }),
    ).rejects.toThrow();
    await expect(
      loadRegisteredRecoveryBundle({ ...bundleOptions(), createValidationDatabase: create }),
    ).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  },
);

it.each(["manifest", "inventory", "hash", "source-binding"])(
  "refuses altered %s before source allocation or reservation",
  async (change) => {
    const index = JSON.parse(JSON.stringify(bundle.index)),
      checkpoint = JSON.parse(JSON.stringify(bundle.checkpoint));
    if (change === "manifest") index.manifest.entries.pop();
    if (change === "inventory") index.payloads.pop();
    if (change === "hash") checkpoint.sha256 = "b".repeat(64);
    if (change === "source-binding") checkpoint.runAssetCheckpoint.sha256 = "b".repeat(64);
    const create = vi.fn(factory);
    await expect(
      saveRegisteredRecoveryBundle({
        ...bundleOptions(),
        input: index,
        checkpoint,
        createValidationDatabase: create,
      }),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    await expect(inspectOwner()).rejects.toThrow("not found");
    expect(existsSync(directory())).toBe(false);
  },
);

it.each(["missing", "changed", "temporary"])(
  "refuses %s saved payloads without reserving or publishing",
  async (state) => {
    if (state === "missing") await fs.unlink(path("runs"));
    if (state === "changed") await fs.writeFile(path("runs"), "changed");
    if (state === "temporary") await fs.writeFile(temporary("runs"), "partial");
    await expect(save()).rejects.toThrow();
    await expect(inspectOwner()).rejects.toThrow("not found");
    expect(existsSync(directory())).toBe(false);
  },
);

it.each(["missing", "changed", "symlink"])(
  "keeps durable pending pins after %s required image failure",
  async (state) => {
    if (state === "missing") await fs.unlink(file(31));
    if (state === "changed") await fs.writeFile(file(31), "changed");
    if (state === "symlink") {
      await fs.rename(file(31), join(root, "outside"));
      await fs.symlink(join(root, "outside"), file(31));
    }
    await expect(save()).rejects.toThrow("Required image");
    expect((await inspectOwner()).record.state).toBe("pending");
    expect(existsSync(published())).toBe(false);
  },
);

it.each(["link", "unlink"] as const)(
  "preserves candidate evidence and pending pins after %s failure",
  async (failure) => {
    vi.spyOn(fs, failure).mockRejectedValueOnce(new Error("Publication failed"));
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(await inspect()).toMatchObject({
      published: failure === "link" ? "absent" : "matching-content",
      temporary: "matching-content",
    });
    expect((await inspectOwner()).record.state).toBe("pending");
    await expect(load()).rejects.toThrow();
    await expect(save()).rejects.toThrow();
  },
);

it.each(["partial-write", "file-sync", "directory-sync"])(
  "retains interrupted evidence after %s",
  async (failure) => {
    if (failure === "directory-sync" && process.platform === "win32") return;
    const open = fs.open;
    let failed = false;
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (!failed && String(args[0]) === (failure === "directory-sync" ? directory() : pending())) {
        failed = true;
        if (failure === "partial-write") {
          const write = handle.writeFile.bind(handle);
          vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
            await write(bytes().subarray(0, 10));
            throw Error("Partial write");
          });
        } else vi.spyOn(handle, "sync").mockRejectedValueOnce(Error("Sync failed"));
      }
      return handle;
    });
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(failed).toBe(true);
    expect(await inspect()).toMatchObject({
      published: failure === "directory-sync" ? "matching-content" : "absent",
      temporary:
        failure === "directory-sync"
          ? "absent"
          : failure === "partial-write"
            ? "different-content"
            : "matching-content",
    });
    expect((await inspectOwner()).record.state).toBe("pending");
    await expect(load()).rejects.toThrow();
  },
);

it.each(["matching", "partial", "symlink"])(
  "preserves %s temporary index evidence",
  async (state) => {
    await fs.mkdir(directory(), { recursive: true });
    if (state === "symlink") {
      await fs.writeFile(join(root, "outside"), bytes());
      await fs.symlink(join(root, "outside"), pending());
    } else await fs.writeFile(pending(), state === "matching" ? bytes() : Buffer.from("partial"));
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(existsSync(published())).toBe(false);
    expect(await inspect()).toMatchObject({
      published: "absent",
      temporary:
        state === "matching"
          ? "matching-content"
          : state === "symlink"
            ? "unsafe-path"
            : "different-content",
    });
    expect((await inspectOwner()).record.state).toBe("pending");
  },
);

it.each(["different", "directory", "symlink"])(
  "refuses an existing %s index path without replacement",
  async (state) => {
    await fs.mkdir(directory(), { recursive: true });
    if (state === "different") await fs.writeFile(published(), "different");
    if (state === "directory") await fs.mkdir(published());
    if (state === "symlink") {
      await fs.writeFile(join(root, "outside"), bytes());
      await fs.symlink(join(root, "outside"), published());
    }
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(existsSync(pending())).toBe(false);
  },
);

it("refuses a symlinked bundle directory without touching its target", async () => {
  await fs.mkdir(join(root, "outside"));
  await fs.symlink(join(root, "outside"), directory());
  await expect(save()).rejects.toThrow("inspect retained evidence");
  expect(await fs.readdir(join(root, "outside"))).toEqual([]);
});

it.each(["missing", "changed", "temporary", "symlink"])(
  "refuses %s published index bytes before source SQL allocation",
  async (state) => {
    await save();
    if (state === "missing") await fs.unlink(published());
    if (state === "changed") await fs.writeFile(published(), Buffer.alloc(bytes().length, 120));
    if (state === "temporary") await fs.writeFile(pending(), bytes());
    if (state === "symlink") {
      await fs.rename(published(), join(root, "outside"));
      await fs.symlink(join(root, "outside"), published());
    }
    const create = vi.fn(factory),
      read = vi.spyOn(imageEvidence, "inspectRetainedImage");
    await expect(
      loadRegisteredRecoveryBundle({ ...bundleOptions(), createValidationDatabase: create }),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  },
);

it.each(["utf8", "json", "bom", "noncanonical"])(
  "refuses hash-matching invalid %s index bytes before source allocation",
  async (state) => {
    const data =
      state === "utf8"
        ? Buffer.from([255, 254])
        : state === "json"
          ? Buffer.from("{invalid")
          : state === "bom"
            ? Buffer.from("\ufeff" + JSON.stringify(bundle.index))
            : Buffer.from(JSON.stringify(bundle.index, null, 2));
    const checkpoint = {
      ...bundle.checkpoint,
      byteLength: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    };
    await fs.mkdir(directory(), { recursive: true });
    await fs.writeFile(join(directory(), checkpoint.sha256 + ".json"), data);
    const create = vi.fn(factory);
    await expect(
      loadRegisteredRecoveryBundle({
        ...bundleOptions(),
        checkpoint,
        maxBytes: data.length,
        createValidationDatabase: create,
      }),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    await expect(inspectOwner()).rejects.toThrow("not found");
  },
);

it.each(["absent", "pending", "released"])(
  "never repairs %s image protection while loading a matching index",
  async (state) => {
    if (state === "pending") await reserveRegisteredRecoveryCheckpointImages(options());
    if (state === "released") {
      await retainRegisteredRecoveryCheckpointImages(options());
      await releaseAssetManifest(db, owner(), "Retired checkpoint");
    }
    await fs.mkdir(directory(), { recursive: true });
    await fs.writeFile(published(), bytes());
    const read = vi.spyOn(imageEvidence, "inspectRetainedImage");
    await expect(load()).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    if (state === "absent") await expect(inspectOwner()).rejects.toThrow("not found");
    else expect((await inspectOwner()).record.state).toBe(state);
  },
);
