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
  type CompositionPersistence,
  type ActionBindingMap,
} from "@kozane/core/actions";
import { createServiceContext, withTx } from "@kozane/core/database";
import { taskspaces, type TaskspaceReattachInput } from "@kozane/core/services";
import {
  createServiceActionRegistryV1,
  createServiceActionRegistryV2,
} from "../../../../core/src/actions/service-registry.js";
import { createActionRegistryCatalog } from "../../../../core/src/actions/registry.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { createTestDB } from "../../test-utils/db.js";
import {
  captureApplicationRows,
  installCapturePrototype,
} from "../../test-utils/action-capture.js";
import { reattachTaskspaceWithActions } from "./taskspace-reattach-action.js";
import { prepareCliReferenceActionV6, type CliActionRecording } from "./reference-action.js";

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
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => {
    throw Error("Reattachment must not allocate IDs");
  });
  const now = vi.fn(() => stamp);
  const persistence = (run = "reattach"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(run);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => ({
    id: "reattach-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (overrides: Partial<Parameters<typeof reattachTaskspaceWithActions>[0]> = {}) =>
    reattachTaskspaceWithActions({
      db,
      context: value,
      taskspaceId: "target",
      input: { namespaceId: noNamespaces ? null : "n", name: " Discovered 日本語 " },
      recording: captured ? recording() : undefined,
      ...overrides,
    });
  const local = async () => {
    const output: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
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
    runs: history ? await history.runs() : [],
    marker: history ? await history.marker() : [],
  });
  const registry = () => createServiceActionRegistryV6(recovery());
  const root = (input: unknown, version = 6, schemaVersion = 39) =>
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
    recording,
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
    id: "reattach-root",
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
  expect(added.row).toEqual({
    id: ["text", "target"],
    namespace_id: ["text", "n"],
    scope_id: ["null"],
    name: ["text", " Discovered 日本語 "],
    created_at: ["integer", String(stamp)],
    updated_at: ["integer", String(stamp)],
  });
  expect(after.rows.filter((row) => row !== added)).toEqual(before.rows);
  expect(after.local).toEqual(before.local);
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).toHaveBeenCalledTimes(1);
  expect(Object.values(group.generated)).toEqual([{ type: "clock", value: stamp }]);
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
  const group = await f.run();
  const [row] = await f.db.values(
    sql`SELECT created_at,updated_at FROM taskspace WHERE id='target'`,
  );
  expect([row[0], row[1]]).toEqual([0, 0]);
  expect(Object.values(group.generated)).toEqual([{ type: "clock", value: 0 }]);
  await f.history!.verify();
});
it("updates local observations before capture publication in the same commit", async () => {
  const f = await fixture(),
    recording = f.recording(),
    complete = recording.persistence.complete,
    order: string[] = [];
  Object.assign(recording.persistence, {
    complete: async (...args: Parameters<typeof complete>) => {
      const [row] = await args[0].values(
        sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id='target'`,
      );
      expect([row[0], row[1]]).toEqual(["host/discovered", "0"]);
      order.push("capture");
      await complete(...args);
    },
  });
  await f.run({
    recording,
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
      schemaVersion: 39,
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
  expect([row[0], row[1], row[2], row[3]]).toEqual(["n", " Discovered 日本語 ", stamp, stamp]);
  expect(await destination.local()).toEqual(before);
  expect(destination.now).not.toHaveBeenCalled();
  expect(destination.allocate).not.toHaveBeenCalled();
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
        schemaVersion: 39,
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
        schemaVersion: 39,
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
it("owns input, routing, context and local and capture callbacks before action entry", async () => {
  const f = await fixture(),
    other = await fixture(false),
    otherBefore = await other.state(),
    recording = f.recording(),
    enter = recording.persistence.enter;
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
    recording,
  };
  Object.assign(recording.persistence, {
    enter: async (...args: Parameters<typeof enter>) => {
      await enter(...args);
      options.input.name = "Changed";
      options.input.namespaceId = "other";
      Object.assign(options, {
        db: other.db,
        taskspaceId: "retained",
        context: { ...value, contentMax: 0 },
        completeLocal: changedLocal,
        recording: undefined,
      });
      Object.assign(recording.persistence, {
        complete: async () => {
          throw Error("Changed completion");
        },
      });
    },
  });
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
it("uses an ordinary UUIDv7 root and one shared creation time without installing history", async () => {
  const f = await fixture(false),
    group = await f.run();
  expect(group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(Object.values(group.generated)).toHaveLength(1);
  const [row] = await f.db.values(
    sql`SELECT created_at=updated_at FROM taskspace WHERE id='target'`,
  );
  expect(row[0]).toBe(1);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
it.each(["enter", "leave", "complete"] as const)(
  "requires complete recording hooks before entry (%s)",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording();
    Object.assign(recording.persistence, { [hook]: undefined });
    await expect(f.run({ recording })).rejects.toThrow(
      "CLI recording requires enter, leave and complete hooks",
    );
    expect(await f.state()).toEqual(before);
    expect(f.now).not.toHaveBeenCalled();
  },
);
it("refuses guarded ordinary writes without capture hooks", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ recording: undefined })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(["insert", "local", "publication", "commit", "clock"])(
  "rolls back %s failure and retries with fresh bindings",
  async (stage) => {
    const f = await fixture(),
      recording = f.recording();
    if (stage === "insert")
      await f.db.run(
        sql`CREATE TRIGGER refuse_reattach BEFORE INSERT ON taskspace BEGIN SELECT RAISE(ABORT,'refused identity'); END`,
      );
    if (stage === "commit") {
      await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    if (stage === "clock")
      f.now.mockImplementationOnce(() => {
        throw Error("Clock refused");
      });
    if (stage === "publication" || stage === "commit") {
      const complete = recording.persistence.complete;
      Object.assign(recording.persistence, {
        complete: async (...args: Parameters<typeof complete>) => {
          await complete(...args);
          if (stage === "publication") throw Error("Publication refused");
          await args[0].run(sql`INSERT INTO deferred_child VALUES('missing')`);
        },
      });
    }
    const before = await f.state();
    await expect(
      f.run({
        recording,
        completeLocal: async (tx) => {
          await tx.run(
            sql`UPDATE taskspace_local SET path='changed',last_seen_at=0 WHERE taskspace_id='target'`,
          );
          if (stage === "local") throw Error("Local refused");
        },
      }),
    ).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (stage === "insert") await f.db.run(sql`DROP TRIGGER refuse_reattach`);
    await f.run();
    await f.history!.verify();
    expect(f.allocate).not.toHaveBeenCalled();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves %s capture errors by identity",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      original = recording.persistence[hook],
      failure = new ValidationError("Capture refused");
    Object.assign(recording.persistence, {
      [hook]: async (...args: never[]) => {
        await (original as (...args: never[]) => Promise<void>)(...args);
        throw failure;
      },
    });
    await expect(f.run({ recording })).rejects.toBe(failure);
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
it("keeps contracts 1–5 unchanged and pins version 6 to schema 39", () => {
  const handlers = recovery(),
    recover = async () => {};
  const older = [
      createServiceActionRegistryV1({
        ...handlers,
        "taskspaces.create": { recover },
        "taskspaces.rename": { recover },
        "taskspaces.remove": { recover },
      }),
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
      ...prepareCliReferenceActionV6(value, f.recording()),
      registry: createServiceActionRegistryV5(recovery()),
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
      ...prepareCliReferenceActionV6(value, {
        ...f.recording(),
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => `child-${++id}`,
          now: f.now,
        }),
      }),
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
    ...prepareCliReferenceActionV6(value, {
      ...origin.recording(),
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => `nested-${++id}`,
        now: origin.now,
      }),
    }),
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
      schemaVersion: 39,
      registry: target.registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect((await target.state()).rows).toEqual((await origin.state()).rows);
  expect(await target.local()).toEqual(before);
  expect(target.now).not.toHaveBeenCalled();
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
