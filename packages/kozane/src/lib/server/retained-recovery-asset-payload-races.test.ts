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
  replaceAssets,
} from "../../test-utils/retained-recovery-asset-payload.js";
import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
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
  saveRegisteredRetainedRecoveryAssetPayload,
  loadRegisteredRetainedRecoveryAssetPayload,
} from "./retained-recovery-asset-payload.js";
it.each(["assets", "retained", "current", "originals", "executions", "shared", "local"] as const)(
  "rechecks %s changes after all source validation",
  async (name) => {
    await save();
    const verify = recovery.requireRetainedRecoveryAssetCheckpoint;
    vi.spyOn(recovery, "requireRetainedRecoveryAssetCheckpoint").mockImplementationOnce(
      async (...args) => {
        const result = await verify(...args);
        await db.run(
          sql`UPDATE ${sql.raw(tables[name])} SET descriptor=${JSON.stringify({ ...checkpoints()[name], sha256: "b".repeat(64) })}`,
        );
        return result;
      },
    );
    await expect(load()).rejects.toThrow("binding changed");
    expect(await fs.readFile(published())).toEqual(bytes());
  },
);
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
    const verify = recovery.requireRetainedRecoveryAssetCheckpoint;
    vi.spyOn(recovery, "requireRetainedRecoveryAssetCheckpoint").mockImplementationOnce(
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
it.each(sourceNames)("refuses new %s temporary evidence after validation", async (name) => {
  await save();
  const verify = recovery.requireRetainedRecoveryAssetCheckpoint;
  vi.spyOn(recovery, "requireRetainedRecoveryAssetCheckpoint").mockImplementationOnce(
    async (...args) => {
      const result = await verify(...args);
      await fs.writeFile(sourceTemporary(name), "partial");
      return result;
    },
  );
  await expect(load()).rejects.toThrow("needs review");
  expect(await fs.readFile(sourceTemporary(name), "utf8")).toBe("partial");
});
it("refuses coherent replacement of all seven original catalog bindings", async () => {
  const verify = recovery.requireRetainedRecoveryAssetCheckpoint;
  vi.spyOn(recovery, "requireRetainedRecoveryAssetCheckpoint").mockImplementationOnce(
    async (...args) => {
      const result = await verify(...args),
        old = checkpoints(),
        local = { ...old.local, sha256: "b".repeat(64) },
        shared = { ...old.shared, sha256: "c".repeat(64) },
        executions = { ...old.executions, checkpoint: shared },
        originals = { ...old.originals, checkpoint: executions },
        retained = { ...old.retained, checkpoint: originals },
        current = { ...old.current, binding: { checkpoint: shared, localCheckpoint: local } },
        next = {
          ...old.assets,
          binding: { checkpoint: retained, localCheckpoint: local },
          assetCheckpoint: current,
        };
      await withTx(db, async (tx) => {
        await tx.run(sql`UPDATE local_recovery_checkpoint SET descriptor=${JSON.stringify(local)}`);
        for (const [table, cp] of [
          [tables.shared, shared],
          [tables.executions, executions],
          [tables.originals, originals],
          [tables.retained, retained],
        ] as const)
          await tx.run(
            sql`UPDATE ${sql.raw(table)} SET descriptor=${JSON.stringify(cp)},local_descriptor=${JSON.stringify(local)}`,
          );
        await tx.run(sql`UPDATE local_recovery_assets SET descriptor=${JSON.stringify(current)}`);
        await tx.run(
          sql`UPDATE local_recovery_retained_assets SET descriptor=${JSON.stringify(next)}`,
        );
      });
      return result;
    },
  );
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
      input.retainedMaxBytes = 0;
      input.assetMaxBytes = 0;
      input.maxBytes = 0;
      return factory();
    };
    if (mode === "save") await saveRegisteredRetainedRecoveryAssetPayload(input);
    else
      expect((await loadRegisteredRetainedRecoveryAssetPayload(input)).payload).toEqual(
        assets.payload,
      );
    expect(await fs.readFile(published())).toEqual(bytes());
  },
);
it.each(["save", "load"])(
  "preserves published evidence after the final %s commit fails",
  async (mode) => {
    if (mode === "load") await save();
    let ready = false;
    const verify = recovery.requireRetainedRecoveryAssetCheckpoint;
    vi.spyOn(recovery, "requireRetainedRecoveryAssetCheckpoint").mockImplementationOnce(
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
        ? saveRegisteredRetainedRecoveryAssetPayload({
            ...options(),
            input: assets.payload,
            db: wrapped,
          })
        : loadRegisteredRetainedRecoveryAssetPayload({ ...options(), db: wrapped }),
    ).rejects.toThrow();
    expect(ready).toBe(true);
    expect(await inspect()).toMatchObject({ published: "matching-content", temporary: "absent" });
    expect(await catalog()).toEqual(before);
    expect((await save()).changed).toBe(false);
  },
);
it("serializes all seven catalog removals across manifest publication", async () => {
  const other = await openDb(`file:${join(root, "db.sqlite")}`),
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
      await other.db.values(sql`PRAGMA busy_timeout=1`);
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
    const retained = clone(source.retainedHistory),
      set = retained.effectSets[2];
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
      set.executions.effectSets[0].effects.push({ ord: 2, actionId: "root", executionOrd: 0 });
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
    retained.selection.effectSets[2].effectCount = set.history.selection.effectSets[0].effectCount;
    const prepared = await recovery.describeSharedRecoveryRetainedHistory({
      checkpoint: retained.checkpoint,
      selection: retained.selection,
      effectSets: retained.effectSets,
      originals: source.originalActions,
      executions: source.executions,
      sharedHistory: source.sharedHistory,
    });
    source.retainedHistory = prepared.payload;
    source.binding.checkpoint = prepared.checkpoint;
    replaceAssets(await recovery.describeRetainedRecoveryAssets(source));
    await db.run(
      sql`UPDATE local_recovery_retained_history SET descriptor=${JSON.stringify(prepared.checkpoint)}`,
    );
    await db.run(
      sql`UPDATE local_recovery_retained_assets SET descriptor=${JSON.stringify(assets.checkpoint)}`,
    );
    await fs.writeFile(sourcePath("retained"), JSON.stringify(prepared.payload));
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
          ? saveRegisteredRetainedRecoveryAssetPayload({ ...input, input: assets.payload })
          : loadRegisteredRetainedRecoveryAssetPayload(input),
      ).rejects.toThrow();
      expect(targets).toHaveLength(defect === "before-affinity" ? 11 : 12);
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
  replaceAssets(await recovery.describeRetainedRecoveryAssets(source));
  await db.run(
    sql`UPDATE local_recovery_retained_assets SET descriptor=${JSON.stringify(assets.checkpoint)}`,
  );
  expect(assets.checkpoint.byteLength).toBeGreaterThan(65536);
  expect((await save()).changed).toBe(true);
  expect((await load()).payload).toEqual(assets.payload);
  expect(await fs.readFile(published())).toEqual(bytes());
});
