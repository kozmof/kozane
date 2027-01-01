import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { mergeAssetManifests } from "@kozane/core";
import {
  withTx,
  withReadTx,
  createDatabaseAdapter,
  type DatabaseHandle,
} from "@kozane/core/database";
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
  saveSources,
  registerSources,
  replaceAssets,
  replaceSource,
} from "../../test-utils/run-archive-asset-payload.js";
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));
vi.mock("@kozane/core/recovery", async (original) => ({
  ...(await original<typeof import("@kozane/core/recovery")>()),
}));

it.each(sourceNames.flatMap((name) => ["changed", "temporary"].map((state) => ({ name, state }))))(
  "refuses $name $state evidence after validation",
  async ({ name, state }) => {
    await save();
    const verify = recovery.requireRunArchiveAssetCheckpoint;
    vi.spyOn(recovery, "requireRunArchiveAssetCheckpoint").mockImplementationOnce(
      async (...args) => {
        const result = await verify(...args);
        await fs.writeFile(
          state === "temporary" ? sourceTemporary(name) : sourcePath(name),
          "partial",
        );
        return result;
      },
    );
    await expect(load()).rejects.toThrow("needs review");
    expect(
      await fs.readFile(state === "temporary" ? sourceTemporary(name) : sourcePath(name), "utf8"),
    ).toBe("partial");
  },
);

it("refuses coherent replacement of all eight original catalog bindings", async () => {
  const verify = recovery.requireRunArchiveAssetCheckpoint;
  vi.spyOn(recovery, "requireRunArchiveAssetCheckpoint").mockImplementationOnce(async (...args) => {
    const result = await verify(...args),
      old = checkpoints(),
      local = { ...old.local, sha256: "b".repeat(64) },
      shared = { ...old.shared, sha256: "c".repeat(64) },
      executions = { ...old.executions, checkpoint: shared },
      originals = { ...old.originals, checkpoint: executions },
      archive = { ...old.archive, checkpoint: originals },
      runs = { ...old.runs, checkpoint: archive },
      current = { ...old.current, binding: { checkpoint: shared, localCheckpoint: local } },
      next = {
        ...old.assets,
        binding: { checkpoint: runs, localCheckpoint: local },
        assetCheckpoint: current,
      };
    await withTx(db, async (tx) => {
      await tx.run(sql`UPDATE local_recovery_checkpoint SET descriptor=${JSON.stringify(local)}`);
      for (const [table, cp] of [
        [tables.shared, shared],
        [tables.executions, executions],
        [tables.originals, originals],
        [tables.archive, archive],
        [tables.runs, runs],
      ] as const)
        await tx.run(
          sql`UPDATE ${sql.raw(table)} SET descriptor=${JSON.stringify(cp)},local_descriptor=${JSON.stringify(local)}`,
        );
      await tx.run(sql`UPDATE local_recovery_assets SET descriptor=${JSON.stringify(current)}`);
      await tx.run(sql`UPDATE local_recovery_run_assets SET descriptor=${JSON.stringify(next)}`);
    });
    return result;
  });
  await expect(save()).rejects.toThrow("binding changed");
  expect(existsSync(directory())).toBe(false);
});

it.each(["save", "load"])(
  "owns input, identity, root and all limits during %s callbacks",
  async (mode) => {
    if (mode === "load") await save();
    const input = { ...options(), input: clone(assets.payload), expected: { ...identity } };
    input.createValidationDatabase = async () => {
      input.input.history.effectSets.length = 0;
      input.input.originalImages.entries.length = 0;
      input.expected.deviceId = "changed";
      input.root = join(root, "elsewhere");
      input.localMaxBytes = 0;
      input.sharedMaxBytes = 0;
      input.executionMaxBytes = 0;
      input.actionMaxBytes = 0;
      input.actionArchiveMaxBytes = 0;
      input.runArchiveMaxBytes = 0;
      input.assetMaxBytes = 0;
      input.maxBytes = 0;
      return factory();
    };
    if (mode === "save") await saveRegisteredRunArchiveAssetPayload(input);
    else
      expect((await loadRegisteredRunArchiveAssetPayload(input)).payload).toEqual(assets.payload);
    expect(await fs.readFile(published())).toEqual(bytes());
  },
);

it.each(["save", "load"])(
  "preserves published evidence after the final %s commit fails",
  async (mode) => {
    if (mode === "load") await save();
    let ready = false;
    const verify = recovery.requireRunArchiveAssetCheckpoint;
    vi.spyOn(recovery, "requireRunArchiveAssetCheckpoint").mockImplementationOnce(
      async (...args) => {
        const result = await verify(...args);
        ready = true;
        return result;
      },
    );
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
    const before = await catalog();
    await expect(
      mode === "save"
        ? saveRegisteredRunArchiveAssetPayload({
            ...options(),
            input: assets.payload,
            db: wrapped,
          })
        : loadRegisteredRunArchiveAssetPayload({ ...options(), db: wrapped }),
    ).rejects.toThrow();
    expect(ready).toBe(true);
    expect(await inspect()).toMatchObject({ published: "matching-content", temporary: "absent" });
    expect(await catalog()).toEqual(before);
    expect((await save()).changed).toBe(false);
  },
);

it("serializes all eight catalog removals across manifest publication", async () => {
  const other = await openDb(`file:${join(root, "db.sqlite")}`, 1),
    entered = Promise.withResolvers<void>(),
    proceed = Promise.withResolvers<void>(),
    link = fs.link;
  vi.spyOn(fs, "link").mockImplementationOnce(async (...args) => {
    entered.resolve();
    await proceed.promise;
    return link(...args);
  });
  const saving = save();
  try {
    await entered.promise;
    for (const table of Object.values(tables)) {
      await expect(
        withTx(other.db, (tx) => tx.run(sql.raw(`DELETE FROM ${table}`))),
      ).rejects.toThrow();
    }
    proceed.resolve();
    await saving;
  } finally {
    proceed.resolve();
    await saving.catch(() => undefined);
    other.close();
  }
  expect(await inspect()).toMatchObject({ published: "matching-content", temporary: "absent" });
});

it.each(["before-affinity", "after-foreign-key"])(
  "validates deselected %s SQL states despite matching saved source hashes",
  async (defect) => {
    const runs = clone(source.runArchive),
      set = runs.effectSets[3];
    const warp = {
      id: ["text", "w"],
      namespace_id: ["text", defect === "before-affinity" ? "n" : "missing"],
      pos_x: ["integer", "0"],
      pos_y: defect === "before-affinity" ? ["real", "3ff0000000000000"] : ["integer", "0"],
    };
    if (defect === "before-affinity")
      set.history.history.baseline.projection.tables
        .find((table: any) => table.name === "warp")
        .rows.push(warp);
    else {
      set.history.history.effectSets[0].effects.push({
        ord: 2,
        table: "warp",
        key: { id: ["text", "w"] },
        op: "I",
        before: null,
        after: warp,
      });
      set.history.selection.effectSets[0].effectCount++;
      set.executions.effectSets[0].effects.push({ ord: 2, actionId: "detached", executionOrd: 0 });
    }
    const history = await recovery.describeSharedRecoveryHistory(
      set.history.history,
      identity,
      set.history.selection,
    );
    set.history = history.payload;
    set.executions = (
      await recovery.describeSharedRecoveryExecutions({
        checkpoint: history.checkpoint,
        sharedHistory: history.payload,
        selection: set.executions.selection,
        effectSets: set.executions.effectSets,
      })
    ).payload;
    runs.selection.effectSets[3].effectCount = set.history.selection.effectSets[0].effectCount;
    const prepared = await recovery.describeSharedRecoveryRunArchive({
      checkpoint: runs.checkpoint,
      selection: runs.selection,
      effectSets: runs.effectSets,
      actionArchive: source.actionArchive,
      originals: source.originalActions,
      executions: source.executions,
      sharedHistory: source.sharedHistory,
    });
    source.runArchive = prepared.payload;
    source.binding.checkpoint = prepared.checkpoint;
    replaceAssets(await recovery.describeRunArchiveAssets(source));
    await db.run(
      sql`UPDATE local_recovery_run_archives SET descriptor=${JSON.stringify(prepared.checkpoint)}`,
    );
    await db.run(
      sql`UPDATE local_recovery_run_assets SET descriptor=${JSON.stringify(assets.checkpoint)}`,
    );
    await fs.writeFile(sourcePath("runs"), JSON.stringify(prepared.payload));
    for (const mode of ["save", "load"]) {
      if (mode === "load") {
        await fs.mkdir(directory(), { recursive: true });
        await fs.writeFile(published(), bytes());
      }
      const targets: Awaited<ReturnType<typeof factory>>[] = [];
      const input = {
        ...options(),
        createValidationDatabase: async () => {
          const target = await factory();
          targets.push(target);
          return target;
        },
      };
      await expect(
        mode === "save"
          ? saveRegisteredRunArchiveAssetPayload({ ...input, input: assets.payload })
          : loadRegisteredRunArchiveAssetPayload(input),
      ).rejects.toThrow();
      expect(targets).toHaveLength(defect === "before-affinity" ? 19 : 20);
      for (const target of targets) {
        expect(await target.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
        expect(await target.values(sql`SELECT 1 FROM warp`)).toEqual([]);
        expect(await target.values(sql`SELECT 1 FROM local_image_upload`)).toEqual([]);
      }
      if (mode === "save") expect(existsSync(directory())).toBe(false);
      else expect(await fs.readFile(published())).toEqual(bytes());
    }
  },
);

it("reads a retained manifest larger than the fixed verification buffer", async () => {
  source.originalImages = mergeAssetManifests([
    source.originalImages,
    manifest(...Array.from({ length: 500 }, (_, n) => n + 100)),
  ]);
  replaceAssets(await recovery.describeRunArchiveAssets(source));
  await db.run(
    sql`UPDATE local_recovery_run_assets SET descriptor=${JSON.stringify(assets.checkpoint)}`,
  );
  expect(assets.checkpoint.byteLength).toBeGreaterThan(65536);
  expect((await save()).changed).toBe(true);
  expect((await load()).payload).toEqual(assets.payload);
  expect(await fs.readFile(published())).toEqual(bytes());
});

it.each(["matching", "partial", "symlink"])(
  "preserves %s temporary retained evidence",
  async (state) => {
    await fs.mkdir(directory(), { recursive: true });
    if (state === "symlink") {
      await fs.writeFile(join(root, "outside"), bytes());
      await fs.symlink(join(root, "outside"), temporary());
    } else
      await fs.writeFile(temporary(), state === "matching" ? bytes() : Buffer.from("{partial"));
    const link = vi.spyOn(fs, "link"),
      unlink = vi.spyOn(fs, "unlink");
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(link).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
    expect(await inspect()).toMatchObject({
      published: "absent",
      temporary:
        state === "matching"
          ? "matching-content"
          : state === "symlink"
            ? "unsafe-path"
            : "different-content",
    });
  },
);

it.each(["different", "directory", "symlink"])(
  "refuses an existing %s final path without replacement",
  async (state) => {
    await fs.mkdir(directory(), { recursive: true });
    if (state === "directory") await fs.mkdir(published());
    if (state === "different") await fs.writeFile(published(), "different");
    if (state === "symlink") {
      await fs.writeFile(join(root, "outside"), bytes());
      await fs.symlink(join(root, "outside"), published());
    }
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(existsSync(temporary())).toBe(false);
    expect(await inspect()).toMatchObject({
      published: state === "symlink" ? "unsafe-path" : "different-content",
      temporary: "absent",
    });
  },
);

it("refuses a symlinked retained directory without writing its target", async () => {
  await fs.mkdir(join(root, "outside"));
  await fs.symlink(join(root, "outside"), directory());
  await expect(save()).rejects.toThrow("inspect retained evidence");
  expect(await fs.readdir(join(root, "outside"))).toEqual([]);
});

it.each(["link", "unlink"] as const)(
  "preserves file and catalog evidence after %s failure",
  async (failure) => {
    vi.spyOn(fs, failure).mockRejectedValueOnce(new Error("Publication failed"));
    const before = await catalog();
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(await inspect()).toMatchObject({
      published: failure === "link" ? "absent" : "matching-content",
      temporary: "matching-content",
    });
    await expect(save()).rejects.toThrow("inspect retained evidence");
    expect(await catalog()).toEqual(before);
  },
);

it.each(["partial-write", "file-sync", "directory-sync"])(
  "preserves retained evidence after %s failure",
  async (failure) => {
    if (failure === "directory-sync" && process.platform === "win32") return;
    const open = fs.open;
    let failed = false;
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (
        !failed &&
        String(args[0]) === (failure === "directory-sync" ? directory() : temporary())
      ) {
        failed = true;
        if (failure === "partial-write") {
          const write = handle.writeFile.bind(handle);
          vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
            await write(bytes().subarray(0, 10));
            throw new Error("Partial write");
          });
        } else vi.spyOn(handle, "sync").mockRejectedValueOnce(new Error("Sync failed"));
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
    if (failure === "directory-sync") expect((await save()).changed).toBe(false);
  },
);

it.each(["missing", "corrupt", "symlink", "temporary"])(
  "refuses %s retained bytes before source SQL allocation",
  async (state) => {
    await save();
    if (state === "missing") await fs.unlink(published());
    if (state === "corrupt") await fs.writeFile(published(), Buffer.alloc(bytes().length, 120));
    if (state === "symlink") {
      await fs.rename(published(), join(root, "outside"));
      await fs.symlink(join(root, "outside"), published());
    }
    if (state === "temporary") await fs.writeFile(temporary(), bytes());
    const create = vi.fn(factory);
    await expect(
      loadRegisteredRunArchiveAssetPayload({
        ...options(),
        createValidationDatabase: create,
      }),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  },
);

it.each(["utf8", "json", "noncanonical", "bom"])(
  "refuses hash-matching invalid %s retained bytes before SQL allocation",
  async (state) => {
    const content =
      state === "utf8"
        ? Buffer.from([255, 254])
        : state === "json"
          ? Buffer.from("{invalid")
          : state === "bom"
            ? Buffer.from("\ufeff" + JSON.stringify(assets.payload))
            : Buffer.from(JSON.stringify(assets.payload, null, 2));
    const checkpoint = {
      ...assets.checkpoint,
      sha256: createHash("sha256").update(content).digest("hex"),
      byteLength: content.length,
    };
    await db.run(
      sql`UPDATE local_recovery_run_assets SET descriptor=${JSON.stringify(checkpoint)}`,
    );
    await fs.mkdir(directory(), { recursive: true });
    await fs.writeFile(join(directory(), `${checkpoint.sha256}.json`), content);
    const create = vi.fn(factory);
    await expect(
      loadRegisteredRunArchiveAssetPayload({
        ...options(),
        maxBytes: content.length,
        createValidationDatabase: create,
      }),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "saves manifests without selected runs (additional runs=%s)",
  async (includeRuns) => {
    const f = source;
    const shared = await recovery.describeSharedRecoveryHistory(
      { baseline: f.sharedHistory.history.baseline, effectSets: [] },
      identity,
      { baselineId: "baseline", effectSets: [] },
    );
    const local = await recovery.describeLocalRecoverySnapshot({
      ...f.localSnapshot,
      selection: { baselineId: "baseline", effectSetIds: [] },
    });
    const executions = await recovery.describeSharedRecoveryExecutions({
      checkpoint: shared.checkpoint,
      sharedHistory: shared.payload,
      selection: { baselineId: "baseline", effectSets: [] },
      effectSets: [],
    });
    const originals = await recovery.describeSharedRecoveryActions({
      checkpoint: executions.checkpoint,
      executions: executions.payload,
      sharedHistory: shared.payload,
      selection: { actionIds: [] },
      actions: [],
    });
    const actions = f.actionArchive.actions.filter((a: any) => a.rootId === "detached");
    const archive = await recovery.describeSharedRecoveryActionArchive({
      checkpoint: originals.checkpoint,
      originals: originals.payload,
      executions: executions.payload,
      sharedHistory: shared.payload,
      selection: { rootIds: ["detached"], actionIds: actions.map((a: any) => a.id) },
      actions,
    });
    const runs = await recovery.describeSharedRecoveryRunArchive({
      checkpoint: archive.checkpoint,
      actionArchive: archive.payload,
      originals: originals.payload,
      executions: executions.payload,
      sharedHistory: shared.payload,
      selection: {
        effectSets: includeRuns
          ? f.runArchive.selection.effectSets.filter((s: any) => s.rootId === "detached")
          : [],
      },
      effectSets: includeRuns
        ? f.runArchive.effectSets.filter((s: any) => s.rootId === "detached")
        : [],
    });
    const current = await recovery.describeRecoveryAssets({
      binding: { checkpoint: shared.checkpoint, localCheckpoint: local.checkpoint },
      localSnapshot: local.snapshot,
      sharedHistory: shared.payload,
      history: { baseline: { id: "baseline", manifest: manifest(1) }, effectSets: [] },
    });
    replaceSource({
      binding: { checkpoint: runs.checkpoint, localCheckpoint: local.checkpoint },
      assetCheckpoint: current.checkpoint,
      localSnapshot: local.snapshot,
      sharedHistory: shared.payload,
      executions: executions.payload,
      originalActions: originals.payload,
      actionArchive: archive.payload,
      runArchive: runs.payload,
      currentAssets: current.payload,
      history: {
        effectSets: includeRuns
          ? f.history.effectSets.filter((s: any) => s.id.startsWith("detached-"))
          : [],
      },
      originalImages: manifest(17, 18, 19, 20),
    });
    replaceAssets(await recovery.describeRunArchiveAssets(source));
    await withTx(db, async (tx) => {
      for (const table of Object.values(tables)) await tx.run(sql.raw(`DELETE FROM ${table}`));
    });
    await fs.rm(join(root, ".kozane", "recovery"), { recursive: true });
    await registerSources();
    await saveSources();
    expect((await save()).changed).toBe(true);
    const result = await load();
    expect(result.payload).toEqual(assets.payload);
    expect(result.payload.manifest).toEqual(
      includeRuns
        ? manifest(1, 13, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30)
        : manifest(1, 13, 17, 18, 19, 20),
    );
    expect(await db.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
  },
);

it.each(["save", "load"] as const)(
  "%s rejects a failed run endpoint validation commit",
  async (mode) => {
    if (mode === "load") await save();
    let calls = 0;
    const targets: Awaited<ReturnType<typeof factory>>[] = [];
    const input = {
      ...options(),
      createValidationDatabase: async () => {
        const target = await factory();
        targets.push(target);
        if (++calls !== 13) return target;
        return createDatabaseAdapter(new Proxy(target, {}), {
          read: (work) => withReadTx(target, (tx) => work(tx as unknown as DatabaseHandle)),
          write: (work) =>
            withTx(target, async (tx) => {
              const result = await work(tx);
              await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
              await tx.run(
                sql`CREATE TABLE deferred_child(parent_id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
              );
              await tx.run(sql`INSERT INTO deferred_child VALUES('missing')`);
              return result;
            }),
        });
      },
    };
    await expect(
      mode === "save"
        ? saveRegisteredRunArchiveAssetPayload({ ...input, input: assets.payload })
        : loadRegisteredRunArchiveAssetPayload(input),
    ).rejects.toThrow();
    expect(calls).toBe(13);
    for (const target of targets)
      expect(await target.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
    if (mode === "load") expect(await fs.readFile(published())).toEqual(bytes());
    else expect(existsSync(directory())).toBe(false);
  },
);

it.each(["runs", "archive", "originals", "executions", "shared"] as const)(
  "rechecks exact original local binding on %s",
  async (name) => {
    const verify = recovery.requireRunArchiveAssetCheckpoint;
    vi.spyOn(recovery, "requireRunArchiveAssetCheckpoint").mockImplementationOnce(
      async (...args) => {
        const result = await verify(...args);
        await db.run(
          sql`UPDATE ${sql.raw(tables[name])} SET local_descriptor=${JSON.stringify({ ...checkpoints().local, sha256: "b".repeat(64) })}`,
        );
        return result;
      },
    );
    await expect(save()).rejects.toThrow("binding changed");
    expect(existsSync(directory())).toBe(false);
  },
);
