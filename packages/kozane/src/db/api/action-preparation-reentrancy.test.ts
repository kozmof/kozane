import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import type { DB, Tx } from "../../../../core/src/database.js";
import {
  actionBindingPath,
  createActionBindings,
  type ActionBindings,
} from "../../../../core/src/actions/bindings.js";
import {
  runActionGroup,
  type ActionFrameAccess,
  type ActionExecutionRecord,
} from "../../../../core/src/actions/execution.js";
import { withActionReplayTransaction } from "../../../../core/src/actions/replay.js";
import {
  defineActionRegistry,
  type ActionHandlerContext,
} from "../../../../core/src/actions/registry.js";

interface Context {
  db: Tx;
  actions: ActionFrameAccess;
}
type Execution = ActionHandlerContext<Context>;
async function fixture(operation: (execution: Execution) => Promise<unknown>) {
  const db = (await createTestDB()) as unknown as DB;
  for (const table of ["preparation_value", "preparation_entry", "preparation_group"])
    await db.run(sql.raw(`CREATE TABLE ${table}(id TEXT PRIMARY KEY)`));
  const child = vi.fn(async () => undefined);
  const registry = defineActionRegistry<{ root: {}; noop: {} }, Context>({
    contractVersion: 1,
    schemaVersions: [19],
    definitions: {
      root: {
        eligibility: "syncable",
        prepare: () => ({}),
        replay: async (_input, execution) => {
          await execution.context.db.run(sql`INSERT INTO preparation_value VALUES('before')`);
          return operation(execution);
        },
      },
      noop: { eligibility: "syncable", prepare: () => ({}), replay: child },
    },
  });
  const complete = vi.fn(async (tx: Tx) => {
    await tx.run(sql`INSERT INTO preparation_group VALUES('root')`);
  });
  const run = (provider?: ActionBindings) => {
    let next = 0;
    return runActionGroup({
      db,
      registry,
      schemaVersion: 19,
      invocation: { id: "root", kind: "root", contractVersion: 1, input: {} },
      bindings:
        provider ??
        createActionBindings({
          mode: "record",
          now: () => 123,
          allocateId: () => `fresh-${++next}`,
        }),
      createContext: (actions, db) => ({ actions, db }),
      enter: async (tx, action) => {
        await tx.run(sql`INSERT INTO preparation_entry VALUES(${action.id})`);
      },
      complete,
    });
  };
  const state = async () =>
    Promise.all(
      ["preparation_value", "preparation_entry", "preparation_group"].map((table) =>
        db
          .select({ id: sql<string>`id` })
          .from(sql.raw(table))
          .orderBy(sql`id`),
      ),
    );
  return { db, run, state, child, complete, registry };
}
const cases = [
  ...(["child", "input", "path"] as const).flatMap((phase) =>
    (["child", "sql", "allocation"] as const).map((target) => [phase, target] as const),
  ),
  ["entity", "child"],
  ["clock", "child"],
] as const;
it.each(cases)(
  "rolls back caught reentrant %s preparation through %s and permits a fresh retry",
  async (phase, target) => {
    let held: Execution,
      armed = true,
      next = 0;
    const pending: Promise<unknown>[] = [];
    const caught = vi.fn();
    const reenter = () => {
      if (!armed) return;
      armed = false;
      try {
        if (target === "child") pending.push(held.context.actions.child(["nested"], "noop", {}));
        if (target === "sql")
          pending.push(held.context.db.run(sql`INSERT INTO preparation_value VALUES('reentered')`));
        if (target === "allocation") held.bindings.entityId("nested-allocation");
      } catch (cause) {
        caught(cause);
      }
    };
    const allocateId = vi.fn(() => {
      const id = `allocated-${++next}`;
      if (phase === "entity" || phase === "child") reenter();
      return id;
    });
    const now = vi.fn(() => {
      if (phase === "clock") reenter();
      return 123;
    });
    const provider = createActionBindings({ mode: "record", allocateId, now });
    const f = await fixture(async (execution) => {
      held = execution;
      pending.length = 0;
      try {
        if (phase === "entity") execution.bindings.entityId("outer");
        else if (phase === "clock") execution.bindings.clock("outer");
        else {
          const input =
            phase === "input"
              ? new Proxy(
                  {},
                  {
                    ownKeys: () => {
                      reenter();
                      return [];
                    },
                  },
                )
              : {};
          const path = ["outer"];
          if (phase === "path")
            Object.defineProperty(path, Symbol.iterator, {
              value: function* () {
                reenter();
                yield "outer";
              },
            });
          await execution.context.actions.child(path, "noop", input);
        }
      } catch (cause) {
        caught(cause);
      }
      for (const work of pending) await work.catch(caught);
    });
    await expect(f.run(provider)).rejects.toThrow("does not own the execution frame");
    expect(caught).toHaveBeenCalled();
    expect(f.child).not.toHaveBeenCalled();
    expect(f.complete).not.toHaveBeenCalled();
    expect(await f.state()).toEqual([[], [], []]);
    if (phase === "input" || phase === "path") expect(allocateId).not.toHaveBeenCalled();
    if (phase === "child") expect(allocateId).toHaveBeenCalledOnce();
    await expect(f.run(provider)).rejects.toThrow("Binding provider has already been used");
    await expect(f.run()).resolves.toBeDefined();
    expect((await f.state())[0]).toEqual([{ id: "before" }]);
    expect(f.complete).toHaveBeenCalledOnce();
  },
);

it("keeps provider-side allocations at other paths available during a scoped allocation", async () => {
  let provider: ActionBindings;
  const now = vi.fn(() => 123);
  provider = createActionBindings({
    mode: "record",
    now,
    allocateId: () => `entity-${provider.clock("host-clock")}`,
  });
  const f = await fixture(async ({ bindings }) => bindings.entityId("entity"));
  const group = await f.run(provider);
  expect(group.result).toBe("entity-123");
  expect(group.generated["host-clock"]).toEqual({ type: "clock", value: 123 });
  expect(group.executions[0].generated).not.toHaveProperty("host-clock");
  expect(now).toHaveBeenCalledOnce();
});

it.each(
  (["record", "replay"] as const).flatMap((mode) =>
    (["input", "enter", "handler"] as const).map((phase) => [mode, phase] as const),
  ),
)("retains the checked registry during %s %s mutation", async (mode, phase) => {
  let mutate = () => {};
  const f = await fixture(async ({ context }) => {
    if (phase === "handler") mutate();
    await context.actions.child(["child"], "noop", {});
    return "original";
  });
  const replacement = vi.fn(async () => "replacement"),
    reject = vi.fn(() => {
      throw Error("Changed eligibility");
    });
  const registry = { ...f.registry };
  mutate = () =>
    Object.assign(registry, {
      contractVersion: 99,
      supportsSchema: () => false,
      assertSyncable: reject,
      execute: replacement,
      replay: replacement,
    });
  const input =
    phase === "input"
      ? new Proxy(
          {},
          {
            ownKeys: () => {
              mutate();
              return [];
            },
          },
        )
      : {};
  const bindings =
    mode === "record"
      ? createActionBindings({ mode, allocateId: () => "retained-child", now: () => 123 })
      : createActionBindings({
          mode,
          bindings: {
            [actionBindingPath("noop", "root", "root", "child", "child")]: {
              type: "child-id",
              value: "retained-child",
            },
          },
        });
  const options = {
    registry,
    schemaVersion: 19,
    bindings,
    invocation: { id: "root", kind: "root", contractVersion: 1, input },
    createContext: (actions: ActionFrameAccess, db: Tx) => ({ actions, db }),
    enter: async (tx: Tx, entry: Omit<ActionExecutionRecord, "generated">) => {
      if (phase === "enter" && entry.parentId === null) mutate();
      await tx.run(sql`INSERT INTO preparation_entry VALUES(${entry.id})`);
    },
    complete: f.complete,
  };
  const group =
    mode === "record"
      ? await runActionGroup({ ...options, db: f.db })
      : await withActionReplayTransaction(f.db, (session) => session.replay(options));
  expect(group.result).toBe("original");
  expect(group.invocation.contractVersion).toBe(1);
  expect(group.executions.map((entry) => [entry.kind, entry.contractVersion])).toEqual([
    ["root", 1],
    ["noop", 1],
  ]);
  expect(f.child).toHaveBeenCalledOnce();
  expect(replacement).not.toHaveBeenCalled();
  expect(reject).not.toHaveBeenCalled();
  expect(await f.state()).toEqual([
    [{ id: "before" }],
    [{ id: "retained-child" }, { id: "root" }],
    [{ id: "root" }],
  ]);
});

it.each(["record", "replay"] as const)(
  "reads %s registry fields once and preserves their receiver",
  async (mode) => {
    const f = await fixture(async ({ context }) => {
      await context.actions.child(["child"], "noop", {});
    });
    const registry = { ...f.registry };
    const methods = {
      supportsSchema: vi.fn(function (this: typeof registry, schema: number) {
        expect(this).toBe(registry);
        return f.registry.supportsSchema(schema);
      }),
      assertSyncable: vi.fn(function (this: typeof registry, kind: string) {
        expect(this).toBe(registry);
        return f.registry.assertSyncable(kind);
      }),
      execute: vi.fn(function (
        this: typeof registry,
        ...args: Parameters<typeof f.registry.execute>
      ) {
        expect(this).toBe(registry);
        return f.registry.execute(...args);
      }),
      replay: vi.fn(function (
        this: typeof registry,
        ...args: Parameters<typeof f.registry.replay>
      ) {
        expect(this).toBe(registry);
        return f.registry.replay(...args);
      }),
    };
    const getters = Object.entries(methods).map(([key, method]) => {
      const get = vi
        .fn()
        .mockReturnValueOnce(method)
        .mockImplementation(() => {
          throw Error("Registry method reread");
        });
      Object.defineProperty(registry, key, { get });
      return get;
    });
    const version = vi.fn().mockReturnValueOnce(1).mockReturnValue(99);
    Object.defineProperty(registry, "contractVersion", { get: version });
    const options = {
      db: f.db,
      registry,
      schemaVersion: 19,
      invocation: { id: "root", kind: "root", contractVersion: 1, input: {} },
      bindings:
        mode === "record"
          ? createActionBindings({ mode, allocateId: () => "retained-child", now: () => 123 })
          : createActionBindings({
              mode,
              bindings: {
                [actionBindingPath("noop", "root", "root", "child", "child")]: {
                  type: "child-id",
                  value: "retained-child",
                },
              },
            }),
      createContext: (actions: ActionFrameAccess, db: Tx) => ({ actions, db }),
      complete: f.complete,
    };
    const group =
      mode === "record"
        ? await runActionGroup(options)
        : await withActionReplayTransaction(f.db, (session) => session.replay(options));
    expect(group.executions).toHaveLength(2);
    expect(group.invocation.contractVersion).toBe(1);
    for (const get of [...getters, version]) expect(get).toHaveBeenCalledOnce();
    expect(methods.supportsSchema).toHaveBeenCalledOnce();
    expect(methods.assertSyncable).toHaveBeenCalledTimes(2);
    expect(methods[mode === "record" ? "execute" : "replay"]).toHaveBeenCalledTimes(2);
  },
);

it.each(["contractVersion", "supportsSchema", "assertSyncable", "execute", "replay"] as const)(
  "refuses a missing or invalid %s before writes or claiming the provider",
  async (field) => {
    const f = await fixture(async () => {});
    const registry = { ...f.registry };
    Object.assign(registry, { [field]: field === "contractVersion" ? 0 : undefined });
    const bindings = createActionBindings({
      mode: "record",
      allocateId: () => "unused",
      now: () => 123,
    });
    const options = {
      db: f.db,
      registry,
      schemaVersion: 19,
      bindings,
      invocation: { id: "root", kind: "root", contractVersion: 1, input: {} },
      createContext: (actions: ActionFrameAccess, db: Tx) => ({ actions, db }),
      complete: f.complete,
    };
    await expect(runActionGroup(options)).rejects.toThrow("complete versioned registry");
    expect(await f.state()).toEqual([[], [], []]);
    expect(f.complete).not.toHaveBeenCalled();
    await expect(runActionGroup({ ...options, registry: f.registry })).resolves.toBeDefined();
    expect(f.complete).toHaveBeenCalledOnce();
  },
);

it.each(["contractVersion", "supportsSchema", "assertSyncable", "execute", "replay"] as const)(
  "leaves the provider unused after a %s getter throws",
  async (field) => {
    const f = await fixture(async () => {}),
      registry = { ...f.registry },
      failure = Error("Registry preparation refused");
    Object.defineProperty(registry, field, {
      get: () => {
        throw failure;
      },
    });
    const bindings = createActionBindings({
      mode: "record",
      allocateId: () => "unused",
      now: () => 123,
    });
    const options = {
      db: f.db,
      registry,
      schemaVersion: 19,
      bindings,
      invocation: { id: "root", kind: "root", contractVersion: 1, input: {} },
      createContext: (actions: ActionFrameAccess, db: Tx) => ({ actions, db }),
      complete: f.complete,
    };
    await expect(runActionGroup(options)).rejects.toBe(failure);
    expect(await f.state()).toEqual([[], [], []]);
    expect(f.complete).not.toHaveBeenCalled();
    await expect(runActionGroup({ ...options, registry: f.registry })).resolves.toBeDefined();
  },
);

it("uses the checked schema result in compatibility errors without claiming the provider", async () => {
  const f = await fixture(async () => {}),
    supportsSchema = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const bindings = createActionBindings({
    mode: "record",
    allocateId: () => "unused",
    now: () => 123,
  });
  const options = {
    db: f.db,
    registry: { ...f.registry, supportsSchema },
    schemaVersion: 19,
    bindings,
    invocation: { id: "root", kind: "root", contractVersion: 2, input: {} },
    createContext: (actions: ActionFrameAccess, db: Tx) => ({ actions, db }),
    complete: f.complete,
  };
  await expect(runActionGroup(options)).rejects.toMatchObject({
    requestedVersion: 2,
    supportedVersions: [1],
  });
  expect(supportsSchema).toHaveBeenCalledOnce();
  expect(await f.state()).toEqual([[], [], []]);
  await expect(
    runActionGroup({
      ...options,
      registry: f.registry,
      invocation: { ...options.invocation, contractVersion: 1 },
    }),
  ).resolves.toBeDefined();
});
