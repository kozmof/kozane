import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  type DatabaseHandle,
  type ReadTx,
} from "../../../../core/src/database.js";
import {
  captureActionHistoryCheckpoint,
  type ActionHistoryCheckpointSelection,
} from "../../../../core/src/actions/action-history-checkpoint.js";
import {
  sharedRecoveryPlan,
  parseSharedRecoveryProjection,
} from "../../../../core/src/actions/shared-recovery.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import {
  describeSharedRecoveryHistory,
  requireSharedRecoveryCheckpoint,
} from "../../../../core/src/actions/shared-recovery-checkpoint.js";
import {
  describeSharedRecoveryExecutions,
  requireSharedRecoveryExecutionCheckpoint,
} from "../../../../core/src/actions/shared-recovery-executions.js";
import {
  describeSharedRecoveryActions,
  requireSharedRecoveryActionCheckpoint,
} from "../../../../core/src/actions/shared-recovery-actions.js";
import { requireLocalRecoveryCheckpoint } from "../../../../core/src/actions/local-recovery-checkpoint.js";
import { readActionHistoryRoot } from "../../../../core/src/actions/history-reader.js";
import {
  originHistoryWriterFixture,
  captureHistorySharedRows,
  captureHistoryWriterState as state,
} from "../../test-utils/action-history-writer.js";

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const identity = {
  workspaceId: "workspace",
  deviceId: "receiving-device",
  epochId: "epoch",
  checkpointId: "checkpoint",
  schemaId: migrations.at(-1)!.id,
};
async function baseline(tx: ReadTx) {
  const rows = await captureHistorySharedRows(tx);
  return {
    id: "baseline",
    projection: parseSharedRecoveryProjection({
      version: 1,
      rowEncodingVersion: 1,
      schemaId: identity.schemaId,
      tables: sharedRecoveryPlan.loadOrder.map((table) => ({
        name: table.name,
        rows: rows.filter((row) => row.table === table.name).map((row) => row.row),
      })),
    }),
  };
}
async function fixture(
  options: {
    later?: "rebase" | "authoritative";
    empty?: boolean;
    twoRoots?: boolean;
    noEffects?: boolean;
  } = {},
) {
  const f = await originHistoryWriterFixture();
  await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  let initial = await withReadTx(f.db, baseline);
  const ids: string[] = [];
  if (!options.empty) {
    const original = await f.run({ capture: true, empty: options.noEffects });
    ids.push("run-1-set");
    if (options.later) {
      initial = await withReadTx(f.db, baseline);
      await f.run({
        capture: true,
        later: { source: options.later, original },
        skipNoop: true,
        childName: "Later child",
      });
      ids.splice(0, ids.length, "run-2-set");
    } else if (options.twoRoots) {
      await f.run({ capture: true });
      ids.push("run-2-set");
    }
  }
  const read = async (tx: ReadTx): Promise<ActionHistoryCheckpointSelection> => ({
    baseline: initial,
    effectSets: await Promise.all(
      ids.map(async (id) => {
        const row = (
          await tx.values(
            sql`SELECT root_id,(SELECT count(*) FROM action_effect WHERE effect_set_id=s.id),(SELECT count(*) FROM action_execution WHERE effect_set_id=s.id) FROM action_effect_set s WHERE s.id=${id} AND complete=1`,
          )
        )[0];
        if (!row) throw Error("Missing selected set");
        return {
          id,
          rootId: String(row[0]),
          effectCount: Number(row[1]),
          executionCount: Number(row[2]),
        };
      }),
    ),
  });
  return { ...f, read, initial };
}

it("captures four existing formats from canonical history and verifies every descriptor", async () => {
  const f = await fixture(),
    before = await state(f.db);
  const captured = await captureActionHistoryCheckpoint(f.db, identity, f.read);
  expect(captured.local.snapshot.selection).toEqual({
    baselineId: "baseline",
    effectSetIds: ["run-1-set"],
  });
  expect(captured.shared.payload.selection.effectSets[0].effectCount).toBeGreaterThan(0);
  expect(captured.executions.payload.effectSets[0].executions).toHaveLength(3);
  expect(captured.actions.payload.actions.map((action) => action.seq)).toEqual([
    "9007199254740993",
    "9007199254740994",
    "9007199254740995",
  ]);
  expect(captured.actions.payload.actions[0].deviceId).toBe("device");
  expect(
    captured.shared.projection.tables.find((table) => table.name === "card")!.rows[0].created_at,
  ).toEqual(["integer", "9223372036854775807"]);
  expect(captured.shared.payload.history.effectSets[0].effects[0].before!.name).toEqual([
    "text",
    "Seed\0🪁",
  ]);
  expect(
    captured.local.snapshot.tables.find((table) => table.name === "taskspace_local")!.rows[0]
      .last_seen_at,
  ).toEqual(["integer", "9007199254740993"]);
  expect(
    await requireLocalRecoveryCheckpoint(captured.local.snapshot, captured.local.checkpoint),
  ).toEqual(captured.local.snapshot);
  await requireSharedRecoveryCheckpoint(
    captured.shared.payload,
    captured.shared.checkpoint,
    identity,
  );
  await requireSharedRecoveryExecutionCheckpoint(
    captured.executions.payload,
    captured.executions.checkpoint,
    identity,
    captured.shared.payload,
  );
  await requireSharedRecoveryActionCheckpoint(
    captured.actions.payload,
    captured.actions.checkpoint,
    identity,
    captured.executions.payload,
    captured.shared.payload,
  );
  expect(await state(f.db)).toEqual(before);
  expect(Object.isFrozen(captured)).toBe(true);
  expect(Object.isFrozen(captured.actions.payload.actions)).toBe(true);
});

it.each(["rebase", "authoritative"] as const)(
  "captures selected %s inputs beside skipped original children",
  async (later) => {
    const f = await fixture({ later });
    const captured = await captureActionHistoryCheckpoint(f.db, identity, f.read);
    const actions = captured.actions.payload.actions,
      execution = captured.executions.payload.effectSets[0];
    expect(execution.id).toBe("run-2-set");
    expect(execution.executions).toHaveLength(2);
    expect(actions).toHaveLength(3);
    expect(actions[2].input).toEqual({ name: "Child" });
    expect(execution.executions[1].input).toEqual({ name: "Later child" });
    expect(execution.generated).toEqual(actions[0].generated);
  },
);

it("retains no-effect children with positive execution counts", async () => {
  const f = await fixture({ noEffects: true });
  const result = await captureActionHistoryCheckpoint(f.db, identity, f.read);
  expect(result.shared.payload.history.effectSets[0].effects).toEqual([]);
  expect(result.executions.payload.effectSets[0].executions).toHaveLength(2);
  expect(result.actions.payload.actions).toHaveLength(2);
});

it("supports baseline-only checkpoints with complete local and shared rows", async () => {
  const f = await fixture({ empty: true });
  const captured = await captureActionHistoryCheckpoint(f.db, identity, f.read);
  expect(captured.local.snapshot.tables).toHaveLength(14);
  expect(captured.shared.projection.tables).toHaveLength(12);
  expect(captured.shared.payload.history.effectSets).toEqual([]);
  expect(captured.executions.payload.effectSets).toEqual([]);
  expect(captured.actions.payload.actions).toEqual([]);
});

it("preserves host materialization order and global original sequence order across roots", async () => {
  const f = await fixture({ twoRoots: true });
  const captured = await captureActionHistoryCheckpoint(f.db, identity, f.read);
  expect(captured.shared.payload.selection.effectSets.map((entry) => entry.id)).toEqual([
    "run-1-set",
    "run-2-set",
  ]);
  expect(captured.executions.payload.effectSets.map((entry) => entry.invocation.id)).toEqual([
    "run-1",
    "run-2",
  ]);
  expect(captured.actions.payload.actions.map((entry) => entry.seq)).toEqual([
    "9007199254740993",
    "9007199254740994",
    "9007199254740995",
    "9007199254740996",
    "9007199254740997",
    "9007199254740998",
  ]);
  await expect(
    captureActionHistoryCheckpoint(f.db, identity, async (tx) => {
      const request = await f.read(tx);
      return { ...request, effectSets: [...request.effectSets].reverse() };
    }),
  ).rejects.toThrow("Before image mismatch");
});

it("retains interleaved runs while emitting each root's originals once in global sequence order", async () => {
  const f = await originHistoryWriterFixture();
  await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  const initial = await withReadTx(f.db, baseline);
  const first = await f.run({ capture: true, empty: true });
  const second = await f.run({ capture: true, empty: true });
  await f.run({ capture: true, empty: true, later: { source: "rebase", original: first } });
  const roots = [
    (await readActionHistoryRoot(f.db, first.invocation.id))!,
    (await readActionHistoryRoot(f.db, second.invocation.id))!,
  ];
  const entries = roots.flatMap((root) =>
    root.effectSets.map((set) => ({
      id: set.id,
      rootId: root.root.id,
      effectCount: set.effects.length,
      executionCount: set.execution.executions.length,
    })),
  );
  const before = await state(f.db);
  for (const ids of [
    ["run-1-set", "run-2-set", "run-3-set"],
    ["run-2-set", "run-1-set", "run-3-set"],
  ]) {
    const captured = await captureActionHistoryCheckpoint(f.db, identity, async () => ({
      baseline: initial,
      effectSets: ids.map((id) => entries.find((entry) => entry.id === id)!),
    }));
    expect(captured.executions.payload.effectSets.map((set) => set.id)).toEqual(ids);
    expect(captured.actions.payload.actions).toEqual(roots.flatMap((root) => [...root.actions]));
    expect(captured.actions.payload.actions[0].seq).toBe("9007199254740993");
  }
  expect(await state(f.db)).toEqual(before);
});

it("matches independently prepared existing descriptors exactly", async () => {
  const f = await fixture(),
    selected = await withReadTx(f.db, f.read),
    root = (await readActionHistoryRoot(f.db, selected.effectSets[0].rootId))!;
  const set = root.effectSets[0];
  const shared = await describeSharedRecoveryHistory(
    {
      baseline: selected.baseline,
      effectSets: [
        {
          id: set.id,
          effects: set.effects.map(({ ord, table, key, op, before, after }) => ({
            ord,
            table,
            key,
            op,
            before,
            after,
          })),
        },
      ],
    },
    identity,
    {
      baselineId: selected.baseline.id,
      effectSets: selected.effectSets.map(({ id, effectCount }) => ({ id, effectCount })),
    },
  );
  const executions = await describeSharedRecoveryExecutions({
    checkpoint: shared.checkpoint,
    sharedHistory: shared.payload,
    selection: {
      baselineId: selected.baseline.id,
      effectSets: selected.effectSets.map(({ id, rootId, executionCount }) => ({
        id,
        rootId,
        executionCount,
      })),
    },
    effectSets: [set.execution],
  });
  const actions = await describeSharedRecoveryActions({
    checkpoint: executions.checkpoint,
    executions: executions.payload,
    sharedHistory: shared.payload,
    selection: { actionIds: root.actions.map((action) => action.id) },
    actions: root.actions,
  });
  const actual = await captureActionHistoryCheckpoint(f.db, identity, f.read);
  expect(actual.shared).toEqual(shared);
  expect(actual.executions).toEqual(executions);
  expect(actual.actions).toEqual(actions);
});

it.each([
  "missing-root",
  "wrong-root",
  "missing-set",
  "effect-count",
  "execution-count",
  "duplicate-set",
  "epoch",
  "baseline",
  "stale-live-rows",
])("refuses %s before hashing and preserves the source", async (fault) => {
  const f = await fixture();
  if (fault === "stale-live-rows") await f.db.run(sql`UPDATE namespace SET name='Uncaptured'`);
  const before = await state(f.db),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  const expected = fault === "epoch" ? { ...identity, epochId: "wrong" } : identity;
  await expect(
    captureActionHistoryCheckpoint(f.db, expected, async (tx) => {
      const input = structuredClone(await f.read(tx)) as any,
        entry = input.effectSets[0];
      if (fault === "missing-root") entry.rootId = "absent";
      if (fault === "wrong-root") entry.rootId = "allocation-1";
      if (fault === "missing-set") entry.id = "absent";
      if (fault === "effect-count") entry.effectCount++;
      if (fault === "execution-count") entry.executionCount++;
      if (fault === "duplicate-set") input.effectSets.push({ ...entry });
      if (fault === "baseline")
        input.baseline.projection.tables.find(
          (table: any) => table.name === "namespace",
        ).rows[0].name = ["text", "Wrong before image"];
      return input;
    }),
  ).rejects.toThrow();
  expect(digest).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("owns selection and baseline before later reads and hashes can yield", async () => {
  const f = await fixture();
  let mutable: any,
    finished = false;
  const read = vi.fn();
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) =>
      withReadTx(f.db, async (tx) => {
        read();
        const value = await work(tx as unknown as DatabaseHandle);
        mutable.baseline.projection.tables.find(
          (table: any) => table.name === "namespace",
        ).rows[0].name = ["text", "Changed after snapshot"];
        mutable.effectSets[0].id = "changed";
        finished = true;
        return value;
      }),
    write: async () => {
      throw Error("Unexpected write");
    },
  });
  const original = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  const digest = vi
    .spyOn(globalThis.crypto.subtle, "digest")
    .mockImplementation((algorithm, data) => {
      expect(finished).toBe(true);
      return original(algorithm, data);
    });
  const captured = await captureActionHistoryCheckpoint(db, identity, async (tx) => {
    mutable = structuredClone(await f.read(tx));
    return mutable;
  });
  expect(read).toHaveBeenCalledOnce();
  expect(captured.shared.payload.selection.effectSets[0].id).toBe("run-1-set");
  expect(captured.actions.payload.actions).toHaveLength(3);
  expect(digest).toHaveBeenCalled();
});

it("returns no result or hashes after failed read completion", async () => {
  const f = await fixture(),
    failure = Error("Read completion failed");
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) =>
      withReadTx(f.db, async (tx) => {
        await work(tx as unknown as DatabaseHandle);
        throw failure;
      }),
    write: async () => {
      throw Error("Unexpected write");
    },
  });
  const before = await state(f.db),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  await expect(captureActionHistoryCheckpoint(db, identity, f.read)).rejects.toBe(failure);
  expect(digest).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it.each(["restore", "migrate"])(
  "refuses %s mode for baseline-only capture before invoking selection",
  async (mode) => {
    const f = await fixture({ empty: true });
    await f.db.run(sql`UPDATE action_context SET mode=${mode}`);
    const read = vi.fn(f.read),
      before = await state(f.db);
    await expect(captureActionHistoryCheckpoint(f.db, identity, read)).rejects.toThrow(
      "clear record context",
    );
    expect(read).not.toHaveBeenCalled();
    expect(await state(f.db)).toEqual(before);
  },
);

it("refuses accessor selections without invoking them", async () => {
  const f = await fixture(),
    getter = vi.fn(() => []),
    before = await state(f.db);
  await expect(
    captureActionHistoryCheckpoint(
      f.db,
      identity,
      async () =>
        Object.defineProperty({ baseline: f.initial }, "effectSets", {
          enumerable: true,
          get: getter,
        }) as ActionHistoryCheckpointSelection,
    ),
  ).rejects.toThrow("plain data");
  expect(getter).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("owns identity and validates the callback before entering a read boundary", async () => {
  const f = await fixture(),
    read = vi.fn(),
    write = vi.fn(),
    db = createDatabaseAdapter(new Proxy(f.db, {}), { read, write });
  await expect(captureActionHistoryCheckpoint(db, identity, null as any)).rejects.toThrow(
    "selection reader",
  );
  await expect(
    captureActionHistoryCheckpoint(db, { ...identity, checkpointId: "bad\0id" }, f.read),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("refuses changed actual parents that the existing original-action format cannot represent", async () => {
  const f = await originHistoryWriterFixture();
  const alias = "nested-write";
  const original = await f.run({
    mutate: (publication) => {
      publication.generated[alias] = { type: "child-id", value: publication.executions[2].id };
    },
  });
  const origin = (await readActionHistoryRoot(f.db, original.invocation.id))!;
  const initial = await withReadTx(f.db, baseline);
  await f.run({
    later: { source: "rebase", original: { ...original, generated: origin.root.generated } },
    mutate: (publication) => {
      publication.executions[1].generated[alias] = publication.generated[alias];
      publication.executions[2].parentId = publication.executions[1].id;
    },
  });
  const history = (await readActionHistoryRoot(f.db, original.invocation.id))!;
  expect(history.effectSets[1].execution.executions[2].parentId).toBe(original.executions[1].id);
  const before = await state(f.db),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  await expect(
    captureActionHistoryCheckpoint(f.db, identity, async () => ({
      baseline: initial,
      effectSets: [
        {
          id: "run-2-set",
          rootId: original.invocation.id,
          effectCount: history.effectSets[1].effects.length,
          executionCount: history.effectSets[1].execution.executions.length,
        },
      ],
    })),
  ).rejects.toThrow("matching original action identity");
  expect(digest).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("refuses pending history for a selected root before any content hash", async () => {
  const f = await fixture();
  await f.db.run(
    sql`INSERT INTO action_effect_set(id,root_id,source) VALUES('pending','run-1','rebase')`,
  );
  const before = await state(f.db),
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  await expect(captureActionHistoryCheckpoint(f.db, identity, f.read)).rejects.toThrow(
    "completed execution sets",
  );
  expect(digest).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("owns checkpoint identity before the selection callback yields", async () => {
  const f = await fixture(),
    expected = { ...identity };
  const captured = await captureActionHistoryCheckpoint(f.db, expected, async (tx) => {
    expected.workspaceId = "changed";
    expected.epochId = "changed";
    return f.read(tx);
  });
  expect(captured.local.snapshot.identity).toEqual(identity);
  expect(captured.actions.payload.checkpoint.checkpoint.identity).toEqual(identity);
});
