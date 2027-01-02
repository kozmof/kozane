import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
  type DB,
} from "../../../../core/src/database.js";
import {
  captureActionHistoryArchives,
  requireSharedRecoveryActionArchiveCheckpoint,
  requireSharedRecoveryRunArchiveCheckpoint,
  validateSharedRecoveryRunArchive,
} from "../../../../core/src/recovery.js";
import {
  actionHistoryArchivesFixture as fixture,
  historyArchiveBaseline,
} from "../../test-utils/action-history-archives.js";
import {
  captureHistoryWriterState as state,
  originHistoryWriterFixture,
} from "../../test-utils/action-history-writer.js";
import { createTestDB } from "../../test-utils/db.js";
import { migrations } from "@kozane/core/migrations";
import { readActionHistoryRoot } from "../../../../core/src/actions/history-reader.js";

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function sources(captured: Awaited<ReturnType<typeof captureActionHistoryArchives>>) {
  return {
    originals: captured.actions.payload,
    executions: captured.executions.payload,
    sharedHistory: captured.shared.payload,
    actionArchive: captured.actionArchive.payload,
  };
}
it("captures current, skipped and unselected originals with all requested independent runs without writes", async () => {
  const f = await fixture(),
    before = await state(f.db),
    captured = await captureActionHistoryArchives(f.db, f.identity, f.read);
  expect(captured.actions.payload.actions.map((a) => a.rootId)).toEqual([
    "run-1",
    "run-1",
    "run-1",
  ]);
  expect(captured.actionArchive.payload.selection.rootIds).toEqual(["run-1", "run-2"]);
  expect(captured.actionArchive.payload.actions.map((a) => a.seq)).toEqual([
    "9007199254740993",
    "9007199254740994",
    "9007199254740995",
    "9007199254740996",
    "9007199254740997",
  ]);
  expect(captured.actionArchive.payload.actions[0].deviceId).toBe("device");
  expect(captured.runArchive.payload.effectSets.map((s) => [s.id, s.source])).toEqual([
    ["run-4-set", "authoritative"],
    ["run-2-set", "origin"],
    ["run-1-set", "origin"],
    ["run-3-set", "rebase"],
  ]);
  expect(
    captured.runArchive.payload.effectSets.map((s) => s.executions.effectSets[0].executions.length),
  ).toEqual([2, 2, 3, 2]);
  expect(
    captured.runArchive.payload.effectSets[1].history.history.effectSets[0].effects,
  ).toHaveLength(0);
  expect(captured.actionArchive.payload.actions[2].input).toEqual({ name: "Child" });
  expect(
    captured.runArchive.payload.effectSets[3].executions.effectSets[0].executions[1].input,
  ).toEqual({ name: "Changed 🪁" });
  await requireSharedRecoveryActionArchiveCheckpoint(
    captured.actionArchive.payload,
    captured.actionArchive.checkpoint,
    f.identity,
    sources(captured),
  );
  await requireSharedRecoveryRunArchiveCheckpoint(
    captured.runArchive.payload,
    captured.runArchive.checkpoint,
    f.identity,
    sources(captured),
  );
  expect(
    await validateSharedRecoveryRunArchive(
      async () => (await createTestDB()) as unknown as DB,
      captured.runArchive.payload,
      captured.runArchive.checkpoint,
      f.identity,
      sources(captured),
    ),
  ).toEqual(captured.runArchive.payload);
  expect(await state(f.db)).toEqual(before);
  expect(Object.isFrozen(captured.runArchive.payload.effectSets)).toBe(true);
});
it("keeps nonempty archives when the current checkpoint selects only the live baseline", async () => {
  const f = await fixture(),
    baseline = await historyArchiveBaseline(f.db, "current-only");
  const captured = await captureActionHistoryArchives(f.db, f.identity, async (tx) => ({
    ...(await f.read(tx)),
    checkpoint: { baseline, effectSets: [] },
  }));
  expect(captured.actions.payload.actions).toHaveLength(0);
  expect(captured.executions.payload.effectSets).toHaveLength(0);
  expect(captured.actionArchive.payload.actions).toHaveLength(5);
  expect(captured.runArchive.payload.effectSets).toHaveLength(4);
});
it("checks selected before-states in materialization order independently of archive order", async () => {
  const f = await fixture(),
    before = await state(f.db);
  const captured = await captureActionHistoryArchives(f.db, f.identity, async (tx) => {
    const selected = await f.read(tx);
    const applied = ["run-1-set", "run-3-set"].map(
      (id) => selected.runs.find((run) => run.id === id)!,
    );
    return {
      ...selected,
      checkpoint: {
        baseline: applied[0].baseline,
        effectSets: applied.map(({ id, rootId, effectCount, executionCount }) => ({
          id,
          rootId,
          effectCount,
          executionCount,
        })),
      },
    };
  });
  expect(captured.executions.payload.effectSets.map((set) => set.id)).toEqual([
    "run-1-set",
    "run-3-set",
  ]);
  expect(captured.runArchive.payload.effectSets.map((set) => set.id)).toEqual([
    "run-4-set",
    "run-2-set",
    "run-1-set",
    "run-3-set",
  ]);
  expect(await state(f.db)).toEqual(before);
});

it("refuses selected effects against matching but incorrect before-states before hashing", async () => {
  const f = await fixture(),
    before = await state(f.db),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  await expect(
    captureActionHistoryArchives(f.db, f.identity, async (tx) => {
      const selected = structuredClone(await f.read(tx));
      const current = selected.runs.find((run) => run.id === selected.checkpoint.effectSets[0].id)!;
      const initial = selected.checkpoint.baseline;
      const baseline = {
        ...initial,
        projection: {
          ...initial.projection,
          tables: initial.projection.tables.map((table) =>
            table.name !== "namespace"
              ? table
              : {
                  ...table,
                  rows: table.rows.map((row, index) =>
                    index
                      ? row
                      : {
                          ...row,
                          name: ["text", "Incorrect prior state"] as const,
                        },
                  ),
                },
          ),
        },
      };
      return {
        ...selected,
        checkpoint: { ...selected.checkpoint, baseline },
        runs: selected.runs.map((run) => (run.id === current.id ? { ...run, baseline } : run)),
      };
    }),
  ).rejects.toThrow("Before image mismatch");
  expect(digest).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});
it("exports the host's run inventory while retaining complete originals for each declared root", async () => {
  const f = await fixture();
  const captured = await captureActionHistoryArchives(f.db, f.identity, async (tx) => {
    const selected = await f.read(tx);
    return { ...selected, runs: selected.runs.slice(0, 1) };
  });
  expect(captured.actionArchive.payload.actions).toHaveLength(5);
  expect(captured.runArchive.payload.effectSets.map((set) => set.id)).toEqual(["run-4-set"]);
});
it("captures a completely empty archive with a verified current baseline", async () => {
  const f = await originHistoryWriterFixture(),
    baseline = await historyArchiveBaseline(f.db, "empty");
  const captured = await captureActionHistoryArchives(
    f.db,
    {
      workspaceId: "w",
      deviceId: "d",
      epochId: "epoch",
      checkpointId: "c",
      schemaId: migrations.at(-1)!.id,
    },
    async () => ({
      checkpoint: { baseline, effectSets: [] },
      originals: { rootIds: [], actionIds: [] },
      runs: [],
    }),
  );
  expect(captured.actionArchive.payload.actions).toEqual([]);
  expect(captured.runArchive.payload.effectSets).toEqual([]);
});
it("owns trusted selections and baselines before canonical reads and all hashing", async () => {
  const f = await fixture();
  let selected: any;
  const digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  let changed = false;
  vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (algorithm, bytes) => {
    if (!changed) {
      changed = true;
      selected.originals.actionIds.length = 0;
      selected.runs[0].baseline.projection.tables.length = 0;
      selected.checkpoint.effectSets.length = 0;
    }
    return digest(algorithm, bytes);
  });
  const captured = await captureActionHistoryArchives(
    f.db,
    f.identity,
    async (tx) => (selected = structuredClone(await f.read(tx))),
  );
  expect(changed).toBe(true);
  expect(captured.runArchive.payload.effectSets).toHaveLength(4);
  expect(captured.actionArchive.payload.actions).toHaveLength(5);
  expect(captured.shared.payload.history.effectSets).toHaveLength(1);
});
it("owns the callback result before the next asynchronous SQL read", async () => {
  const f = await fixture();
  let borrowed: any;
  let changed = false;
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) =>
      withReadTx(f.db, (tx) =>
        work(
          new Proxy({} as typeof tx, {
            get(_target, key) {
              if (key === "values")
                return (...args: Parameters<typeof tx.values>) => {
                  if (borrowed && !changed) {
                    changed = true;
                    borrowed.runs[0].baseline.projection.tables.length = 0;
                    borrowed.originals.actionIds.length = 0;
                  }
                  return tx.values(...args);
                };
              return Reflect.get(tx, key);
            },
          }) as unknown as DatabaseHandle,
        ),
      ),
    write: (work) => withTx(f.db, work),
  });
  const captured = await captureActionHistoryArchives(
    db,
    f.identity,
    async (tx) => (borrowed = structuredClone(await f.read(tx))),
  );
  expect(changed).toBe(true);
  expect(captured.actionArchive.payload.actions).toHaveLength(5);
  expect(captured.runArchive.payload.effectSets).toHaveLength(4);
});
const invalid: [string, (selection: any) => void][] = [
  ["missing original", (s) => s.originals.actionIds.pop()],
  ["extra original", (s) => s.originals.actionIds.push("absent")],
  ["reordered originals", (s) => s.originals.actionIds.reverse()],
  ["duplicate root", (s) => s.originals.rootIds.push("run-1")],
  [
    "missing root",
    (s) => {
      s.originals.rootIds[1] = "absent";
      s.originals.actionIds.push("absent");
    },
  ],
  ["reordered roots", (s) => s.originals.rootIds.reverse()],
  ["omitted selected run", (s) => s.runs.shift()],
  ["duplicate run", (s) => s.runs.push(s.runs[0])],
  ["missing run", (s) => (s.runs[1].id = "absent")],
  ["wrong run root", (s) => (s.runs[1].rootId = "run-1")],
  ["changed provenance", (s) => (s.runs[2].source = "rebase")],
  ["wrong effect count", (s) => s.runs[2].effectCount++],
  ["wrong execution count", (s) => s.runs[1].executionCount++],
  [
    "wrong archived before image",
    (s) =>
      (s.runs[2].baseline.projection.tables.find((t: any) => t.name === "namespace").rows[0].name =
        ["text", "Changed"]),
  ],
  [
    "wrong selected before state",
    (s) =>
      (s.runs[0].baseline.projection.tables.find((t: any) => t.name === "card").rows[0].content = [
        "text",
        "Changed",
      ]),
  ],
  ["unknown field", (s) => (s.extra = true)],
];
it.each(invalid)("refuses %s before hashing and preserves the source", async (_name, change) => {
  const f = await fixture(),
    before = await state(f.db),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  await expect(
    captureActionHistoryArchives(f.db, f.identity, async (tx) => {
      const selected = structuredClone(await f.read(tx));
      change(selected);
      return selected;
    }),
  ).rejects.toThrow();
  expect(digest).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});
it("refuses accessor selection fields without invoking them", async () => {
  const f = await fixture(),
    getter = vi.fn();
  await expect(
    captureActionHistoryArchives(f.db, f.identity, async (tx) => {
      const selected = await f.read(tx);
      return Object.defineProperty({ ...selected }, "runs", { get: getter, enumerable: true });
    }),
  ).rejects.toThrow("plain data");
  expect(getter).not.toHaveBeenCalled();
});
it("refuses a foreign epoch before hashing", async () => {
  const f = await fixture(),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  await expect(
    captureActionHistoryArchives(f.db, { ...f.identity, epochId: "foreign" }, f.read),
  ).rejects.toThrow("epoch or schema");
  expect(digest).not.toHaveBeenCalled();
});
it("refuses pending history on an unselected archived root before hashing", async () => {
  const f = await fixture(),
    selected = await withReadTx(f.db, f.read);
  await f.db.run(
    sql`INSERT INTO action_effect_set(id,root_id,source) VALUES('pending','run-2','rebase')`,
  );
  const before = await state(f.db),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  await expect(
    captureActionHistoryArchives(f.db, f.identity, async () => selected),
  ).rejects.toThrow("completed execution sets");
  expect(digest).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});
it("refuses changed actual parents in an archived run outside current materialization before hashing", async () => {
  const f = await originHistoryWriterFixture(),
    alias = "nested-write";
  const original = await f.run({
    mutate: (publication) => {
      publication.generated[alias] = { type: "child-id", value: publication.executions[2].id };
    },
  });
  const origin = (await readActionHistoryRoot(f.db, original.invocation.id))!,
    baseline = await historyArchiveBaseline(f.db, "before-rebase");
  await f.run({
    later: { source: "rebase", original: { ...original, generated: origin.root.generated } },
    mutate: (publication) => {
      publication.executions[1].generated[alias] = publication.generated[alias];
      publication.executions[2].parentId = publication.executions[1].id;
    },
  });
  const current = await historyArchiveBaseline(f.db, "current"),
    count = (
      await f.db.values(
        sql`SELECT (SELECT count(*) FROM action_effect WHERE effect_set_id='run-2-set'),(SELECT count(*) FROM action_execution WHERE effect_set_id='run-2-set')`,
      )
    )[0],
    before = await state(f.db),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  await expect(
    captureActionHistoryArchives(
      f.db,
      {
        workspaceId: "w",
        deviceId: "d",
        epochId: "epoch",
        checkpointId: "parents",
        schemaId: migrations.at(-1)!.id,
      },
      async () => ({
        checkpoint: { baseline: current, effectSets: [] },
        originals: { rootIds: [origin.root.id], actionIds: origin.actions.map((a) => a.id) },
        runs: [
          {
            id: "run-2-set",
            rootId: origin.root.id,
            source: "rebase",
            baseline,
            effectCount: Number(count[0]),
            executionCount: Number(count[1]),
          },
        ],
      }),
    ),
  ).rejects.toThrow("matching original action identity");
  expect(digest).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});
it("withholds all hashes when read commit or cleanup fails", async () => {
  const f = await fixture(),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  const failure = Error("Read cleanup failed"),
    db = createDatabaseAdapter(new Proxy(f.db, {}), {
      read: (work) =>
        withReadTx(f.db, async (tx) => {
          await work(tx as unknown as DatabaseHandle);
          throw failure;
        }),
      write: (work) => withTx(f.db, work),
    });
  await expect(captureActionHistoryArchives(db, f.identity, f.read)).rejects.toBe(failure);
  expect(digest).not.toHaveBeenCalled();
});
it("requires a reader and validates identity before opening a read", async () => {
  const f = await fixture();
  await expect(captureActionHistoryArchives(f.db, f.identity, null as any)).rejects.toThrow(
    "selection reader",
  );
  await expect(
    captureActionHistoryArchives(f.db, { ...f.identity, checkpointId: "" }, f.read),
  ).rejects.toThrow();
});
