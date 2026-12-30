import {
  db,
  shared,
  executions,
  originalArchive,
  archive,
  originals,
  identity,
  factory,
  directory,
  published,
  sourceNames,
  sourcePath,
  sourceTemporary,
  bytes,
  options,
  save,
  load,
  catalog,
  clone,
  replaceRunArchive,
  prepareMismatchedProjection,
} from "../../test-utils/shared-recovery-run-archive-payload.js";
import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { sql } from "drizzle-orm";
import {
  withTx,
  withReadTx,
  createDatabaseAdapter,
  type DatabaseHandle,
} from "@kozane/core/database";
import * as recovery from "@kozane/core/recovery";
import { saveRegisteredLocalRecoveryPayload } from "./local-recovery-payload.js";
import * as sharedLoader from "./shared-recovery-payload.js";
import * as originalArchiveLoader from "./shared-recovery-action-archive-payload.js";
import * as actionLoader from "./shared-recovery-action-payload.js";
import * as executionLoader from "./shared-recovery-execution-payload.js";
import {
  saveRegisteredSharedRecoveryRunArchivePayload,
  loadRegisteredSharedRecoveryRunArchivePayload,
} from "./shared-recovery-run-archive-payload.js";
it.each(["save", "load"] as const)(
  "%s checks exact source SQL values even when all six canonical hashes match",
  async (operation) => {
    await prepareMismatchedProjection();
    // Inject coherent metadata and bytes that only actual SQL read-back can refuse.
    await db.run(
      sql`UPDATE local_recovery_shared_history SET descriptor=${JSON.stringify(shared.checkpoint)}`,
    );
    await db.run(
      sql`UPDATE local_recovery_executions SET descriptor=${JSON.stringify(executions.checkpoint)}`,
    );
    await db.run(
      sql`UPDATE local_recovery_actions SET descriptor=${JSON.stringify(originals.checkpoint)}`,
    );
    await db.run(
      sql`UPDATE local_recovery_run_archives SET descriptor=${JSON.stringify(archive.checkpoint)}`,
    );
    await db.run(
      sql`UPDATE local_recovery_action_archives SET descriptor=${JSON.stringify(originalArchive.checkpoint)}`,
    );
    await fs.writeFile(sourcePath("actionArchive"), JSON.stringify(originalArchive.payload));
    await fs.writeFile(sourcePath("actions"), JSON.stringify(originals.payload));
    await fs.writeFile(sourcePath("shared"), JSON.stringify(shared.payload));
    await fs.writeFile(sourcePath("executions"), JSON.stringify(executions.payload));
    if (operation === "load") {
      await fs.mkdir(directory());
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
      operation === "save"
        ? saveRegisteredSharedRecoveryRunArchivePayload({ ...input, input: archive.payload })
        : loadRegisteredSharedRecoveryRunArchivePayload(input),
    ).rejects.toThrow("differs from projection");
    expect(targets).toHaveLength(2);
    for (const target of targets) {
      expect(await target.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
      expect(await target.values(sql`SELECT 1 FROM warp`)).toEqual([]);
      expect(await target.values(sql`SELECT 1 FROM taskspace_local`)).toEqual([]);
    }
    if (operation === "load") expect(await fs.readFile(published())).toEqual(bytes());
    else expect(existsSync(directory())).toBe(false);
  },
);

it.each(["save", "load"] as const)("%s keeps an archive without selected actions", async (mode) => {
  const expected = { ...identity, checkpointId: "no-selected-actions" };
  const localOnly = await recovery.captureLocalRecoveryCheckpoint(db, expected, async () => ({
    baselineId: "baseline",
    effectSetIds: [],
  }));
  await recovery.rememberLocalRecoveryCheckpoint(db, localOnly.checkpoint);
  const history = await recovery.describeSharedRecoveryHistory(
    {
      baseline: { id: "baseline", projection: shared.payload.history.baseline.projection },
      effectSets: [],
    },
    expected,
    { baselineId: "baseline", effectSets: [] },
  );
  await recovery.rememberSharedRecoveryCheckpoint(db, history.checkpoint);
  const selected = await recovery.describeSharedRecoveryExecutions({
    checkpoint: history.checkpoint,
    sharedHistory: history.payload,
    selection: { baselineId: "baseline", effectSets: [] },
    effectSets: [],
  });
  await recovery.rememberSharedRecoveryExecutionCheckpoint(db, selected.checkpoint);
  const current = await recovery.describeSharedRecoveryActions({
    checkpoint: selected.checkpoint,
    executions: selected.payload,
    sharedHistory: history.payload,
    selection: { actionIds: [] },
    actions: [],
  });
  await recovery.rememberSharedRecoveryActionCheckpoint(db, current.checkpoint);
  const records = originalArchive.payload.actions.filter((a) => a.rootId === "detached");
  const broader = await recovery.describeSharedRecoveryActionArchive({
    checkpoint: current.checkpoint,
    originals: current.payload,
    executions: selected.payload,
    sharedHistory: history.payload,
    selection: { rootIds: ["detached"], actionIds: records.map((a) => a.id) },
    actions: records,
  });
  await recovery.rememberSharedRecoveryActionArchiveCheckpoint(db, broader.checkpoint);
  const sets = [];
  for (const set of archive.payload.effectSets.filter((s) => s.rootId === "detached")) {
    const rows = await recovery.describeSharedRecoveryHistory(
      set.history.history,
      expected,
      set.history.selection,
    );
    const run = await recovery.describeSharedRecoveryExecutions({
      checkpoint: rows.checkpoint,
      sharedHistory: rows.payload,
      selection: set.executions.selection,
      effectSets: set.executions.effectSets,
    });
    sets.push({ ...set, history: rows.payload, executions: run.payload });
  }
  const runs = await recovery.describeSharedRecoveryRunArchive({
    checkpoint: broader.checkpoint,
    actionArchive: broader.payload,
    originals: current.payload,
    executions: selected.payload,
    sharedHistory: history.payload,
    selection: {
      effectSets: archive.payload.selection.effectSets.filter((s) => s.rootId === "detached"),
    },
    effectSets: sets,
  });
  await recovery.rememberSharedRecoveryRunArchiveCheckpoint(db, runs.checkpoint);
  const input = {
    ...options(),
    expected,
    localMaxBytes: localOnly.checkpoint.byteLength,
    sharedMaxBytes: history.checkpoint.byteLength,
    executionMaxBytes: selected.checkpoint.byteLength,
    actionMaxBytes: current.checkpoint.byteLength,
    actionArchiveMaxBytes: broader.checkpoint.byteLength,
    maxBytes: runs.checkpoint.byteLength,
  };
  await saveRegisteredLocalRecoveryPayload({ ...input, input: localOnly.snapshot });
  await sharedLoader.saveRegisteredSharedRecoveryPayload({ ...input, input: history.payload });
  await executionLoader.saveRegisteredSharedRecoveryExecutionPayload({
    ...input,
    input: selected.payload,
  });
  await actionLoader.saveRegisteredSharedRecoveryActionPayload({
    ...input,
    input: current.payload,
  });
  await originalArchiveLoader.saveRegisteredSharedRecoveryActionArchivePayload({
    ...input,
    input: broader.payload,
  });
  const create = vi.fn(factory);
  const saved = await saveRegisteredSharedRecoveryRunArchivePayload({
    ...input,
    input: runs.payload,
    createValidationDatabase: create,
  });
  expect(create).toHaveBeenCalledTimes(19);
  expect(saved.changed).toBe(true);
  if (mode === "load")
    expect((await loadRegisteredSharedRecoveryRunArchivePayload(input)).payload).toEqual(
      runs.payload,
    );
  expect(await db.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
});

it.each(
  (["save", "load"] as const).flatMap((mode) =>
    [
      "local_recovery_run_archives",
      "local_recovery_action_archives",
      "local_recovery_actions",
      "local_recovery_executions",
      "local_recovery_shared_history",
      "local_recovery_checkpoint",
    ].map((table) => ({ mode, table })),
  ),
)("$mode rechecks $table after run validation", async ({ mode, table }) => {
  if (mode === "load") await save();
  const verify = recovery.validateSharedRecoveryRunArchive;
  vi.spyOn(recovery, "validateSharedRecoveryRunArchive").mockImplementationOnce(async (...args) => {
    const result = await verify(...args);
    await db.run(sql.raw(`DELETE FROM ${table}`));
    return result;
  });
  await expect(mode === "save" ? save() : load()).rejects.toThrow();
  if (mode === "save") expect(existsSync(directory())).toBe(false);
  else expect(await fs.readFile(published())).toEqual(bytes());
});

it.each(
  (["save", "load"] as const).flatMap((mode) =>
    sourceNames.flatMap((source) =>
      ["changed", "temporary"].map((state) => ({ mode, source, state })),
    ),
  ),
)(
  "$mode rechecks $source $state evidence after run validation",
  async ({ mode, source, state }) => {
    if (mode === "load") await save();
    const verify = recovery.validateSharedRecoveryRunArchive;
    vi.spyOn(recovery, "validateSharedRecoveryRunArchive").mockImplementationOnce(
      async (...args) => {
        const result = await verify(...args);
        await fs.writeFile(
          state === "changed" ? sourcePath(source) : sourceTemporary(source),
          "changed",
        );
        return result;
      },
    );
    await expect(mode === "save" ? save() : load()).rejects.toThrow();
    if (mode === "save") expect(existsSync(directory())).toBe(false);
    else expect(await fs.readFile(published())).toEqual(bytes());
  },
);
async function changeRun(index: number, change: (set: any) => void) {
  const sets = clone(archive.payload.effectSets),
    set = sets[index];
  change(set);
  const history = await recovery.describeSharedRecoveryHistory(
    set.history.history,
    identity,
    set.history.selection,
  );
  set.history = history.payload;
  const executions = await recovery.describeSharedRecoveryExecutions({
    checkpoint: history.checkpoint,
    sharedHistory: history.payload,
    selection: set.executions.selection,
    effectSets: set.executions.effectSets,
  });
  set.executions = executions.payload;
  await replaceRunArchive(sets);
  await db.run(
    sql`UPDATE local_recovery_run_archives SET descriptor=${JSON.stringify(archive.checkpoint)}`,
  );
}
it.each(
  (["save", "load"] as const).flatMap((mode) =>
    ["before-affinity", "after-foreign-key"].map((defect) => ({ mode, defect })),
  ),
)("$mode checks detached $defect states even when all hashes match", async ({ mode, defect }) => {
  await changeRun(4, (set) => {
    const warp = {
      id: ["text", "w"],
      namespace_id: ["text", defect === "before-affinity" ? "n" : "missing"],
      pos_x: ["integer", "0"],
      pos_y: defect === "before-affinity" ? ["real", "3ff0000000000000"] : ["integer", "0"],
    };
    if (defect === "before-affinity")
      set.history.history.baseline.projection.tables
        .find((t: { name: string }) => t.name === "warp")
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
  });
  if (mode === "load") {
    await fs.mkdir(directory());
    await fs.writeFile(published(), bytes());
  }
  const targets: Awaited<ReturnType<typeof factory>>[] = [];
  const input = {
    ...options(),
    createValidationDatabase: async () => {
      const db = await factory();
      targets.push(db);
      return db;
    },
  };
  await expect(
    mode === "save"
      ? saveRegisteredSharedRecoveryRunArchivePayload({ ...input, input: archive.payload })
      : loadRegisteredSharedRecoveryRunArchivePayload(input),
  ).rejects.toThrow();
  expect(targets).toHaveLength(defect === "before-affinity" ? 21 : 22);
  for (const db of targets) {
    expect(await db.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
    expect(await db.values(sql`SELECT 1 FROM warp`)).toEqual([]);
    expect(await db.values(sql`SELECT 1 FROM taskspace_local`)).toEqual([]);
  }
  if (mode === "save") expect(existsSync(directory())).toBe(false);
  else expect(await fs.readFile(published())).toEqual(bytes());
});
it.each(["save", "load"] as const)(
  "%s refuses an endpoint validation commit failure and preserves evidence",
  async (mode) => {
    if (mode === "load") await save();
    let calls = 0;
    const before = await catalog(),
      targets: Awaited<ReturnType<typeof factory>>[] = [];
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
              await work(tx);
              throw Error("Endpoint commit failed");
            }),
        });
      },
    };
    await expect(
      mode === "save"
        ? saveRegisteredSharedRecoveryRunArchivePayload({ ...input, input: archive.payload })
        : loadRegisteredSharedRecoveryRunArchivePayload(input),
    ).rejects.toThrow("Endpoint commit failed");
    expect(calls).toBe(13);
    expect(await catalog()).toEqual(before);
    for (const db of targets) expect(await db.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
    if (mode === "save") expect(existsSync(directory())).toBe(false);
    else expect(await fs.readFile(published())).toEqual(bytes());
  },
);
