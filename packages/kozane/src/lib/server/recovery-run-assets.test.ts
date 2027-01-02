import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import * as recovery from "@kozane/core/recovery";
import { openDb } from "../../db/client.js";
import { identity } from "../../test-utils/retained-recovery-assets.js";
import { imageDirectory } from "./image-assets.js";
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
  source,
  assets,
  uploads,
  required,
  owner,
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

it("commits protection before reads and preserves origin, superseded, skipped and local images through cleanup", async () => {
  const other = await openDb(`file:${join(root, "db.sqlite")}`),
    read = imageEvidence.inspectRetainedImage;
  vi.spyOn(imageEvidence, "inspectRetainedImage").mockImplementationOnce(async (...args) => {
    expect((await inspectAssetManifest(other.db, owner())).record.state).toBe("pending");
    return read(...args);
  });
  try {
    const result = await reserve();
    expect(result).toMatchObject({
      state: "pending",
      manifest: assets.payload.manifest,
      owner: owner(),
      actionArchiveBinding: {
        checkpoint: checkpoints().archive,
        localCheckpoint: checkpoints().local,
      },
      runArchiveBinding: assets.checkpoint.binding,
      runAssetCheckpoint: assets.checkpoint,
      assetCheckpoint: source.assetCheckpoint,
    });
    await handoff();
    await cleanup();
    for (const n of required) expect(existsSync(file(n))).toBe(true);
    expect(existsSync(file(3))).toBe(false);
    expect((await retain()).state).toBe("retained");
    const before = (await inspect()).record;
    expect((await retain()).changed).toBe(false);
    expect((await inspect()).record).toEqual(before);
    await cleanup();
    for (const n of required) expect(existsSync(file(n))).toBe(true);
  } finally {
    other.close();
  }
});

it("verifies archived origin and superseded image bytes without reinstalling them", async () => {
  const archive = join(imageDirectory(root), ".retained");
  await fs.mkdir(archive);
  for (const n of [5, 7, 8, 18, 23, 27, 31])
    await fs.rename(file(n), join(archive, uploads[n].filename));
  expect((await retain()).state).toBe("retained");
  for (const n of [5, 7, 8]) {
    expect(existsSync(file(n))).toBe(false);
    expect(await fs.readFile(join(archive, uploads[n].filename), "utf8")).toBe(
      `<svg><text>${n}</text></svg>`,
    );
  }
});

it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  "refuses invalid retained manifest limit %s before reads or reservation",
  async (limit) => {
    const read = vi.spyOn(imageEvidence, "inspectRetainedImage"),
      create = vi.fn(factory);
    await expect(
      retainRegisteredRecoveryCheckpointImages({
        ...options(),
        runAssetMaxBytes: limit,
        createValidationDatabase: create,
      }),
    ).rejects.toThrow("positive safe integer");
    expect(create).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    await expect(inspect()).rejects.toThrow("not found");
  },
);

it.each([
  "actionArchiveMaxBytes",
  "runArchiveMaxBytes",
  "runAssetMaxBytes",
  "assetMaxBytes",
  "actionMaxBytes",
  "executionMaxBytes",
] as const)("requires %s with retained coverage", async (field) => {
  const input: any = { ...options() };
  delete input[field];
  const create = vi.fn(factory);
  await expect(
    retainRegisteredRecoveryCheckpointImages({ ...input, createValidationDatabase: create }),
  ).rejects.toThrow("all saved source read limits");
  expect(create).not.toHaveBeenCalled();
  await expect(inspect()).rejects.toThrow("not found");
});

it("refuses retained coverage with host manifests before SQL allocation", async () => {
  const input: any = { ...options(), history: source.currentAssets.history },
    create = vi.fn(factory);
  await expect(
    retainRegisteredRecoveryCheckpointImages({ ...input, createValidationDatabase: create }),
  ).rejects.toThrow("saved manifests");
  expect(create).not.toHaveBeenCalled();
});

it.each(Object.keys(tables) as Name[])(
  "rechecks %s after loading and preserves earlier pins",
  async (name) => {
    await reserve();
    const before = (await inspect()).record,
      load = files.loadRegisteredRunArchiveAssetPayload;
    vi.spyOn(files, "loadRegisteredRunArchiveAssetPayload").mockImplementationOnce(
      async (...args) => {
        const result = await load(...args);
        await db.run(sql.raw(`DELETE FROM ${tables[name]}`));
        return result;
      },
    );
    const read = vi.spyOn(imageEvidence, "inspectRetainedImage");
    await expect(retain()).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect((await inspect()).record).toEqual(before);
    await handoff();
    await cleanup();
    for (const n of required) expect(existsSync(file(n))).toBe(true);
  },
);

it.each(Object.keys(tables) as Name[])("rechecks %s saved bytes after loading", async (name) => {
  await reserve();
  const before = (await inspect()).record,
    load = files.loadRegisteredRunArchiveAssetPayload;
  vi.spyOn(files, "loadRegisteredRunArchiveAssetPayload").mockImplementationOnce(
    async (...args) => {
      const result = await load(...args);
      await fs.writeFile(path(name), "changed");
      return result;
    },
  );
  const read = vi.spyOn(imageEvidence, "inspectRetainedImage");
  await expect(retain()).rejects.toThrow("needs review");
  expect(read).not.toHaveBeenCalled();
  expect((await inspect()).record).toEqual(before);
});

it.each(["runs", "archive", "assets"] as const)(
  "refuses %s temporary evidence created after loading",
  async (name) => {
    const load = files.loadRegisteredRunArchiveAssetPayload;
    vi.spyOn(files, "loadRegisteredRunArchiveAssetPayload").mockImplementationOnce(
      async (...args) => {
        const result = await load(...args);
        await fs.writeFile(temporary(name), "partial");
        return result;
      },
    );
    await expect(reserve()).rejects.toThrow("needs review");
    expect(await fs.readFile(temporary(name), "utf8")).toBe("partial");
  },
);

it.each([
  "origin-missing",
  "superseded-changed",
  "original-skipped-changed",
  "detached-authoritative-missing",
  "detached-nested-changed",
  "never-executed-changed",
])("preserves pending pins after %s image failure", async (defect) => {
  await reserve();
  const before = (await inspect()).record;
  if (defect.endsWith("missing")) await fs.unlink(file(defect === "origin-missing" ? 5 : 27));
  else
    await fs.writeFile(
      file(
        defect === "superseded-changed"
          ? 8
          : defect === "detached-nested-changed"
            ? 19
            : defect === "never-executed-changed"
              ? 31
              : 12,
      ),
      "changed",
    );
  await expect(retain()).rejects.toThrow("Required image");
  expect((await inspect()).record).toEqual(before);
});

it.each(
  (["reservation", "verification"] as const).flatMap((phase) =>
    (Object.keys(tables) as Name[]).map((name) => ({ phase, name })),
  ),
)("$phase rolls back if owner publication removes $name", async ({ phase, name }) => {
  if (phase === "verification") await reserve();
  await db.run(
    sql.raw(
      phase === "reservation"
        ? `CREATE TRIGGER remove_retained AFTER INSERT ON local_asset_manifest WHEN NEW.owner_kind='recovery' BEGIN DELETE FROM ${tables[name]}; END`
        : `CREATE TRIGGER remove_retained AFTER UPDATE OF state ON local_asset_manifest WHEN NEW.owner_kind='recovery' AND NEW.state='retained' BEGIN DELETE FROM ${tables[name]}; END`,
    ),
  );
  await expect(phase === "reservation" ? reserve() : retain()).rejects.toThrow("binding changed");
  if (phase === "reservation") await expect(inspect()).rejects.toThrow("not found");
  else expect((await inspect()).record.state).toBe("pending");
  expect(
    await recovery.inspectRunArchiveAssetCheckpoint(db, {
      workspaceId: identity.workspaceId,
      deviceId: identity.deviceId,
      epochId: identity.epochId,
      checkpointId: identity.checkpointId,
    }),
  ).toEqual(assets.checkpoint);
});

function checkOptionTypes(input: ReturnType<typeof options>) {
  const { runArchiveMaxBytes: _retained, ...missingRetained } = input;
  // @ts-expect-error Broader run coverage requires the run archive read limit.
  void reserveRegisteredRecoveryCheckpointImages(missingRetained);
  const history: recovery.SharedRecoveryHistoryImages = {
    baseline: { id: "baseline", manifest: { version: 1, entries: [] } },
    effectSets: [],
  };
  // @ts-expect-error Host manifests cannot be combined with broader run coverage.
  void reserveRegisteredRecoveryCheckpointImages({ ...input, history });
  const { actionArchiveMaxBytes: _archive, ...missingArchive } = input;
  // @ts-expect-error Broader run coverage requires the original archive read limit.
  void reserveRegisteredRecoveryCheckpointImages(missingArchive);
  const { runAssetMaxBytes: _assets, ...missingAssets } = input;
  // @ts-expect-error Broader run coverage requires the manifest read limit.
  void reserveRegisteredRecoveryCheckpointImages(missingAssets);
  // @ts-expect-error Selected-root and broader run manifest policies cannot be combined.
  void reserveRegisteredRecoveryCheckpointImages({
    ...input,
    retainedMaxBytes: 1,
    retainedAssetMaxBytes: 1,
  });
}

void checkOptionTypes;
