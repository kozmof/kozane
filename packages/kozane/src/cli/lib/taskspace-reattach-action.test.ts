import { migrations } from "../../../../core/src/generated/migrations.js";
import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  ACTION_CONTRACT_VERSION_V6,
  actionContractsV5,
  actionContractsV6,
  createActionBindings,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  createServiceActionRegistryV6,
  composeActionsV5,
  composeActionsV6,
  runActionGroup,
  withActionReplayTransaction,
  ActionScopeRequiredError,
  readActionHistoryRoot,
  type ActionBindingMap,
  type CompositionPersistence,
} from "@kozane/core/actions";
import {
  createServiceContext,
  withTx,
  withReadTx,
  createDatabaseAdapter,
  type DatabaseHandle,
  type Tx,
} from "@kozane/core/database";
import { taskspaces, type TaskspaceReattachInput } from "@kozane/core/services";
import {
  createServiceActionRegistryV1,
  createServiceActionRegistryV2,
} from "../../../../core/src/actions/service-registry.js";
import { createActionRegistryCatalog } from "../../../../core/src/actions/registry.js";
import type { DB as SourceDB } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { createTestDB } from "../../test-utils/db.js";
import { captureApplicationRows } from "../../test-utils/action-tables.js";
import { captureHistoryWriterState } from "../../test-utils/action-history-writer.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import { reattachTaskspaceWithActions } from "./taskspace-reattach-action.js";
import {
  prepareCliReferenceAction,
  prepareCliReferenceActionV4,
  prepareCliReferenceActionV5,
  prepareCliReferenceActionV6,
  prepareCliReferenceActionV8,
  runHostedCliAction,
} from "./reference-action.js";

const value = createServiceContext(),
  stamp = 1700000000;
afterEach(() => vi.restoreAllMocks());
function recovery() {
  const recover = async () => {
    throw Error("Unexpected file recovery");
  };
  return {
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  };
}
function commitRefusal(db: Awaited<ReturnType<typeof createTestDB>>) {
  return createDatabaseAdapter(Object.create(db), {
    read: (operation) => withReadTx(db, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(db, async (tx) => {
        await operation(tx);
        throw Error("Commit refused");
      }),
  });
}
async function expectSqlRefusal(attempt: Promise<unknown>, message: string) {
  const failure = await attempt.then(
      () => undefined,
      (cause: unknown) => cause,
    ),
    messages: string[] = [],
    seen = new Set<unknown>();
  for (let cause = failure; cause instanceof Error && !seen.has(cause); ) {
    seen.add(cause);
    messages.push(cause.message);
    cause = "cause" in cause ? cause.cause : undefined;
  }
  expect(messages.join("\n")).toContain(message);
}
async function fixture(
  captured = true,
  noNamespaces = false,
  beforeCapture?: (db: SourceDB) => Promise<void>,
) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Retained')`);
  if (!noNamespaces) {
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
    );
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','General',1)`,
    );
    await db.run(sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)`);
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('card','p','l','Retained',9007199254740993,9223372036854775807)`,
    );
  }
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('retained',${noNamespaces ? null : "other"},'scope','Retained',9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('target','local/old','absolute',9223372036854775807),('retained','local/retained','workspace_relative',9007199254740993)`,
  );
  await beforeCapture?.(source);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  // Explicit portable boundaries retain providers for clock and composition checks.
  const allocate = vi.fn(() => {
    throw Error("Reattachment must not allocate IDs");
  });
  const now = vi.fn(() => stamp);
  const persistence = (id = "reattach-portable") => history!.persistence(id);
  const run = (overrides: Partial<Parameters<typeof reattachTaskspaceWithActions>[0]> = {}) =>
    reattachTaskspaceWithActions({
      db,
      context: value,
      taskspaceId: "target",
      input: { namespaceId: noNamespaces ? null : "n", name: " Discovered 日本語 " },
      ...overrides,
    });
  const local = async () => {
    const output: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      if (["action_workspace_run_context", "action_workspace_selection"].includes(table)) continue;
      const columns = (await db.values(sql.raw(`PRAGMA main.table_info("${table}")`))).map((row) =>
        String(row[1]),
      );
      output[table] = (
        await db.values(
          sql`SELECT ${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(table)}`,
        )
      )
        .map((row) => row[0])
        .sort();
    }
    return output;
  };
  const state = async () => ({
    rows: await captureApplicationRows(source),
    local: await local(),
    writer: await captureHistoryWriterState(source),
    marker: history ? await history.marker() : [],
  });
  const registry = () => createServiceActionRegistryV6(recovery());
  const root = (input: unknown, version = 6, schemaVersion = migrations.at(-1)!.idx) =>
    runActionGroup({
      db,
      registry: registry(),
      schemaVersion,
      invocation: {
        id: "reattach-root",
        kind: "taskspaces.reattach",
        contractVersion: version,
        input,
      },
      bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence(),
    });
  return {
    db,
    source,
    history,
    allocate,
    now,
    persistence,
    run,
    local,
    state,
    registry,
    root,
  };
}
it("records the full discovered identity and one creation clock while preserving every other shared and local row", async () => {
  const f = await fixture(),
    before = await f.state(),
    group = await f.run(),
    after = await f.state();
  expect(group.invocation).toEqual({
    id: group.invocation.id,
    kind: "taskspaces.reattach",
    contractVersion: 6,
    input: {
      args: { taskspaceId: "target" },
      body: { namespaceId: "n", name: " Discovered 日本語 " },
    },
  });
  expect(group.result).toEqual({ ok: true });
  expect(group.executions).toHaveLength(1);
  const added = after.rows.find((row) => row.table === "taskspace" && row.row.id[1] === "target")!;
  const clock = Object.values(group.generated).find((binding) => binding.type === "clock")!;
  expect(clock).toBeDefined();
  expect(added.row).toEqual({
    id: ["text", "target"],
    namespace_id: ["text", "n"],
    scope_id: ["null"],
    name: ["text", " Discovered 日本語 "],
    created_at: ["integer", String(clock.value)],
    updated_at: ["integer", String(clock.value)],
  });
  expect(after.rows.filter((row) => row !== added)).toEqual(before.rows);
  expect(after.local).toEqual(before.local);
  expect(Object.values(group.generated)).toEqual([clock]);
  await f.history!.verify();
});
it.each([false, true])(
  "recreates unplaced identity without resolving a namespace (no namespaces=%s)",
  async (noNamespaces) => {
    const f = await fixture(true, noNamespaces);
    await f.run({ input: { namespaceId: null, name: "" } });
    const [row] = await f.db.values(
      sql`SELECT namespace_id,scope_id,name FROM taskspace WHERE id='target'`,
    );
    expect([row[0], row[1], row[2]]).toEqual([null, null, ""]);
    await f.history!.verify();
  },
);
it("preserves whitespace in existing marker IDs and names", async () => {
  const f = await fixture();
  await f.run({ taskspaceId: " historical ", input: { namespaceId: "other", name: "  " } });
  const [row] = await f.db.values(sql`SELECT id,name FROM taskspace WHERE id=' historical '`);
  expect([row[0], row[1]]).toEqual([" historical ", "  "]);
});
it("records an epoch-zero creation clock without a fallback", async () => {
  const f = await fixture();
  f.now.mockReturnValue(0);
  const group = await f.root({
    args: { taskspaceId: "target" },
    body: { namespaceId: "n", name: "Epoch zero" },
  });
  const [row] = await f.db.values(
    sql`SELECT created_at,updated_at FROM taskspace WHERE id='target'`,
  );
  expect([row[0], row[1]]).toEqual([0, 0]);
  expect(Object.values(group.generated)).toEqual([{ type: "clock", value: 0 }]);
  await f.history!.verify();
});
it("updates local observations before capture publication in the same commit", async () => {
  const f = await fixture(),
    order: string[] = [];
  f.history!.publication.run = async (tx) => {
    const [row] = await tx.values(
      sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id='target'`,
    );
    expect([row[0], row[1]]).toEqual(["host/discovered", "0"]);
    order.push("capture");
  };
  await f.run({
    completeLocal: async (tx) => {
      expect((await tx.values(sql`SELECT id FROM taskspace WHERE id='target'`)).length).toBe(1);
      order.push("local");
      await tx.run(
        sql`UPDATE taskspace_local SET path='host/discovered',last_seen_at=0 WHERE taskspace_id='target'`,
      );
    },
  });
  expect(order).toEqual(["local", "capture"]);
  await f.history!.verify();
});
it("replays the recorded placement and clock without local attachment work or default selection", async () => {
  const origin = await fixture(),
    group = await origin.run({
      completeLocal: async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='origin' WHERE taskspace_id='target'`);
      },
    });
  const destination = await fixture(true, false, async (db) => {
      await db.run(sql`UPDATE namespace SET is_default=0`);
      await db.run(sql`UPDATE namespace SET is_default=1 WHERE id='other'`);
    }),
    before = await destination.local();
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  const replay = await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: destination.registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  expect(replay.invocation).toEqual(group.invocation);
  const [row] = await destination.db.values(
    sql`SELECT namespace_id,name,created_at,updated_at FROM taskspace WHERE id='target'`,
  );
  const clock = Object.values(group.generated).find((binding) => binding.type === "clock")!;
  expect([row[0], row[1], row[2], row[3]]).toEqual([
    "n",
    " Discovered 日本語 ",
    clock.value,
    clock.value,
  ]);
  expect(await destination.local()).toEqual(before);
  await destination.history!.verify();
});
it("refuses replay when the selected namespace disappeared without choosing a replacement", async () => {
  const origin = await fixture(),
    group = await origin.run(),
    target = await fixture(true, false, async (db) => {
      await db.run(sql`DELETE FROM namespace WHERE id='n'`);
    });
  const before = await target.state();
  await expect(
    withActionReplayTransaction(target.db, (session) =>
      session.replay({
        schemaVersion: migrations.at(-1)!.idx,
        registry: target.registry(),
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...target.persistence(),
      }),
    ),
  ).rejects.toThrow();
  expect(await target.state()).toEqual(before);
});
it("refuses replay without its bound creation clock and preserves the supplied binding map", async () => {
  const f = await fixture(),
    before = await f.state(),
    bindings: ActionBindingMap = {};
  await expect(
    withActionReplayTransaction(f.db, (session) =>
      session.replay({
        schemaVersion: migrations.at(-1)!.idx,
        registry: f.registry(),
        invocation: {
          id: "missing-clock",
          kind: "taskspaces.reattach",
          contractVersion: 6,
          input: { args: { taskspaceId: "target" }, body: { namespaceId: null, name: "Exact" } },
        },
        bindings: createActionBindings({ mode: "replay", bindings }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence(),
      }),
    ),
  ).rejects.toThrow();
  expect(bindings).toEqual({});
  expect(await f.state()).toEqual(before);
});
it("owns input, routing, context and local callbacks before action entry", async () => {
  const f = await fixture(),
    other = await fixture(false),
    otherBefore = await other.state();
  const completeLocal = vi.fn(async () => {}),
    changedLocal = vi.fn(async () => {
      throw Error("Changed local callback");
    });
  const options = {
    db: f.db,
    context: { ...value },
    taskspaceId: "target",
    input: { namespaceId: "n", name: "Owned" },
    completeLocal,
  };
  f.history!.after.enter = async () => {
    options.input.name = "Changed";
    options.input.namespaceId = "other";
    Object.assign(options, {
      db: other.db,
      taskspaceId: "retained",
      context: { ...value, contentMax: 0 },
      completeLocal: changedLocal,
    });
  };
  const group = await reattachTaskspaceWithActions(options);
  expect(group.invocation.input).toEqual({
    args: { taskspaceId: "target" },
    body: { namespaceId: "n", name: "Owned" },
  });
  expect(completeLocal).toHaveBeenCalledTimes(1);
  expect(changedLocal).not.toHaveBeenCalled();
  expect(await other.state()).toEqual(otherBefore);
  await f.history!.verify();
});
it("captures ordinary reattachment with a UUIDv7 root and one shared creation time", async () => {
  const f = await fixture(),
    group = await f.run();
  expect(group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  const clock = Object.values(group.generated).find((binding) => binding.type === "clock")!;
  expect(Object.values(group.generated)).toEqual([clock]);
  const [row] = await f.db.values(
    sql`SELECT created_at,updated_at FROM taskspace WHERE id='target'`,
  );
  expect([row[0], row[1]]).toEqual([clock.value, clock.value]);
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it("requires a host before reattachment or local completion", async () => {
  const f = await fixture(false),
    before = await f.state(),
    completeLocal = vi.fn(async () => {});
  await expect(f.run({ completeLocal })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  expect(completeLocal).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("ignores the removed recording option for reattachment", async () => {
  const f = await fixture(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  const options = {
    db: f.db,
    context: value,
    taskspaceId: "target",
    input: { namespaceId: "n", name: "Owned" },
  };
  Object.defineProperty(options, "recording", { get: getter });
  await reattachTaskspaceWithActions(options);
  expect(getter).not.toHaveBeenCalled();
  await f.history!.verify();
});
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors for reattachment",
  async (hook) => {
    const f = await fixture(),
      before = await f.state();
    const failure = Object.assign(Error("Capture unique refusal"), {
      code: "SQLITE_CONSTRAINT_UNIQUE",
    });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(f.run()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each(["insert", "local", "publication", "commit"])(
  "rolls back %s failure and retries with fresh bindings",
  async (stage) => {
    const f = await fixture();
    let connection = f.db;
    if (stage === "insert")
      f.history!.after.enter = async (tx) => {
        await tx.run(
          sql`CREATE TRIGGER refuse_reattach BEFORE INSERT ON taskspace BEGIN SELECT RAISE(ABORT,'refused identity'); END`,
        );
      };
    if (stage === "publication")
      f.history!.publication.run = async () => {
        throw Error("Publication refused");
      };
    if (stage === "commit") {
      connection = commitRefusal(f.db);
      bindCapturedServiceFixture(connection);
    }
    const before = await f.state(),
      attempt = f.run({
        db: connection,
        completeLocal: async (tx) => {
          await tx.run(
            sql`UPDATE taskspace_local SET path='changed',last_seen_at=0 WHERE taskspace_id='target'`,
          );
          if (stage === "local") throw Error("Local refused");
        },
      });
    if (stage === "insert") await expectSqlRefusal(attempt, "refused identity");
    else
      await expect(attempt).rejects.toThrow(
        stage === "local"
          ? "Local refused"
          : stage === "publication"
            ? "Publication refused"
            : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.publication.run = undefined;
    await f.run();
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
it("rolls back a portable clock failure and retries with fresh bindings", async () => {
  const f = await fixture(),
    before = await f.state();
  f.now.mockImplementationOnce(() => {
    throw Error("Clock refused");
  });
  const input = {
    args: { taskspaceId: "target" },
    body: { namespaceId: "n", name: "Clock retry" },
  };
  await expect(f.root(input)).rejects.toThrow("Clock refused");
  expect(await f.state()).toEqual(before);
  const group = await f.root(input);
  expect(Object.values(group.generated)).toEqual([{ type: "clock", value: stamp }]);
  expect(f.allocate).not.toHaveBeenCalled();
  await f.history!.verify();
});
it.each(["enter", "leave", "complete"] as const)(
  "preserves %s capture errors by identity",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = new ValidationError("Capture refused");
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(f.run()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  { args: {} },
  { args: { taskspaceId: 1 }, body: { namespaceId: null, name: "A" } },
  { args: { taskspaceId: "target", namespaceId: "n" }, body: { namespaceId: null, name: "A" } },
  { args: { taskspaceId: "target" } },
  ...[
    {},
    { namespaceId: "n" },
    { namespaceId: null, name: 7 },
    { namespaceId: "", name: "A" },
    { namespaceId: 1, name: "A" },
    { namespaceId: "missing", name: "A" },
    { namespaceId: null, name: "A", path: "local" },
    { namespaceId: null, name: "A", scopeId: "scope" },
    { namespaceId: null, name: "A", createdAt: 1 },
  ].map((body) => ({ args: { taskspaceId: "target" }, body })),
])("refuses malformed identity envelope %# without clock allocation or writes", async (input) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.root(input)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect(f.now).not.toHaveBeenCalled();
  expect(f.allocate).not.toHaveBeenCalled();
});
it.each(["", null, 7])("refuses invalid helper identity %s before entry", async (taskspaceId) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ taskspaceId: taskspaceId as string })).rejects.toThrow(
    "Taskspace ID is required",
  );
  expect(await f.state()).toEqual(before);
});
it("rejects accessors without invoking them and invalid local callbacks before entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    getter = vi.fn(() => "Unsafe"),
    input = { namespaceId: null };
  Object.defineProperty(input, "name", { enumerable: true, get: getter });
  await expect(f.run({ input: input as TaskspaceReattachInput })).rejects.toThrow();
  expect(getter).not.toHaveBeenCalled();
  await expect(f.run({ completeLocal: 1 as never })).rejects.toThrow(
    "Invalid local completion hook",
  );
  expect(await f.state()).toEqual(before);
});
it("keeps an existing identity and retained metadata after a duplicate refusal", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ taskspaceId: "retained" })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.run();
  await f.history!.verify();
});
it("keeps contracts 1–5 unchanged and selects version 6 from schema 39", () => {
  const handlers = recovery();
  const older = [
      createServiceActionRegistryV1(handlers),
      createServiceActionRegistryV2(handlers),
      createServiceActionRegistryV3(handlers),
      createServiceActionRegistryV4(handlers),
      createServiceActionRegistryV5(handlers),
    ],
    current = createServiceActionRegistryV6(handlers),
    catalog = createActionRegistryCatalog([...older, current]);
  expect(ACTION_CONTRACT_VERSION_V6).toBe(6);
  expect(Object.isFrozen(actionContractsV6)).toBe(true);
  expect(actionContractsV6["taskspaces.reattach"]).toBe("syncable");
  expect("taskspaces.reattach" in actionContractsV5).toBe(false);
  for (const [kind, eligibility] of Object.entries(actionContractsV5))
    expect(actionContractsV6[kind as keyof typeof actionContractsV6]).toBe(eligibility);
  for (const registry of older)
    expect(() => registry.assertSyncable("taskspaces.reattach")).toThrow("Unknown action kind");
  expect(catalog.select(5, 39)).toBe(older[4]);
  expect(catalog.select(6, 39)).toBe(current);
  expect(() => catalog.select(6, 38)).toThrow();
});
it.each([20, 38, migrations.at(-1)!.idx + 1])(
  "rejects unsupported schema %s before clocks",
  async (schema) => {
    const f = await fixture(),
      before = await f.state();
    await expect(
      f.root(
        { args: { taskspaceId: "target" }, body: { namespaceId: null, name: "A" } },
        6,
        schema,
      ),
    ).rejects.toThrow("not supported");
    expect(await f.state()).toEqual(before);
    expect(f.now).not.toHaveBeenCalled();
  },
);
it("refuses version 5 roots and composition children before allocation", async () => {
  const f = await fixture(),
    before = await f.state(),
    input = { args: { taskspaceId: "target" }, body: { namespaceId: null, name: "A" } };
  await expect(f.root(input, 5)).rejects.toThrow();
  await expect(
    composeActionsV5({
      db: f.db,
      id: "reattach-old-contract-root",
      registry: createServiceActionRegistryV5(recovery()),
      schemaVersion: migrations.at(-1)!.idx,
      value,
      bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
      ...f.persistence("old-contract"),
      readers: {},
      operation: async (actions) => {
        await actions.dispatch(["reattach"], "taskspaces.reattach" as never, input as never);
      },
    }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect(f.now).not.toHaveBeenCalled();
  expect(f.allocate).not.toHaveBeenCalled();
});
it("requires an execution scope for registry handlers", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    withTx(f.db, (db) =>
      f.registry().execute(
        "taskspaces.reattach",
        { args: { taskspaceId: "target" }, body: { namespaceId: null, name: "A" } },
        {
          context: { actions: undefined as never, db, value },
          bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
        },
      ),
    ),
  ).rejects.toBeInstanceOf(ActionScopeRequiredError);
  expect(await f.state()).toEqual(before);
});
it("rolls back earlier children when a later identity failure is caught", async () => {
  const f = await fixture(),
    before = await f.state();
  let id = 0;
  await expect(
    composeActionsV6({
      db: f.db,
      id: "reattach-compose-root",
      registry: f.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      value,
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => `child-${++id}`,
        now: f.now,
      }),
      ...f.persistence("compose-failure"),
      readers: {},
      operation: async (actions) => {
        await actions.dispatch(["first"], "taskspaces.reattach", {
          args: { taskspaceId: "target" },
          body: { namespaceId: null, name: "A" },
        });
        try {
          await actions.dispatch(["second"], "taskspaces.reattach", {
            args: { taskspaceId: "retained" },
            body: { namespaceId: null, name: "B" },
          });
        } catch {}
      },
    }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.run();
  await f.history!.verify();
});
it("records and replays nested version 6 composition while retaining destination metadata", async () => {
  const origin = await fixture();
  let id = 0;
  const group = await composeActionsV6({
    db: origin.db,
    id: "reattach-nested-root",
    registry: origin.registry(),
    schemaVersion: migrations.at(-1)!.idx,
    value,
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => `nested-${++id}`,
      now: origin.now,
    }),
    ...origin.persistence("nested"),
    readers: {},
    operation: async (actions) => {
      await actions.dispatch(["nested"], "system.compose", {
        args: {},
        body: {
          children: [
            {
              id: "nested-2",
              path: ["reattach"],
              kind: "taskspaces.reattach",
              input: {
                args: { taskspaceId: "target" },
                body: { namespaceId: "n", name: "Nested" },
              },
            },
          ],
        },
      });
    },
  });
  expect(group.executions.map((row) => row.kind)).toEqual([
    "system.compose",
    "system.compose",
    "taskspaces.reattach",
  ]);
  const target = await fixture(),
    before = await target.local();
  await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: target.registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect((await target.state()).rows).toEqual((await origin.state()).rows);
  expect(await target.local()).toEqual(before);
  await target.history!.verify();
});
it("keeps public standalone reattachment shared-only", async () => {
  const f = await fixture(false, true),
    before = await f.local();
  expect(
    await taskspaces.reattach(f.db, value, "target", { namespaceId: null, name: "Exact" }),
  ).toEqual({ ok: true });
  expect(await f.local()).toEqual(before);
});

const sharedCliPreparations = [
  { version: 3, prepare: prepareCliReferenceAction },
  { version: 4, prepare: prepareCliReferenceActionV4 },
  { version: 5, prepare: prepareCliReferenceActionV5 },
  { version: 6, prepare: prepareCliReferenceActionV6 },
  { version: 8, prepare: prepareCliReferenceActionV8 },
] as const;
for (const test of sharedCliPreparations) {
  it(`shared CLI execution refuses an unbound contract ${test.version} before executing`, async () => {
    const f = await fixture(false),
      before = await f.state(),
      runtime = test.prepare(value),
      execute = vi.fn(async () => {
        throw Error("Uncaptured execution");
      });
    expect(() => runHostedCliAction(f.db, runtime, execute)).toThrow(
      "Managed CLI writes require an enrolled action host",
    );
    expect(execute).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  });
  it(`shared CLI execution captures contract ${test.version} with a host installed after preparation`, async () => {
    const f = await fixture(false),
      before = await f.state(),
      context = { ...value },
      runtime = test.prepare(context),
      next = test.prepare(value);
    context.canvasWidth = 1;
    expect(runtime.value.canvasWidth).toBe(value.canvasWidth);
    expect(Object.isFrozen(runtime)).toBe(true);
    expect(runtime.id).not.toBe(next.id);
    expect(runtime.bindings).not.toBe(next.bindings);
    expect(await f.state()).toEqual(before);
    const history = bindCapturedServiceFixture(f.db);
    await history.initialize();
    const group = await runHostedCliAction(f.db, runtime, (persistence: CompositionPersistence) =>
      runActionGroup({
        db: f.db,
        ...runtime,
        ...persistence,
        invocation: {
          id: runtime.id,
          kind: "namespaces.rename",
          contractVersion: test.version,
          input: { args: { namespaceId: "n" }, body: { name: " Owned " } },
        },
        createContext: (actions, db) => ({ actions, db, value: runtime.value }),
      }),
    );
    expect(group.invocation.contractVersion).toBe(test.version);
    expect(Object.values(group.generated)).toEqual([]);
    expect((await f.db.values(sql`SELECT name FROM namespace WHERE id='n'`))[0][0]).toBe("Owned");
    expect((await readActionHistoryRoot(f.db, group.invocation.id))!.root.input).toEqual(
      group.invocation.input,
    );
    await history.verify();
  });
}
it("shared CLI execution refuses copied runtimes before invoking the action", async () => {
  const f = await fixture(),
    before = await f.state(),
    runtime = prepareCliReferenceActionV6(value),
    execute = vi.fn(async () => {
      throw Error("Copied runtime executed");
    });
  expect(() => runHostedCliAction(f.db, { ...runtime }, execute)).toThrow(
    "CLI execution requires its prepared action runtime",
  );
  expect(execute).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
for (const version of [3, 6] as const) {
  const prepare = (completeLocal: (tx: Tx) => Promise<void>) =>
    version === 3
      ? prepareCliReferenceAction(value, undefined, completeLocal)
      : prepareCliReferenceActionV6(value, completeLocal);
  it(`shared CLI execution owns contract ${version} completion and leaves it outside replay`, async () => {
    const f = await fixture();
    let completions = 0;
    let completeLocal = async (tx: Tx) => {
      completions++;
      await tx.run(
        sql`UPDATE taskspace_local SET path='local/completed' WHERE taskspace_id='target'`,
      );
    };
    const runtime = prepare(completeLocal);
    completeLocal = async () => {
      throw Error("Changed completion");
    };
    const group = await runHostedCliAction(f.db, runtime, (persistence) =>
      runActionGroup({
        db: f.db,
        ...runtime,
        ...persistence,
        invocation: {
          id: runtime.id,
          kind: "namespaces.rename",
          contractVersion: version,
          input: { args: { namespaceId: "n" }, body: { name: "Completed" } },
        },
        createContext: (actions, db) => ({ actions, db, value: runtime.value }),
      }),
    );
    expect(completions).toBe(1);
    expect(
      (await f.db.values(sql`SELECT path FROM taskspace_local WHERE taskspace_id='target'`))[0][0],
    ).toBe("local/completed");
    const destination = await fixture(),
      before = await destination.local();
    await withActionReplayTransaction(destination.db, (session) =>
      session.replay({
        registry: runtime.registry,
        schemaVersion: runtime.schemaVersion,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value: runtime.value }),
        ...destination.persistence("shared-cli-replay"),
      }),
    );
    expect(await destination.local()).toEqual(before);
    expect(completions).toBe(1);
    await f.history!.verify();
    await destination.history!.verify();
  });
  it(`shared CLI execution retains contract ${version} completion errors and rolls back local SQL`, async () => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Local unique refusal"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
    const runtime = prepare(async (tx) => {
      await tx.run(
        sql`UPDATE taskspace_local SET path='local/changed' WHERE taskspace_id='target'`,
      );
      throw failure;
    });
    await expect(
      runHostedCliAction(f.db, runtime, (persistence) =>
        runActionGroup({
          db: f.db,
          ...runtime,
          ...persistence,
          invocation: {
            id: runtime.id,
            kind: "namespaces.rename",
            contractVersion: version,
            input: { args: { namespaceId: "n" }, body: { name: "Refused" } },
          },
          createContext: (actions, db) => ({ actions, db, value: runtime.value }),
        }),
      ),
    ).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  });
}
