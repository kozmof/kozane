import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  withTx,
  withReadTx,
  createDatabaseAdapter,
  type DatabaseHandle,
} from "@kozane/core/database";

import { openDb } from "../../db/client.js";
import { identity } from "../../test-utils/retained-recovery-assets.js";
import { inspectAssetManifest } from "../../db/api/asset-manifest.js";
import * as files from "./run-archive-asset-payload.js";
import * as imageEvidence from "./image-upload-evidence.js";
import { reserveRegisteredRecoveryCheckpointImages } from "./recovery-checkpoint-images.js";
import { saveRegisteredRecoveryBundle, loadRegisteredRecoveryBundle } from "./recovery-bundle.js";
import {
  root,
  db,
  bundle,
  stage,
  owner,
  factory,
  file,
  tables,
  type Name,
  path,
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
} from "../../test-utils/recovery-bundle.js";
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));
vi.mock("./run-archive-asset-payload.js", async (original) => ({
  ...(await original<typeof import("./run-archive-asset-payload.js")>()),
}));

it.each(Object.keys(tables) as Name[])(
  "refuses %s catalog removal after source validation without publishing",
  async (name) => {
    const original = files.loadRegisteredRunArchiveAssetContents;
    vi.spyOn(files, "loadRegisteredRunArchiveAssetContents").mockImplementationOnce(
      async (...args) => {
        const result = await original(...args);
        await db.run(sql.raw(`DELETE FROM ${tables[name]}`));
        return result;
      },
    );
    const read = vi.spyOn(imageEvidence, "inspectRetainedImage");
    await expect(save()).rejects.toThrow("binding changed");
    expect(read).not.toHaveBeenCalled();
    expect(existsSync(directory())).toBe(false);
    await expect(inspectOwner()).rejects.toThrow("not found");
  },
);

it.each(Object.keys(tables) as Name[])(
  "refuses changed %s source bytes after loader verification",
  async (name) => {
    await save();
    const before = (await inspectOwner()).record,
      original = files.loadRegisteredRunArchiveAssetContents;
    vi.spyOn(files, "loadRegisteredRunArchiveAssetContents").mockImplementationOnce(
      async (...args) => {
        const result = await original(...args);
        await fs.writeFile(path(name), "changed");
        return result;
      },
    );
    const read = vi.spyOn(imageEvidence, "inspectRetainedImage");
    await expect(load()).rejects.toThrow("needs review");
    expect(read).not.toHaveBeenCalled();
    expect((await inspectOwner()).record).toEqual(before);
  },
);

it.each(Object.keys(tables) as Name[])(
  "preserves an unusable candidate if %s changes during publication",
  async (name) => {
    const link = fs.link;
    vi.spyOn(fs, "link").mockImplementationOnce(async (...args) => {
      await fs.writeFile(path(name), "changed");
      return link(...args);
    });
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(await inspect()).toMatchObject({ published: "matching-content", temporary: "absent" });
    expect((await inspectOwner()).record.state).toBe("pending");
    await expect(load()).rejects.toThrow();
  },
);

it.each(["removed", "rewritten", "replaced", "temporary"])(
  "refuses %s index identity after source validation",
  async (change) => {
    await save();
    const before = (await inspectOwner()).record,
      original = files.loadRegisteredRunArchiveAssetContents;
    vi.spyOn(files, "loadRegisteredRunArchiveAssetContents").mockImplementationOnce(
      async (...args) => {
        const result = await original(...args);
        if (change === "removed") await fs.unlink(published());
        if (change === "rewritten") {
          await fs.writeFile(published(), bytes());
          await fs.utimes(published(), new Date(2000), new Date(2000));
        }
        if (change === "replaced") {
          await fs.writeFile(join(directory(), "other"), bytes());
          await fs.rename(join(directory(), "other"), published());
        }
        if (change === "temporary") await fs.writeFile(pending(), bytes());
        return result;
      },
    );
    await expect(load()).rejects.toThrow();
    expect((await inspectOwner()).record).toEqual(before);
  },
);

it("rechecks the published index after the final physical image verification", async () => {
  const read = imageEvidence.inspectRetainedImage;
  let changed = false;
  vi.spyOn(imageEvidence, "inspectRetainedImage").mockImplementation(async (...args) => {
    const result = await read(...args);
    if (!changed && existsSync(published())) {
      changed = true;
      await fs.writeFile(published(), "changed");
    }
    return result;
  });
  await expect(save()).rejects.toThrow("index changed during publication");
  expect(changed).toBe(true);
  expect((await inspectOwner()).record.state).toBe("pending");
  expect(await inspect()).toMatchObject({ published: "different-content", temporary: "absent" });
  await expect(load()).rejects.toThrow();
});

it.each(["reservation", "publication"])(
  "preserves prior protection and candidate evidence after %s commit failure",
  async (phase) => {
    const original = files.loadRegisteredRunArchiveAssetContents;
    let ready = false,
      writes = 0;
    vi.spyOn(files, "loadRegisteredRunArchiveAssetContents").mockImplementationOnce(
      async (...args) => {
        const result = await original(...args);
        ready = true;
        return result;
      },
    );
    const wrapped = createDatabaseAdapter(new Proxy(db, {}), {
      read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(db, async (tx) => {
          const result = await work(tx);
          if (ready && ++writes === (phase === "reservation" ? 1 : 2)) {
            await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
            await tx.run(
              sql`CREATE TABLE deferred_child(parent_id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
            );
            await tx.run(sql`INSERT INTO deferred_child VALUES('missing')`);
          }
          return result;
        }),
    });
    await expect(
      saveRegisteredRecoveryBundle({ ...bundleOptions(), db: wrapped, input: bundle.index }),
    ).rejects.toThrow();
    if (phase === "reservation") {
      await expect(inspectOwner()).rejects.toThrow("not found");
      expect(existsSync(published())).toBe(false);
    } else {
      expect((await inspectOwner()).record.state).toBe("pending");
      expect(await inspect()).toMatchObject({ published: "matching-content", temporary: "absent" });
      await expect(load()).rejects.toThrow("image protection");
    }
    expect((await inspectAssetManifest(db, stage)).record.state).toBe("pending");
    expect((await save()).changed).toBe(phase === "reservation");
    expect((await load()).index).toEqual(bundle.index);
  },
);

it("preserves a retained owner and final bytes if a verification read commit fails", async () => {
  await save();
  const before = (await inspectOwner()).record,
    read = imageEvidence.inspectRetainedImage;
  let ready = false;
  vi.spyOn(imageEvidence, "inspectRetainedImage").mockImplementation(async (...args) => {
    ready = true;
    return read(...args);
  });
  const wrapped = createDatabaseAdapter(new Proxy(db, {}), {
    read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(db, async (tx) => {
        const result = await work(tx);
        if (ready) {
          await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE deferred_child(parent_id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO deferred_child VALUES('missing')`);
        }
        return result;
      }),
  });
  await expect(loadRegisteredRecoveryBundle({ ...bundleOptions(), db: wrapped })).rejects.toThrow();
  expect((await inspectOwner()).record).toEqual(before);
  expect(await fs.readFile(published())).toEqual(bytes());
  expect((await load()).index).toEqual(bundle.index);
});

it("serializes all catalog and owner removals across publication", async () => {
  const other = await openDb(`file:${join(root, "db.sqlite")}`, 1),
    link = fs.link;
  vi.spyOn(fs, "link").mockImplementationOnce(async (...args) => {
    for (const table of [...Object.values(tables), "local_asset_manifest"]) {
      await expect(
        withTx(other.db, (tx) => tx.run(sql.raw(`DELETE FROM ${table}`))),
      ).rejects.toThrow();
    }
    return link(...args);
  });
  try {
    await save();
  } finally {
    other.close();
  }
  expect((await load()).index).toEqual(bundle.index);
});

it("refuses narrower earlier protection without replacing its owner", async () => {
  const {
    actionArchiveMaxBytes: _archive,
    runArchiveMaxBytes: _runs,
    runAssetMaxBytes: _assets,
    actionMaxBytes: _actions,
    ...old
  } = options();
  await reserveRegisteredRecoveryCheckpointImages(old);
  const before = (await inspectOwner()).record;
  await expect(save()).rejects.toThrow("different asset manifest");
  expect((await inspectOwner()).record).toEqual(before);
  expect(existsSync(directory())).toBe(false);
});

it.each(["save", "load"])(
  "owns identity, expectations, paths, input and all limits during %s validation",
  async (mode) => {
    if (mode === "load") await save();
    const input = {
      ...bundleOptions(),
      input: JSON.parse(JSON.stringify(bundle.index)),
      expected: { ...identity },
      checkpoint: JSON.parse(JSON.stringify(bundle.checkpoint)),
    };
    input.createValidationDatabase = async () => {
      input.root = join(root, "elsewhere");
      input.expected.deviceId = "changed";
      input.checkpoint.sha256 = "b".repeat(64);
      input.input.manifest.entries.length = 0;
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
        (input as any)[field] = 0;
      return factory();
    };
    if (mode === "save") await saveRegisteredRecoveryBundle(input);
    else expect((await loadRegisteredRecoveryBundle(input)).index).toEqual(bundle.index);
    expect(await fs.readFile(published())).toEqual(bytes());
  },
);

it("rechecks physical bytes and keeps retained pins after a later missing original-only image", async () => {
  await save();
  const before = (await inspectOwner()).record;
  await fs.unlink(file(31));
  await expect(load()).rejects.toThrow("Required image");
  expect((await inspectOwner()).record).toEqual(before);
});

it("loads published records without recovery-file writes, image installation or owner updates", async () => {
  await save();
  const before = (await inspectOwner()).record,
    mkdir = vi.spyOn(fs, "mkdir"),
    link = vi.spyOn(fs, "link"),
    unlink = vi.spyOn(fs, "unlink"),
    open = vi.spyOn(fs, "open");
  expect((await load()).contents).toEqual(contents());
  expect(mkdir).not.toHaveBeenCalled();
  expect(link).not.toHaveBeenCalled();
  expect(unlink).not.toHaveBeenCalled();
  expect(
    open.mock.calls.every(
      (call) =>
        typeof call[1] === "number" && (call[1] & (constants.O_WRONLY | constants.O_RDWR)) === 0,
    ),
  ).toBe(true);
  expect((await inspectOwner()).record).toEqual(before);
});

it("rejects owner changes during loading without promoting them", async () => {
  await save();
  const before = (await inspectOwner()).record,
    read = imageEvidence.inspectRetainedImage;
  let active: DatabaseHandle | undefined;
  const wrapped = createDatabaseAdapter(new Proxy(db, {}), {
    read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(db, async (tx) => {
        active = tx;
        try {
          return await work(tx);
        } finally {
          active = undefined;
        }
      }),
  });
  vi.spyOn(imageEvidence, "inspectRetainedImage").mockImplementationOnce(async (...args) => {
    expect(active).toBeDefined();
    await active!.run(
      sql`UPDATE local_asset_manifest SET state='pending',verified_at=NULL WHERE owner_kind=${owner().kind} AND owner_id=${owner().id}`,
    );
    return read(...args);
  });
  await expect(loadRegisteredRecoveryBundle({ ...bundleOptions(), db: wrapped })).rejects.toThrow(
    "Asset manifest publication changed or is missing",
  );
  expect((await inspectOwner()).record).toEqual(before);
  expect(await fs.readFile(published())).toEqual(bytes());
});
