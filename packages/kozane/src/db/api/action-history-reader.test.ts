import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import {
  withReadTx,
  withTx,
  createDatabaseAdapter,
  type DatabaseHandle,
  type Tx,
} from "../../../../core/src/database.js";
import { createActionHistoryCaptureHooks } from "../../../../core/src/actions/history-capture.js";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import { runActionGroup } from "../../../../core/src/actions/execution.js";
import {
  readActionHistoryRoot,
  readActionHistoryRootsInTx,
  inspectActionHistoryOrigin,
  type ActionHistoryOriginExpectation,
} from "../../../../core/src/actions/history-reader.js";
import type { ActionGroupResult } from "../../../../core/src/actions/execution.js";
import {
  observeActionHistoryReceipt,
  readActionHistoryReceipt,
} from "../../../../core/src/actions/history-writer.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import { createRowProjection } from "../../../../core/src/actions/projection.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import {
  originHistoryWriterFixture as fixture,
  captureHistoryWriterState as state,
  captureHistorySharedRows,
} from "../../test-utils/action-history-writer.js";

function originExpectation(
  group: Pick<ActionGroupResult, "invocation" | "generated">,
): ActionHistoryOriginExpectation {
  return {
    capture: {
      id: `${group.invocation.id}-set`,
      source: "origin",
      deviceId: "device",
      epochId: "epoch",
      hlc: "1:0",
      schemaVersion: migrations.at(-1)!.idx,
    },
    invocation: group.invocation,
    generated: group.generated,
  };
}

it("matches original requests after later runs without changing exact history or SQL state", async () => {
  const f = await fixture();
  await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  const original = await f.run({ capture: true });
  await f.run({ later: { source: "rebase", original }, skipNoop: true, childName: "Later" });
  const before = await state(f.db);
  const expected = originExpectation(original);
  const result = await inspectActionHistoryOrigin(f.db, {
    ...expected,
    generated: Object.fromEntries(Object.entries(expected.generated).reverse()),
  });
  expect(result.status).toBe("recorded");
  if (result.status !== "recorded") throw Error("Missing recorded origin");
  expect(result.history.root.seq).toBe("9007199254740993");
  expect(result.origin.id).toBe(expected.capture.id);
  expect(result.origin.source).toBe("origin");
  expect(result.history.effectSets).toHaveLength(2);
  expect(result.origin.execution.executions).toHaveLength(3);
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.origin.effects)).toBe(true);
  expect(await state(f.db)).toEqual(before);
});

it("reports absence only when both root and requested effect-set identities are unused", async () => {
  const f = await fixture();
  const original = await f.run({ empty: true });
  const expected = originExpectation(original);
  const missing = {
    ...expected,
    capture: { ...expected.capture, id: "missing-set" },
    invocation: { ...expected.invocation, id: "missing-root" },
  };
  const before = await state(f.db);
  expect(await inspectActionHistoryOrigin(f.db, missing)).toEqual({ status: "absent" });
  await expect(
    inspectActionHistoryOrigin(f.db, { ...missing, capture: expected.capture }),
  ).rejects.toThrow("already in use");
  await expect(
    inspectActionHistoryOrigin(f.db, {
      ...expected,
      invocation: { ...expected.invocation, id: original.executions[1].id },
    }),
  ).rejects.toThrow("root ID");
  const result = await inspectActionHistoryOrigin(f.db, expected);
  expect(result.status === "recorded" && result.origin.effects).toEqual([]);
  expect(await state(f.db)).toEqual(before);
});

it.each(["publication", "commit"])(
  "reports an unused request after failed %s rolls history back",
  async (failure) => {
    const f = await fixture();
    const before = await state(f.db);
    let expected: ActionHistoryOriginExpectation | undefined;
    await expect(
      f.run({
        mutate: (publication) => {
          expected = originExpectation(publication);
        },
        publish:
          failure === "publication"
            ? async () => {
                throw Error("Publication refused");
              }
            : undefined,
        commitFailure: failure === "commit",
      }),
    ).rejects.toThrow();
    expect(expected).toBeDefined();
    expect(await inspectActionHistoryOrigin(f.db, expected!)).toEqual({ status: "absent" });
    expect(await state(f.db)).toEqual(before);
  },
);

it("refuses mismatched request contents, complete bindings and capture identities", async () => {
  const f = await fixture();
  const original = await f.run({ capture: true });
  const expected = originExpectation(original);
  const firstBinding = Object.keys(expected.generated)[0];
  const before = await state(f.db);
  const conflicts: ActionHistoryOriginExpectation[] = [
    ...["id", "deviceId", "epochId", "hlc"].map((field) => ({
      ...expected,
      capture: { ...expected.capture, [field]: "different" },
    })),
    { ...expected, invocation: { ...expected.invocation, kind: "different" } },
    { ...expected, invocation: { ...expected.invocation, contractVersion: 2 } },
    { ...expected, invocation: { ...expected.invocation, input: { changed: true } } },
    { ...expected, generated: {} },
    {
      ...expected,
      generated: {
        ...expected.generated,
        [firstBinding]: { type: "child-id", value: "different" },
      },
    },
    {
      ...expected,
      generated: { ...expected.generated, extra: { type: "clock", value: 1 } },
    },
  ];
  for (const conflict of conflicts)
    await expect(inspectActionHistoryOrigin(f.db, conflict)).rejects.toThrow("trusted request");
  expect(await state(f.db)).toEqual(before);
});

it("owns trusted expectations before waiting for one read and reuses supplied transactions", async () => {
  const f = await fixture();
  const original = await f.run();
  const trusted = originExpectation(original);
  const expected = {
    capture: { ...trusted.capture },
    invocation: { ...trusted.invocation },
    generated: { ...trusted.generated },
  };
  const read = vi.fn();
  const write = vi.fn(async () => {
    throw Error("Unexpected writer");
  });
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => {
      read();
      expected.capture.id = "changed";
      expected.invocation.input = { changed: true };
      expected.generated[Object.keys(expected.generated)[0]] = { type: "clock", value: 99 };
      return withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle));
    },
    write,
  });
  expect((await inspectActionHistoryOrigin(db, expected)).status).toBe("recorded");
  expect(read).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  await withReadTx(f.db, async (tx) => {
    expect((await inspectActionHistoryOrigin(tx, originExpectation(original))).status).toBe(
      "recorded",
    );
  });
  const before = await state(f.db);
  const stopped = Error("Outer rollback");
  await expect(
    withTx(f.db, async (tx) => {
      expect((await inspectActionHistoryOrigin(tx, originExpectation(original))).status).toBe(
        "recorded",
      );
      throw stopped;
    }),
  ).rejects.toThrow("Outer rollback");
  expect(await state(f.db)).toEqual(before);
});

it("rejects malformed trusted expectations before opening SQL or invoking accessors", async () => {
  const f = await fixture();
  const original = await f.run();
  const expected = originExpectation(original);
  const read = vi.fn(),
    write = vi.fn(),
    getter = vi.fn();
  const db = createDatabaseAdapter(new Proxy(f.db, {}), { read, write });
  const malformed = [
    { ...expected, extra: true },
    { ...expected, capture: { ...expected.capture, source: "rebase" } },
    { ...expected, capture: { ...expected.capture, schemaVersion: 39 } },
    { ...expected, capture: { ...expected.capture, deviceId: "bad\0id" } },
    { ...expected, generated: { invalid: { type: "clock", value: 1.5 } } },
    { ...expected, invocation: { ...expected.invocation, input: { invalid: NaN } } },
    Object.defineProperty({ ...expected }, "capture", { enumerable: true, get: getter }),
  ];
  for (const input of malformed)
    await expect(
      inspectActionHistoryOrigin(db, input as ActionHistoryOriginExpectation),
    ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(getter).not.toHaveBeenCalled();
});

it("reads canonical originals, executions and full effects without changing database state", async () => {
  const f = await fixture(),
    baseline = await withReadTx(f.db, captureHistorySharedRows),
    original = await f.run({ capture: true }),
    before = await state(f.db),
    history = (await readActionHistoryRoot(f.db, original.invocation.id))!;
  expect(history.root.id).toBe(original.invocation.id);
  expect(history.actions.map((action) => action.id)).toEqual(
    original.executions.map((entry) => entry.id),
  );
  expect(history.root.generated).toEqual(original.generated);
  expect(history.effectSets).toHaveLength(1);
  const set = history.effectSets[0];
  expect(set.source).toBe("origin");
  expect(set.execution.executions).toEqual(original.executions);
  expect(set.effects.length).toBeGreaterThan(0);
  const target = createRowProjection(sharedRecoveryPlan.loadOrder, baseline).apply(set.effects);
  const current = await withReadTx(f.db, captureHistorySharedRows);
  for (const table of sharedRecoveryPlan.loadOrder)
    target.verifyInstalledRows(
      table.name,
      current.filter((row) => row.table === table.name).map((row) => row.row),
    );
  expect(await state(f.db)).toEqual(before);
});

it.each(["rebase", "authoritative"] as const)(
  "reads %s inputs and skipped children while preserving originals",
  async (source) => {
    const f = await fixture(),
      original = await f.run();
    const later = await f.run({
      later: { source, original },
      skipNoop: true,
      childName: "Changed child",
    });
    const history = (await readActionHistoryRoot(f.db, original.invocation.id))!;
    expect(history.actions).toHaveLength(3);
    expect(history.actions[2].input).toEqual({ name: "Child" });
    expect(history.effectSets.map((set) => set.source)).toEqual(["origin", source]);
    expect(history.effectSets[1].execution.executions).toEqual(later.executions);
    expect(history.effectSets[1].execution.executions).toHaveLength(2);
    expect(history.effectSets[1].execution.generated).toEqual(original.generated);
    expect(history.effectSets[1].effects.every((effect) => effect.executionOrd < 2)).toBe(true);
  },
);

it("preserves no-effect roots and children", async () => {
  const f = await fixture(),
    original = await f.run({ empty: true });
  const history = (await readActionHistoryRoot(f.db, original.invocation.id))!;
  expect(history.effectSets[0].effects).toEqual([]);
  expect(history.effectSets[0].execution.executions).toEqual(original.executions);
  expect(history.effectSets[0].execution.executions).toHaveLength(2);
});

it("keeps unsafe first-record sequences and opaque SQL values exact", async () => {
  const f = await fixture();
  await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  const original = await f.run(),
    before = await state(f.db);
  const history = (await readActionHistoryRoot(f.db, original.invocation.id))!;
  expect(history.actions.map((action) => action.seq)).toEqual([
    "9007199254740993",
    "9007199254740994",
    "9007199254740995",
  ]);
  const name = history.effectSets[0].effects.find((effect) => effect.table === "namespace")!.before!
    .name;
  expect(name).toEqual(["text", "Seed\0🪁"]);
  expect(await state(f.db)).toEqual(before);
});

it("returns owned immutable snapshots that survive later publication", async () => {
  const f = await fixture(),
    original = await f.run();
  const history = (await readActionHistoryRoot(f.db, original.invocation.id))!,
    saved = JSON.stringify(history);
  expect(Object.isFrozen(history)).toBe(true);
  expect(Object.isFrozen(history.actions)).toBe(true);
  expect(Object.isFrozen(history.root.generated)).toBe(true);
  expect(Object.isFrozen(history.effectSets[0].execution.executions[0].input)).toBe(true);
  expect(Object.isFrozen(history.effectSets[0].effects[0].before)).toBe(true);
  await f.run({ later: { source: "rebase", original }, skipNoop: true });
  expect(JSON.stringify(history)).toBe(saved);
  expect((await readActionHistoryRoot(f.db, original.invocation.id))!.effectSets).toHaveLength(2);
});

it("returns null for missing roots and refuses a child ID", async () => {
  const f = await fixture();
  expect(await readActionHistoryRoot(f.db, "missing")).toBeNull();
  const original = await f.run();
  expect(await readActionHistoryRoot(f.db, "missing")).toBeNull();
  await expect(readActionHistoryRoot(f.db, original.executions[1].id)).rejects.toThrow("root ID");
});

it("owns one read boundary and reuses caller snapshots and owning transactions", async () => {
  const f = await fixture(),
    original = await f.run();
  const read = vi.fn();
  const write = vi.fn(async () => {
    throw Error("Unexpected write");
  });
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => {
      read();
      return withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle));
    },
    write,
  });
  await readActionHistoryRoot(db, original.invocation.id);
  expect(read).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  await withReadTx(f.db, async (tx) => {
    const history = await readActionHistoryRoot(tx, original.invocation.id);
    expect(history!.actions).toHaveLength(3);
  });
  await withTx(f.db, async (tx) => {
    expect((await readActionHistoryRoot(tx, original.invocation.id))!.effectSets).toHaveLength(1);
  });
});

it("validates identity before opening a snapshot", async () => {
  const f = await fixture(),
    read = vi.fn(),
    write = vi.fn();
  const db = createDatabaseAdapter(new Proxy(f.db, {}), { read, write });
  await expect(readActionHistoryRoot(db, "bad\0id")).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("bulk reads exact roots and later sets in requested order without changing retained state", async () => {
  const f = await fixture();
  await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  const first = await f.run({ capture: true });
  await f.run({ later: { source: "rebase", original: first }, skipNoop: true });
  const second = await f.run({ capture: true });
  const ids = [second.invocation.id, "missing", first.invocation.id, second.invocation.id];
  const expected: Awaited<ReturnType<typeof readActionHistoryRoot>>[] = [];
  for (const id of ids) expected.push(await readActionHistoryRoot(f.db, id));
  const before = await state(f.db);
  await withReadTx(f.db, async (tx) => {
    const actual = await readActionHistoryRootsInTx(tx, ids);
    expect([...actual.keys()]).toEqual([...new Set(ids)]);
    expect(ids.map((id) => actual.get(id))).toEqual(expected);
    expect(actual.get(first.invocation.id)!.root.seq).toBe("9007199254740993");
    await expect(
      readActionHistoryRootsInTx(tx, [first.invocation.id, first.executions[1].id]),
    ).rejects.toThrow("root ID");
  });
  expect(await state(f.db)).toEqual(before);
});

it("bounds bulk parameters across chunks and rechecks live admission on every call", async () => {
  const f = await fixture(),
    first = await f.run();
  const ids = [...Array.from({ length: 1000 }, (_, n) => `absent-${n}`), first.invocation.id];
  const dialect = new SQLiteAsyncDialect();
  await withTx(f.db, async (tx) => {
    const reader = new Proxy(tx, {
      get(target, property) {
        if (property === "values")
          return (query: Parameters<typeof tx.values>[0]) => {
            if (typeof query !== "string")
              expect(dialect.sqlToQuery(query.getSQL()).params.length).toBeLessThanOrEqual(2000);
            return target.values(query);
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const actual = await readActionHistoryRootsInTx(reader, ids);
    expect(actual.size).toBe(ids.length);
    expect(actual.get("absent-0")).toBeNull();
    expect(actual.get(first.invocation.id)).toEqual(
      await readActionHistoryRoot(tx, first.invocation.id),
    );
    await tx.run(sql`UPDATE action_context SET mode='restore'`);
    await expect(readActionHistoryRootsInTx(reader, ids)).rejects.toThrow("clear record context");
    await tx.run(sql`UPDATE action_context SET mode='record'`);
    await tx.run(
      sql`INSERT INTO action_effect_set(id,root_id,source) VALUES('bulk-pending',${first.invocation.id},'rebase')`,
    );
    await expect(readActionHistoryRootsInTx(reader, ids)).rejects.toThrow(
      "completed execution sets",
    );
  });
});

it.each(["restore", "migrate"])("refuses inspection in %s mode", async (mode) => {
  const f = await fixture(),
    original = await f.run();
  await f.db.run(sql`UPDATE action_context SET mode=${mode}`);
  const before = await state(f.db);
  await expect(readActionHistoryRoot(f.db, original.invocation.id)).rejects.toThrow(
    "clear record context",
  );
  expect(await state(f.db)).toEqual(before);
});

it("refuses a pending execution set instead of returning partial history", async () => {
  const f = await fixture(),
    original = await f.run();
  await f.db.run(
    sql`INSERT INTO action_effect_set(id,root_id,source) VALUES('pending',${original.invocation.id},'rebase')`,
  );
  const before = await state(f.db);
  await expect(readActionHistoryRoot(f.db, original.invocation.id)).rejects.toThrow(
    "completed execution sets",
  );
  await expect(inspectActionHistoryOrigin(f.db, originExpectation(original))).rejects.toThrow(
    "completed execution sets",
  );
  expect(await state(f.db)).toEqual(before);
});

async function corrupt(tx: Tx, table: string, statement: ReturnType<typeof sql>) {
  const guards = await tx.values(
    sql`SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name=${table}`,
  );
  for (const guard of guards) await tx.run(sql`DROP TRIGGER ${sql.identifier(String(guard[0]))}`);
  await tx.run(statement);
  for (const guard of guards) await tx.run(sql.raw(String(guard[1])));
}
it("reuses pure receipt encoding while observing changed and restored history bytes in one transaction", async () => {
  const f = await fixture(),
    original = await f.run();
  await withTx(f.db, async (tx) => {
    const input = (
      await tx.values(sql`SELECT input FROM action WHERE id=${original.invocation.id}`)
    )[0][0];
    const before = await readActionHistoryReceipt(tx);
    const matches = await observeActionHistoryReceipt(tx);
    expect(await matches()).toBe(true);
    expect(await readActionHistoryReceipt(tx)).toEqual(before);
    await corrupt(
      tx,
      "action",
      sql`UPDATE action SET input='{"changed":true}' WHERE id=${original.invocation.id}`,
    );
    expect((await readActionHistoryReceipt(tx)).action).not.toEqual(before.action);
    expect(await matches()).toBe(false);
    await corrupt(
      tx,
      "action",
      sql`UPDATE action SET input=${String(input)} WHERE id=${original.invocation.id}`,
    );
    expect(await readActionHistoryReceipt(tx)).toEqual(before);
    expect(await matches()).toBe(true);
  });
});
it.each([
  [
    "binding",
    "action",
    sql`UPDATE action SET generated='{"invalid":{"type":"clock","value":1.5}}' WHERE parent_id IS NULL`,
  ],
  [
    "duplicate JSON",
    "action",
    sql`UPDATE action SET input='{"name":"first","name":"second"}' WHERE parent_id IS NULL`,
  ],
  ["metadata", "action", sql`UPDATE action SET hlc='different' WHERE parent_id IS NOT NULL`],
  ["schema", "action", sql`UPDATE action SET schema_ver=39`],
  [
    "kind",
    "action_execution",
    sql`UPDATE action_execution SET kind='different' WHERE execution_ord=1`,
  ],
  ["missing origin", "action_effect_set", sql`UPDATE action_effect_set SET source='rebase'`],
  ["effect gap", "action_effect", sql`UPDATE action_effect SET ord=ord+10`],
  [
    "incomplete image",
    "action_effect",
    sql`UPDATE action_effect SET after_image='{"id":["text","n"]}' WHERE tbl='namespace'`,
  ],
  [
    "key mismatch",
    "action_effect",
    sql`UPDATE action_effect SET row_key='{"id":["text","wrong"]}' WHERE tbl='namespace'`,
  ],
  [
    "broken image chain",
    "action_effect",
    sql`UPDATE action_effect SET before_image=json_set(before_image,'$.name[1]','Broken') WHERE ord=(SELECT max(ord) FROM action_effect)`,
  ],
  [
    "attribution",
    "action_effect",
    sql`UPDATE action_effect SET action_id=(SELECT id FROM action WHERE parent_id IS NULL) WHERE ord=2`,
  ],
] as const)("refuses corrupt %s records without changing them", async (_fault, table, change) => {
  const f = await fixture(),
    original = await f.run();
  await withTx(f.db, (tx) => corrupt(tx, table, change));
  const before = await state(f.db);
  await expect(readActionHistoryRoot(f.db, original.invocation.id)).rejects.toThrow();
  await expect(inspectActionHistoryOrigin(f.db, originExpectation(original))).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
});

it("refuses noncanonical schema and migration history", async () => {
  const f = await fixture(),
    original = await f.run();
  await f.db.run(
    sql`DELETE FROM __drizzle_migrations WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)`,
  );
  const before = await state(f.db);
  await expect(readActionHistoryRoot(f.db, original.invocation.id)).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
});

it("refuses a completed later set without its root execution", async () => {
  const f = await fixture(),
    original = await f.run();
  await f.run({ later: { source: "rebase", original }, empty: true, skipNoop: true });
  await withTx(f.db, (tx) =>
    corrupt(
      tx,
      "action_execution",
      sql`DELETE FROM action_execution WHERE effect_set_id='run-2-set'`,
    ),
  );
  const before = await state(f.db);
  await expect(readActionHistoryRoot(f.db, original.invocation.id)).rejects.toThrow(
    "root execution",
  );
  expect(await state(f.db)).toEqual(before);
});

it("reads full SQL images with signed int64 boundaries, adjacent REAL bits and BLOB cells", async () => {
  const f = await fixture();
  const registry = defineActionRegistry<{ opaque: unknown }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [migrations.at(-1)!.idx],
    definitions: {
      opaque: {
        eligibility: "syncable",
        prepare: (input) => input,
        replay: async (_input, { context }) =>
          context.db.run(
            sql`UPDATE card SET content=X'00ff80',pos_x=1.0000000000000002 WHERE id='retained'`,
          ),
      },
    },
  });
  await runActionGroup({
    db: f.db,
    registry,
    schemaVersion: migrations.at(-1)!.idx,
    invocation: { id: "opaque", kind: "opaque", contractVersion: 1, input: {} },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => {
        throw Error("Unexpected ID");
      },
      now: () => {
        throw Error("Unexpected clock");
      },
    }),
    createContext: (_actions, db) => ({ db }),
    ...createActionHistoryCaptureHooks({
      id: "opaque-set",
      source: "origin",
      deviceId: "device",
      epochId: "epoch",
      hlc: "1:0",
      schemaVersion: migrations.at(-1)!.idx,
    }),
  });
  const effect = (await readActionHistoryRoot(f.db, "opaque"))!.effectSets[0].effects[0];
  expect(effect.before!.created_at).toEqual(["integer", "9223372036854775807"]);
  expect(effect.after!.updated_at).toEqual(["integer", "-9223372036854775808"]);
  expect(effect.after!.content).toEqual(["blob", "00ff80"]);
  expect(effect.after!.pos_x).toEqual(["real", "3ff0000000000001"]);
});

it("refuses temporary objects on the caller's connection", async () => {
  const f = await fixture(),
    original = await f.run();
  await withTx(f.db, async (tx) => {
    await tx.run(sql`CREATE TEMP TABLE unrelated(value TEXT)`);
    try {
      await expect(readActionHistoryRoot(tx, original.invocation.id)).rejects.toThrow(
        "temporary schema",
      );
    } finally {
      await tx.run(sql`DROP TABLE temp.unrelated`);
    }
  });
});

it("refuses altered permanent schema without repairing it", async () => {
  const f = await fixture(),
    original = await f.run();
  await f.db.run(sql`CREATE TABLE unexpected(value TEXT)`);
  await expect(readActionHistoryRoot(f.db, original.invocation.id)).rejects.toThrow(
    "canonical destination schema",
  );
  expect(
    (await f.db.values(sql`SELECT count(*) FROM sqlite_schema WHERE name='unexpected'`))[0][0],
  ).toBe(1);
});
