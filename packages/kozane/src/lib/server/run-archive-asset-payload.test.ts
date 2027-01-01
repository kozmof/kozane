import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { migrations } from "@kozane/core/migrations";
import * as recovery from "@kozane/core/recovery";
import { openDb } from "../../db/client.js";
import { identity, clone, manifest } from "../../test-utils/retained-recovery-assets.js";
import {
  saveRegisteredRunArchiveAssetPayload,
  loadRegisteredRunArchiveAssetPayload,
} from "./run-archive-asset-payload.js";
import {
  root,
  db,
  source,
  assets,
  factory,
  directory,
  published,
  temporary,
  bytes,
  sourceNames,
  tables,
  checkpoints,
  sourcePath,
  sourceTemporary,
  options,
  save,
  load,
  inspect,
  catalog,
  descriptor,
  replaceAssets,
} from "../../test-utils/run-archive-asset-payload.js";
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));
vi.mock("@kozane/core/recovery", async (original) => ({
  ...(await original<typeof import("@kozane/core/recovery")>()),
}));

it("publishes canonical per-run manifests after all eight expectations commit and preserves every source", async () => {
  const before = await catalog(),
    sourceBytes = await Promise.all(sourceNames.map((name) => fs.readFile(sourcePath(name)))),
    link = fs.link;
  vi.spyOn(fs, "link").mockImplementationOnce(async (from, to) => {
    const reader = new DatabaseSync(join(root, "db.sqlite"), { readOnly: true });
    try {
      for (const [name, cp] of Object.entries(checkpoints()))
        expect(
          reader.prepare(`SELECT descriptor FROM ${tables[name as keyof typeof tables]}`).get()
            ?.descriptor,
        ).toBe(JSON.stringify(cp));
    } finally {
      reader.close();
    }
    expect(await fs.readFile(String(from))).toEqual(bytes());
    expect(existsSync(String(to))).toBe(false);
    return link(from, to);
  });
  expect(await save()).toEqual({ path: published(), checkpoint: assets.checkpoint, changed: true });
  expect(await fs.readFile(published())).toEqual(bytes());
  expect(existsSync(temporary())).toBe(false);
  if (process.platform !== "win32") expect((await fs.stat(published())).mode & 0o777).toBe(0o600);
  const stat = await fs.stat(published(), { bigint: true });
  expect((await save()).changed).toBe(false);
  expect(await fs.stat(published(), { bigint: true })).toMatchObject({
    ino: stat.ino,
    mtimeNs: stat.mtimeNs,
  });
  expect(await Promise.all(sourceNames.map((name) => fs.readFile(sourcePath(name))))).toEqual(
    sourceBytes,
  );
  expect(await catalog()).toEqual(before);
  expect(existsSync(join(root, ".kozane", "assets"))).toBe(false);
});

it("reopens exact per-run, original and combined requirements without filesystem writes or live installation", async () => {
  await save();
  const before = await catalog(),
    reopened = await openDb(`file:${join(root, "db.sqlite")}`),
    targets: Awaited<ReturnType<typeof factory>>[] = [];
  const mkdir = vi.spyOn(fs, "mkdir"),
    link = vi.spyOn(fs, "link"),
    unlink = vi.spyOn(fs, "unlink"),
    open = vi.spyOn(fs, "open");
  try {
    const result = await loadRegisteredRunArchiveAssetPayload({
      ...options(),
      db: reopened.db,
      createValidationDatabase: async () => {
        const target = await factory();
        targets.push(target);
        return target;
      },
    });
    expect(result).toEqual({ payload: assets.payload, checkpoint: assets.checkpoint });
    expect(result.payload.manifest).toEqual(
      manifest(...Array.from({ length: 32 }, (_, n) => n).filter((n) => n !== 3)),
    );
    expect(result.payload.history.effectSets.map(({ id }) => id)).toEqual([
      "origin",
      "detached-authoritative",
      "detached-rebase",
      "detached-origin",
      "noop",
      "superseded",
      "rebase",
    ]);
    expect(result.payload.originalImages).toEqual(source.originalImages);
    expect(Object.isFrozen(result)).toBe(true);
    expect(
      Object.isFrozen(result.payload.history.effectSets[0].history.baseline.manifest.entries),
    ).toBe(true);
  } finally {
    reopened.close();
  }
  expect(targets).toHaveLength(41);
  for (const target of targets) {
    expect(await target.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
    expect(await target.values(sql`SELECT 1 FROM local_image_upload`)).toEqual([]);
  }
  expect(await db.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
  expect(await catalog()).toEqual(before);
  expect(mkdir).not.toHaveBeenCalled();
  expect(link).not.toHaveBeenCalled();
  expect(unlink).not.toHaveBeenCalled();
  expect(
    open.mock.calls.every(
      (call) =>
        typeof call[1] === "number" && (call[1] & (constants.O_WRONLY | constants.O_RDWR)) === 0,
    ),
  ).toBe(true);
});

it("inspects missing and orphaned evidence without creating paths or authorizing loading", async () => {
  const mkdir = vi.spyOn(fs, "mkdir");
  expect(await inspect()).toMatchObject({ published: "absent", temporary: "absent" });
  expect(mkdir).not.toHaveBeenCalled();
  await save();
  await db.run(sql`DELETE FROM local_recovery_run_archives`);
  expect(await inspect()).toMatchObject({ published: "matching-content", temporary: "absent" });
  await expect(save()).rejects.toThrow();
  await expect(load()).rejects.toThrow();
  expect(await fs.readFile(published())).toEqual(bytes());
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
] as const)("enforces independent %s before file reads or SQL allocation", async (field) => {
  await save();
  const input = options();
  input[field]--;
  const open = vi.spyOn(fs, "open"),
    create = vi.fn(factory);
  await expect(
    loadRegisteredRunArchiveAssetPayload({ ...input, createValidationDatabase: create }),
  ).rejects.toThrow("exceeds read limit");
  expect(open).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it.each([0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])(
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
    ])
      await expect(
        loadRegisteredRunArchiveAssetPayload({
          ...options(),
          [field]: limit,
          createValidationDatabase: create,
        }),
      ).rejects.toThrow("positive safe integer");
    expect(open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  },
);

it.each(Object.values(tables))("requires %s before opening any payloads", async (table) => {
  await db.run(sql.raw(`DELETE FROM ${table}`));
  const open = vi.spyOn(fs, "open"),
    create = vi.fn(factory);
  for (const mode of ["save", "load"])
    await expect(
      mode === "save"
        ? saveRegisteredRunArchiveAssetPayload({
            ...options(),
            input: assets.payload,
            createValidationDatabase: create,
          })
        : loadRegisteredRunArchiveAssetPayload({
            ...options(),
            createValidationDatabase: create,
          }),
    ).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it("requires complete host identity before file reads", async () => {
  const open = vi.spyOn(fs, "open"),
    create = vi.fn(factory);
  for (const field of ["workspaceId", "deviceId", "epochId", "checkpointId", "schemaId"] as const)
    await expect(
      loadRegisteredRunArchiveAssetPayload({
        ...options(),
        expected: { ...identity, [field]: field === "schemaId" ? migrations.at(-2)!.id : "other" },
        createValidationDatabase: create,
      }),
    ).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it.each(sourceNames)(
  "requires saved %s bytes and preserves source temporary evidence",
  async (name) => {
    await fs.rename(sourcePath(name), sourceTemporary(name));
    const before = await fs.readFile(sourceTemporary(name));
    await expect(save()).rejects.toThrow();
    expect(existsSync(directory())).toBe(false);
    expect(await fs.readFile(sourceTemporary(name))).toEqual(before);
  },
);

it.each(["per-run", "original", "combined", "source-binding"])(
  "refuses altered %s metadata before source SQL allocation",
  async (change) => {
    const input = clone(assets.payload);
    if (change === "per-run")
      input.history.effectSets[0].history.effectSets[0].manifest.entries.pop();
    if (change === "original") input.originalImages.entries.pop();
    if (change === "combined") input.manifest.entries.push(manifest(32).entries[0]);
    if (change === "source-binding") input.assetCheckpoint.sha256 = "b".repeat(64);
    const create = vi.fn(factory);
    await expect(
      saveRegisteredRunArchiveAssetPayload({
        ...options(),
        input,
        createValidationDatabase: create,
      }),
    ).rejects.toThrow("content mismatch");
    expect(create).not.toHaveBeenCalled();
    expect(existsSync(directory())).toBe(false);
  },
);

it.each(["baseline", "effect", "original", "never-executed", "combined", "extra"])(
  "checks %s coverage even when canonical manifest hashes match",
  async (gap) => {
    const payload = clone(assets.payload);
    if (gap === "baseline") payload.history.effectSets[0].history.baseline.manifest.entries = [];
    if (gap === "effect")
      payload.history.effectSets[2].history.effectSets[0].manifest.entries =
        payload.history.effectSets[2].history.effectSets[0].manifest.entries.filter(
          (entry: any) => entry.name !== manifest(23).entries[0].name,
        );
    if (gap === "original")
      payload.originalImages.entries = payload.originalImages.entries.filter(
        (entry: any) => entry.name !== manifest(11).entries[0].name,
      );
    if (gap === "never-executed")
      payload.originalImages.entries = payload.originalImages.entries.filter(
        (entry: any) => entry.name !== manifest(31).entries[0].name,
      );
    if (gap === "combined")
      payload.manifest.entries = payload.manifest.entries.filter(
        (entry: any) => entry.name !== manifest(13).entries[0].name,
      );
    if (gap === "extra") payload.manifest.entries.push(manifest(32).entries[0]);
    replaceAssets({
      payload: recovery.parseRunArchiveAssetPayload(payload),
      checkpoint: descriptor(payload),
    });
    await db.run(
      sql`UPDATE local_recovery_run_assets SET descriptor=${JSON.stringify(assets.checkpoint)}`,
    );
    for (const mode of ["save", "load"]) {
      if (mode === "load") {
        await fs.mkdir(directory(), { recursive: true });
        await fs.writeFile(published(), bytes());
      }
      await expect(mode === "save" ? save() : load()).rejects.toThrow();
      if (mode === "save") expect(existsSync(directory())).toBe(false);
      else expect(await fs.readFile(published())).toEqual(bytes());
    }
  },
);

it.each(
  (["save", "load"] as const).flatMap((mode) =>
    Object.keys(tables).map((name) => ({ mode, name: name as keyof typeof tables })),
  ),
)("$mode rechecks $name changes after all source validation", async ({ mode, name }) => {
  if (mode === "load") await save();
  const verify = recovery.requireRunArchiveAssetCheckpoint;
  vi.spyOn(recovery, "requireRunArchiveAssetCheckpoint").mockImplementationOnce(async (...args) => {
    const result = await verify(...args);
    await db.run(
      sql`UPDATE ${sql.raw(tables[name])} SET descriptor=${JSON.stringify({ ...checkpoints()[name], sha256: "b".repeat(64) })}`,
    );
    return result;
  });
  await expect(mode === "save" ? save() : load()).rejects.toThrow("binding changed");
  if (mode === "load") expect(await fs.readFile(published())).toEqual(bytes());
  else expect(existsSync(directory())).toBe(false);
});

it.each(sourceNames)(
  "rechecks %s source files after validation and during publication",
  async (name) => {
    const link = fs.link;
    vi.spyOn(fs, "link").mockImplementationOnce(async (...args) => {
      await fs.writeFile(sourcePath(name), "changed");
      return link(...args);
    });
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(await inspect()).toMatchObject({ published: "matching-content", temporary: "absent" });
  },
);

it.each(["removed", "rewritten", "replaced", "temporary"])(
  "refuses %s manifest files after validation",
  async (change) => {
    await save();
    const verify = recovery.requireRunArchiveAssetCheckpoint;
    vi.spyOn(recovery, "requireRunArchiveAssetCheckpoint").mockImplementationOnce(
      async (...args) => {
        const result = await verify(...args);
        if (change === "removed") await fs.unlink(published());
        if (change === "rewritten") {
          await fs.writeFile(published(), bytes());
          await fs.utimes(published(), new Date(2000), new Date(2000));
        }
        if (change === "replaced") {
          const next = join(directory(), "next.json");
          await fs.writeFile(next, bytes());
          await fs.rename(next, published());
        }
        if (change === "temporary") await fs.writeFile(temporary(), bytes());
        return result;
      },
    );
    await expect(load()).rejects.toThrow();
  },
);
