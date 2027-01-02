import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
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
import {
  reserveRegisteredRecoveryCheckpointImages,
  retainRegisteredRecoveryCheckpointImages,
} from "./recovery-checkpoint-images.js";
import {
  root,
  db,
  assets,
  required,
  stage,
  factory,
  file,
  checkpoints,
  tables,
  type Name,
  path,
  temporary,
  options,
  reserve,
  retain,
  inspect,
  cleanup,
  handoff,
} from "../../test-utils/recovery-run-assets.js";
vi.mock("./run-archive-asset-payload.js", async (original) => ({
  ...(await original<typeof import("./run-archive-asset-payload.js")>()),
}));

it("preserves the earlier owner when retained coverage adds requirements under the same checkpoint key", async () => {
  const {
    actionArchiveMaxBytes: _archive,
    runArchiveMaxBytes: _runs,
    runAssetMaxBytes: _assets,
    actionMaxBytes: _actions,
    ...old
  } = options();
  await reserveRegisteredRecoveryCheckpointImages(old);
  const before = (await inspect()).record;
  await expect(reserve()).rejects.toThrow("different asset manifest");
  expect((await inspect()).record).toEqual(before);
  expect(before.manifest).not.toBe(JSON.stringify(assets.payload.manifest));
});

it("preserves retained protection if a required saved payload later disappears", async () => {
  await retain();
  const before = (await inspect()).record;
  await fs.unlink(path("assets"));
  await expect(retain()).rejects.toThrow();
  expect((await inspect()).record).toEqual(before);
  await handoff();
  await cleanup();
  for (const n of required) expect(existsSync(file(n))).toBe(true);
});

it.each(
  (Object.keys(tables) as Name[]).flatMap((name) =>
    ["file", "temporary"].map((change) => ({ name, change })),
  ),
)("rechecks $name $change evidence after image verification", async ({ name, change }) => {
  await reserve();
  const before = (await inspect()).record,
    read = imageEvidence.inspectRetainedImage;
  vi.spyOn(imageEvidence, "inspectRetainedImage").mockImplementationOnce(async (...args) => {
    if (change === "file") await fs.writeFile(path(name), "changed");
    else await fs.writeFile(temporary(name), "partial");
    return read(...args);
  });
  await expect(retain()).rejects.toThrow("needs review");
  expect((await inspect()).record).toEqual(before);
  await handoff();
  await cleanup();
  for (const n of required) expect(existsSync(file(n))).toBe(true);
});

it.each(["reservation", "verification"])(
  "preserves prior protection after the final %s commit fails",
  async (phase) => {
    let ready = false,
      writes = 0;
    const load = files.loadRegisteredRunArchiveAssetPayload;
    vi.spyOn(files, "loadRegisteredRunArchiveAssetPayload").mockImplementationOnce(
      async (...args) => {
        const result = await load(...args);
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
      retainRegisteredRecoveryCheckpointImages({ ...options(), db: wrapped }),
    ).rejects.toThrow();
    if (phase === "reservation") await expect(inspect()).rejects.toThrow("not found");
    else expect((await inspect()).record.state).toBe("pending");
    expect((await inspectAssetManifest(db, stage)).record.state).toBe("pending");
    expect((await retain()).state).toBe("retained");
  },
);

it("holds the image lock across all eight catalog bindings during image verification", async () => {
  const other = await openDb(`file:${join(root, "db.sqlite")}`, 1),
    read = imageEvidence.inspectRetainedImage;
  vi.spyOn(imageEvidence, "inspectRetainedImage").mockImplementationOnce(async (...args) => {
    for (const table of [...Object.values(tables), "local_asset_manifest"]) {
      await expect(
        withTx(other.db, (tx) => tx.run(sql.raw(`DELETE FROM ${table}`))),
      ).rejects.toThrow();
    }
    return read(...args);
  });
  try {
    expect((await retain()).state).toBe("retained");
  } finally {
    other.close();
  }
});

it.each([
  "localMaxBytes",
  "sharedMaxBytes",
  "executionMaxBytes",
  "actionMaxBytes",
  "assetMaxBytes",
  "actionArchiveMaxBytes",
  "runArchiveMaxBytes",
  "runAssetMaxBytes",
] as const)("refuses a registered payload above %s before allocation", async (field) => {
  const input = options();
  input[field]--;
  const create = vi.fn(factory),
    read = vi.spyOn(imageEvidence, "inspectRetainedImage");
  await expect(
    retainRegisteredRecoveryCheckpointImages({ ...input, createValidationDatabase: create }),
  ).rejects.toThrow("exceeds read limit");
  expect(create).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("owns retained read limits, identity and root before validation callbacks", async () => {
  const input = { ...options(), expected: { ...identity } };
  input.createValidationDatabase = async () => {
    input.root = join(root, "elsewhere");
    input.expected.deviceId = "changed";
    input.actionArchiveMaxBytes = 0;
    input.runArchiveMaxBytes = 0;
    input.runAssetMaxBytes = 0;
    input.assetMaxBytes = 0;
    input.actionMaxBytes = 0;
    input.executionMaxBytes = 0;
    return factory();
  };
  expect((await retainRegisteredRecoveryCheckpointImages(input)).state).toBe("retained");
  expect((await inspect()).manifest).toEqual(assets.payload.manifest);
});

it.each(["retainedMaxBytes", "retainedAssetMaxBytes"])(
  "refuses mixed %s before allocation",
  async (field) => {
    const create = vi.fn(factory),
      read = vi.spyOn(imageEvidence, "inspectRetainedImage");
    await expect(
      retainRegisteredRecoveryCheckpointImages({
        ...options(),
        [field]: 1,
        createValidationDatabase: create,
      } as never),
    ).rejects.toThrow("Choose run archive");
    expect(create).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    await expect(inspect()).rejects.toThrow("not found");
  },
);

it.each(Object.keys(tables) as Name[])(
  "rechecks exact %s catalog contents after byte verification",
  async (name) => {
    await reserve();
    const before = (await inspect()).record,
      read = imageEvidence.inspectRetainedImage;
    let activeWrite: DatabaseHandle | undefined;
    const wrapped = createDatabaseAdapter(new Proxy(db, {}), {
      read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(db, async (tx) => {
          activeWrite = tx;
          try {
            return await work(tx);
          } finally {
            activeWrite = undefined;
          }
        }),
    });
    vi.spyOn(imageEvidence, "inspectRetainedImage").mockImplementationOnce(async (...args) => {
      expect(activeWrite).toBeDefined();
      await activeWrite!.run(
        sql`UPDATE ${sql.raw(tables[name])} SET descriptor=${JSON.stringify({ ...checkpoints()[name], sha256: "b".repeat(64) })}`,
      );
      return read(...args);
    });
    await expect(
      retainRegisteredRecoveryCheckpointImages({ ...options(), db: wrapped }),
    ).rejects.toThrow("binding changed");
    expect((await inspect()).record).toEqual(before);
  },
);

it.each(["runs", "archive", "originals", "executions", "shared"] as const)(
  "rechecks original local binding on %s after loading",
  async (name) => {
    const load = files.loadRegisteredRunArchiveAssetPayload;
    vi.spyOn(files, "loadRegisteredRunArchiveAssetPayload").mockImplementationOnce(
      async (...args) => {
        const result = await load(...args);
        await db.run(
          sql`UPDATE ${sql.raw(tables[name])} SET local_descriptor=${JSON.stringify({ ...checkpoints().local, sha256: "b".repeat(64) })}`,
        );
        return result;
      },
    );
    const read = vi.spyOn(imageEvidence, "inspectRetainedImage");
    await expect(retain()).rejects.toThrow("binding changed");
    expect(read).not.toHaveBeenCalled();
    await expect(inspect()).rejects.toThrow("not found");
  },
);

it("preserves retained pins after later image corruption", async () => {
  await retain();
  const before = (await inspect()).record;
  await fs.writeFile(file(31), "changed");
  await expect(retain()).rejects.toThrow("Required image");
  expect((await inspect()).record).toEqual(before);
});
