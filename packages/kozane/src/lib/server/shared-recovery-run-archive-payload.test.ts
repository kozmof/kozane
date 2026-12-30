import {
  root,
  db,
  local,
  shared,
  executions,
  originalArchive,
  archive,
  originals,
  identity,
  factory,
  reference,
  directory,
  published,
  temporary,
  sourceNames,
  sourcePath,
  sourceTemporary,
  bytes,
  options,
  save,
  load,
  inspect,
  catalog,
  clone,
  replaceRunArchive,
} from "../../test-utils/shared-recovery-run-archive-payload.js";
import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  withTx,
  withReadTx,
  createDatabaseAdapter,
  type DatabaseHandle,
} from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import * as recovery from "@kozane/core/recovery";
import { openDb } from "../../db/client.js";
import {
  saveRegisteredSharedRecoveryRunArchivePayload,
  loadRegisteredSharedRecoveryRunArchivePayload,
} from "./shared-recovery-run-archive-payload.js";
it("publishes independent broader runs after all six expectations commit and preserves source bytes", async () => {
  const before = await catalog(),
    sourceBytes = await Promise.all(sourceNames.map((source) => fs.readFile(sourcePath(source))));
  const link = fs.link;
  vi.spyOn(fs, "link").mockImplementationOnce(async (from, to) => {
    const reader = new DatabaseSync(join(root, "db.sqlite"), { readOnly: true });
    try {
      for (const [table, descriptor] of [
        ["local_recovery_run_archives", archive.checkpoint],
        ["local_recovery_action_archives", originalArchive.checkpoint],
        ["local_recovery_actions", originals.checkpoint],
        ["local_recovery_executions", executions.checkpoint],
        ["local_recovery_shared_history", shared.checkpoint],
        ["local_recovery_checkpoint", local.checkpoint],
      ] as const)
        expect(reader.prepare(`SELECT descriptor FROM ${table}`).get()?.descriptor).toBe(
          JSON.stringify(descriptor),
        );
    } finally {
      reader.close();
    }
    expect(await fs.readFile(String(from))).toEqual(bytes());
    expect(existsSync(String(to))).toBe(false);
    return link(from, to);
  });
  expect(await save()).toEqual({
    path: published(),
    binding: { checkpoint: archive.checkpoint, localCheckpoint: local.checkpoint },
    changed: true,
  });
  expect(await fs.readFile(published())).toEqual(bytes());
  expect(existsSync(temporary())).toBe(false);
  if (process.platform !== "win32") expect((await fs.stat(published())).mode & 0o777).toBe(0o600);
  const stat = await fs.stat(published(), { bigint: true });
  expect((await save()).changed).toBe(false);
  expect(await fs.stat(published(), { bigint: true })).toMatchObject({
    ino: stat.ino,
    mtimeNs: stat.mtimeNs,
  });
  expect(await Promise.all(sourceNames.map((source) => fs.readFile(sourcePath(source))))).toEqual(
    sourceBytes,
  );
  expect(await catalog()).toEqual(before);
  expect(existsSync(join(root, ".kozane", "assets"))).toBe(false);
});

it("reopens independent contexts, nested and skipped executions and exact selected runs without writes or live installation", async () => {
  await save();
  const before = await catalog(),
    reopened = await openDb(`file:${join(root, "db.sqlite")}`),
    targets: Awaited<ReturnType<typeof factory>>[] = [];
  const mkdir = vi.spyOn(fs, "mkdir"),
    link = vi.spyOn(fs, "link"),
    unlink = vi.spyOn(fs, "unlink"),
    open = vi.spyOn(fs, "open");
  try {
    const result = await loadRegisteredSharedRecoveryRunArchivePayload({
      ...options(),
      db: reopened.db,
      createValidationDatabase: async () => {
        const target = await factory();
        targets.push(target);
        return target;
      },
    });
    expect(result).toEqual({
      payload: archive.payload,
      binding: { checkpoint: archive.checkpoint, localCheckpoint: local.checkpoint },
    });
    expect(result.payload.effectSets.map((s) => s.id)).toEqual([
      "origin",
      "empty",
      "detached-origin",
      "superseded",
      "detached-rebase",
      "edit",
      "detached-authoritative",
    ]);
    const origin = result.payload.effectSets[2].executions.effectSets[0],
      rebased = result.payload.effectSets[4].executions.effectSets[0];
    expect(origin.executions.map((a) => a.id)).toEqual([
      "detached",
      "detached-child",
      "detached-grand",
      "detached-skipped",
    ]);
    expect(origin.invocation.contractVersion).toBe(77);
    expect(origin.invocation.input).toHaveProperty("text", '\ufeff{"exact":true}\0🪁');
    expect(origin.executions[1].input).toEqual({ ref: reference(18) });
    expect(rebased.executions[1].input).toEqual({ ref: reference(23) });
    expect(result.payload.effectSets[5].executions.effectSets[0]).toEqual(
      executions.payload.effectSets[0],
    );
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.payload.effectSets[2].history.history.baseline.projection)).toBe(
      true,
    );
  } finally {
    reopened.close();
  }
  // Twelve saved-source checks and both endpoints of seven independent runs.
  expect(targets).toHaveLength(26);
  for (const target of targets) {
    expect(await target.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
    expect(await target.values(sql`SELECT 1 FROM taskspace_local`)).toEqual([]);
  }
  expect(mkdir).not.toHaveBeenCalled();
  expect(link).not.toHaveBeenCalled();
  expect(unlink).not.toHaveBeenCalled();
  expect(
    open.mock.calls.every(
      (call) =>
        typeof call[1] === "number" && (call[1] & (constants.O_WRONLY | constants.O_RDWR)) === 0,
    ),
  ).toBe(true);
  expect(await db.values(sql`SELECT 1 FROM namespace`)).toEqual([]);
  expect(await catalog()).toEqual(before);
});

it("inspects orphaned evidence without creating paths or authorizing loading", async () => {
  const mkdir = vi.spyOn(fs, "mkdir");
  expect(await inspect()).toMatchObject({ published: "absent", temporary: "absent" });
  expect(mkdir).not.toHaveBeenCalled();
  await save();
  await db.run(sql`DELETE FROM local_recovery_actions`);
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
] as const)("enforces independent %s before file reads or SQL allocation", async (field) => {
  await save();
  const input = options();
  input[field]--;
  const open = vi.spyOn(fs, "open"),
    create = vi.fn(factory);
  await expect(
    loadRegisteredSharedRecoveryRunArchivePayload({
      ...input,
      createValidationDatabase: create,
    }),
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
    ])
      await expect(
        loadRegisteredSharedRecoveryRunArchivePayload({
          ...options(),
          [field]: limit,
          createValidationDatabase: create,
        }),
      ).rejects.toThrow("positive safe integer");
    expect(open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  },
);
it("requires full host identity before file reads", async () => {
  await save();
  const open = vi.spyOn(fs, "open"),
    create = vi.fn(factory);
  for (const field of ["workspaceId", "deviceId", "epochId", "checkpointId", "schemaId"] as const)
    await expect(
      loadRegisteredSharedRecoveryRunArchivePayload({
        ...options(),
        expected: { ...identity, [field]: field === "schemaId" ? migrations.at(-2)!.id : "other" },
        createValidationDatabase: create,
      }),
    ).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});
it.each([
  "local_recovery_run_archives",
  "local_recovery_action_archives",
  "local_recovery_actions",
  "local_recovery_executions",
  "local_recovery_shared_history",
  "local_recovery_checkpoint",
])("requires %s before opening payloads", async (table) => {
  await save();
  await db.run(sql.raw(`DELETE FROM ${table}`));
  const open = vi.spyOn(fs, "open"),
    create = vi.fn(factory);
  await expect(
    loadRegisteredSharedRecoveryRunArchivePayload({
      ...options(),
      createValidationDatabase: create,
    }),
  ).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});
it.each([
  "source",
  "truncation",
  "inventory",
  "input",
  "current-original",
  "unused-binding",
  "sequence",
  "provenance",
])("refuses changed archive %s before source SQL allocation", async (change) => {
  const input = clone(archive.payload);
  const run = input.effectSets[4];
  if (change === "source") input.checkpoint.sha256 = "b".repeat(64);
  if (change === "truncation") {
    input.effectSets = input.effectSets.filter((s: { rootId: string }) => s.rootId !== "detached");
    input.selection.effectSets = input.selection.effectSets.filter(
      (s: { rootId: string }) => s.rootId !== "detached",
    );
  }
  if (change === "inventory") input.selection.effectSets.pop();
  if (change === "input") run.executions.effectSets[0].executions[1].input.ref = reference(40);
  if (change === "current-original")
    input.effectSets[5].executions.effectSets[0].executions[1].input.ref = reference(40);
  if (change === "unused-binding") run.executions.effectSets[0].generated.unused.value = "changed";
  if (change === "sequence") run.executions.effectSets[0].executions[1].executionOrd = 2;
  if (change === "provenance") {
    run.source = "authoritative";
    input.selection.effectSets[4].source = "authoritative";
  }
  const create = vi.fn(factory);
  await expect(
    saveRegisteredSharedRecoveryRunArchivePayload({
      ...options(),
      input,
      createValidationDatabase: create,
    }),
  ).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
  expect(existsSync(directory())).toBe(false);
});

it.each(sourceNames)(
  "requires the saved %s source and preserves its temporary evidence",
  async (source) => {
    await fs.rename(sourcePath(source), sourceTemporary(source));
    const before = await fs.readFile(sourceTemporary(source));
    await expect(save()).rejects.toThrow();
    expect(existsSync(directory())).toBe(false);
    expect(await fs.readFile(sourceTemporary(source))).toEqual(before);
  },
);

it.each(["save", "load"])(
  "owns the payload, identity, path and limits during %s callbacks",
  async (mode) => {
    if (mode === "load") await save();
    const input = { ...options(), input: clone(archive.payload), expected: { ...identity } };
    input.createValidationDatabase = async () => {
      input.input.effectSets.length = 0;
      input.expected.deviceId = "changed";
      input.root = join(root, "elsewhere");
      input.localMaxBytes = 0;
      input.sharedMaxBytes = 0;
      input.executionMaxBytes = 0;
      input.actionMaxBytes = 0;
      input.actionArchiveMaxBytes = 0;
      input.maxBytes = 0;
      return factory();
    };
    if (mode === "save") await saveRegisteredSharedRecoveryRunArchivePayload(input);
    else
      expect((await loadRegisteredSharedRecoveryRunArchivePayload(input)).payload).toEqual(
        archive.payload,
      );
    expect(await fs.readFile(published())).toEqual(bytes());
  },
);
it.each(["save", "load"])(
  "preserves prior evidence after the final %s commit fails",
  async (mode) => {
    if (mode === "load") await save();
    let ready = false;
    const validate = recovery.validateSharedRecoveryRunArchive;
    vi.spyOn(recovery, "validateSharedRecoveryRunArchive").mockImplementationOnce(
      async (...args) => {
        const result = await validate(...args);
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
        ? saveRegisteredSharedRecoveryRunArchivePayload({
            ...options(),
            input: archive.payload,
            db: wrapped,
          })
        : loadRegisteredSharedRecoveryRunArchivePayload({ ...options(), db: wrapped }),
    ).rejects.toThrow();
    expect(ready).toBe(true);
    expect(await inspect()).toMatchObject({ published: "matching-content", temporary: "absent" });
    expect(await catalog()).toEqual(before);
    expect((await save()).changed).toBe(false);
  },
);

it("refuses coherent replacement of all six bindings after archive verification", async () => {
  const validate = recovery.validateSharedRecoveryRunArchive;
  vi.spyOn(recovery, "validateSharedRecoveryRunArchive").mockImplementationOnce(async (...args) => {
    const result = await validate(...args),
      nextLocal = { ...local.checkpoint, sha256: "b".repeat(64) },
      nextShared = { ...shared.checkpoint, sha256: "c".repeat(64) },
      nextExecution = {
        ...executions.checkpoint,
        checkpoint: nextShared,
        sha256: "d".repeat(64),
      },
      nextOriginal = { ...originals.checkpoint, checkpoint: nextExecution },
      nextOriginalArchive = { ...originalArchive.checkpoint, checkpoint: nextOriginal },
      nextArchive = { ...archive.checkpoint, checkpoint: nextOriginalArchive };
    await withTx(db, async (tx) => {
      await tx.run(
        sql`UPDATE local_recovery_checkpoint SET descriptor=${JSON.stringify(nextLocal)}`,
      );
      for (const [table, descriptor] of [
        ["local_recovery_shared_history", nextShared],
        ["local_recovery_executions", nextExecution],
        ["local_recovery_actions", nextOriginal],
        ["local_recovery_action_archives", nextOriginalArchive],
        ["local_recovery_run_archives", nextArchive],
      ] as const)
        await tx.run(
          sql`UPDATE ${sql.raw(table)} SET descriptor=${JSON.stringify(descriptor)},local_descriptor=${JSON.stringify(nextLocal)}`,
        );
    });
    return result;
  });
  await expect(save()).rejects.toThrow("binding changed");
  expect(existsSync(directory())).toBe(false);
});

it("saves and reopens a detached child input larger than the verification buffer", async () => {
  const records = clone(archive.payload.effectSets);
  records[4].executions.effectSets[0].executions[1].input.text = "🪁".repeat(20000);
  await replaceRunArchive(records);
  await db.run(
    sql`UPDATE local_recovery_run_archives SET descriptor=${JSON.stringify(archive.checkpoint)}`,
  );
  expect(archive.checkpoint.byteLength).toBeGreaterThan(65536);
  expect((await save()).changed).toBe(true);
  expect((await load()).payload).toEqual(archive.payload);
});

it("serializes all six catalog removals across archive publication", async () => {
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
    for (const table of [
      "local_recovery_run_archives",
      "local_recovery_action_archives",
      "local_recovery_actions",
      "local_recovery_executions",
      "local_recovery_shared_history",
      "local_recovery_checkpoint",
    ]) {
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
