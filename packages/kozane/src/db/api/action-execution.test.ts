import * as layersActions from "../../../../core/src/services/internal/layers.js";
import { expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createServiceContext } from "../../../../core/src/services.js";
import { layerTable } from "../../../../core/src/schema.js";
import { createNamespace } from "../../../../core/src/api/namespace.js";
import { createTestDB } from "../../test-utils/db.js";
import type { DB, Tx } from "../../../../core/src/database.js";
import {
  createActionBindings,
  type ActionBindingMap,
  type ActionBindings,
} from "../../../../core/src/actions/bindings.js";
import {
  runActionGroup,
  runActionGroupAtBoundary,
  type ActionFrameAccess,
  type ActionGroupOptions,
  type ActionGroupResult,
} from "../../../../core/src/actions/execution.js";
import {
  createActionRegistryCatalog,
  defineActionRegistry,
  type ActionHandler,
} from "../../../../core/src/actions/registry.js";

type Inputs = {
  root: { value?: number };
  write: { id: string; value: number };
  noop: { label: string };
  nested: { id: string };
  file: { path: string };
};
interface Context {
  db: Tx;
  actions: ActionFrameAccess;
  undoSavepoint(): Promise<void>;
}
type Handlers = { [K in keyof Inputs]: ActionHandler<Inputs[K], Context> };
const prepare = <T>(input: unknown) => input as T;
async function fixture(
  handlers: Partial<Handlers> = {},
  completionFailure?: Error,
  afterComplete?: (tx: Tx) => Promise<void>,
  sharedConnection = false,
) {
  // Both Vitest configs resolve the package-typed fixture to the core source adapter.
  const db = (await createTestDB(undefined, { sharedConnection })) as unknown as DB;
  await db.run(sql`CREATE TABLE execution_value (id TEXT PRIMARY KEY,value INTEGER)`);
  await db.run(sql`CREATE TABLE execution_marker (singleton INTEGER PRIMARY KEY,action_id TEXT)`);
  await db.run(sql`INSERT INTO execution_marker VALUES(1,NULL)`);
  await db.run(
    sql`CREATE TABLE execution_entry (action_id TEXT,parent_id TEXT,kind TEXT,ord INTEGER,input TEXT)`,
  );
  await db.run(sql`CREATE TABLE execution_group(root_id TEXT,generated TEXT,executions TEXT)`);
  let raw: Tx;
  const allocateId = vi.fn((next: number) => `allocated-${next}`);
  const enter = vi.fn(
    async (
      tx: Tx,
      entry: {
        id: string;
        parentId: string | null;
        kind: string;
        executionOrd: number;
        input: unknown;
      },
    ) => {
      raw = tx;
      await tx.run(
        sql`INSERT INTO execution_entry VALUES(${entry.id},${entry.parentId},${entry.kind},${entry.executionOrd},${JSON.stringify(entry.input)})`,
      );
      await tx.run(sql`UPDATE execution_marker SET action_id=${entry.id}`);
    },
  );
  const registry = defineActionRegistry<Inputs, Context>({
    contractVersion: 1,
    schemaVersions: [19],
    definitions: {
      root: {
        eligibility: "syncable",
        prepare: prepare<Inputs["root"]>,
        replay: handlers.root ?? (async () => "root"),
      },
      write: {
        eligibility: "syncable",
        prepare: prepare<Inputs["write"]>,
        replay:
          handlers.write ??
          (async (input, { context }) => {
            await context.db.run(
              sql`INSERT INTO execution_value VALUES(${input.id},${input.value})`,
            );
            return input.id;
          }),
      },
      noop: {
        eligibility: "syncable",
        prepare: prepare<Inputs["noop"]>,
        replay: handlers.noop ?? (async (input) => input.label),
      },
      nested: {
        eligibility: "syncable",
        prepare: prepare<Inputs["nested"]>,
        replay:
          handlers.nested ??
          (async (input, { context }) =>
            context.actions.child([input.id], "write", { id: input.id, value: 1 })),
      },
      file: {
        eligibility: "local-only",
        prepare: prepare<Inputs["file"]>,
        recover:
          handlers.file ??
          (async () => {
            throw new Error("File recovery must be explicit");
          }),
      },
    },
  });
  const execute = (
    mode: "record" | "replay" = "record",
    generated: ActionBindingMap = {},
    input: Inputs["root"] = {},
    contractVersion = 1,
    provider?: ActionBindings,
    rootId = "root-id",
  ) => {
    let next = 0;
    return runActionGroup({
      db,
      schemaVersion: 19,
      registry,
      invocation: { id: rootId, kind: "root", contractVersion, input },
      bindings:
        provider ??
        (mode === "record"
          ? createActionBindings({ mode, allocateId: () => allocateId(++next), now: () => 123 })
          : createActionBindings({ mode, bindings: generated })),
      createContext: (actions, handle) => ({
        db: handle,
        actions,
        undoSavepoint: async () => {
          await raw.run(sql`ROLLBACK TO child_work`);
          await raw.run(sql`RELEASE child_work`);
        },
      }),
      enter,
      leave: async (tx, _id, parentId) => {
        await tx.run(sql`UPDATE execution_marker SET action_id=${parentId}`);
      },
      complete: async (tx, group) => {
        await tx.run(
          sql`INSERT INTO execution_group VALUES(${group.invocation.id},${JSON.stringify(group.generated)},${JSON.stringify(group.executions)})`,
        );
        if (completionFailure) throw completionFailure;
        await afterComplete?.(tx);
      },
    });
  };
  return { db, execute, allocateId, enter, registry };
}
async function stored(f: Awaited<ReturnType<typeof fixture>>) {
  // Mapped selects keep the test independent of raw driver row shapes.
  return f.db
    .select({ id: sql<string>`id`, value: sql<number>`value` })
    .from(sql`execution_value`)
    .orderBy(sql`id`);
}
async function audit(f: Awaited<ReturnType<typeof fixture>>) {
  return f.db
    .select({
      id: sql<string>`action_id`,
      parentId: sql<string | null>`parent_id`,
      kind: sql<string>`kind`,
      ord: sql<number>`ord`,
    })
    .from(sql`execution_entry`)
    .orderBy(sql`ord`);
}
async function marker(f: Awaited<ReturnType<typeof fixture>>) {
  return f.db.select({ id: sql<string | null>`action_id` }).from(sql`execution_marker`);
}

function rootOptions(f: Awaited<ReturnType<typeof fixture>>, mode: "record" | "replay") {
  const complete = vi.fn(async (tx: Tx, group: ActionGroupResult) => {
    await tx.run(
      sql`INSERT INTO execution_group VALUES(${group.invocation.id},${JSON.stringify(group.generated)},${JSON.stringify(group.executions)})`,
    );
  });
  const options: ActionGroupOptions<Inputs, Context> & { db: DB } = {
    db: f.db,
    registry: f.registry,
    schemaVersion: 19,
    invocation: { id: "owned-root", kind: "root", contractVersion: 1, input: { value: 7 } },
    bindings:
      mode === "record"
        ? createActionBindings({ mode, allocateId: () => "unused", now: () => 123 })
        : createActionBindings({ mode, bindings: {} }),
    createContext: (actions, db) => ({ actions, db, undoSavepoint: async () => {} }),
    enter: f.enter,
    complete,
  };
  return { options, complete };
}

it.each(["record", "replay"] as const)(
  "preserves the earlier %s contract when a later registration changes its version",
  async (mode) => {
    const original = vi.fn(
      async (input: Inputs["root"], { context }: Parameters<Handlers["root"]>[1]) => {
        await context.db.run(sql`INSERT INTO execution_value VALUES('owned',${input.value})`);
        return input.value;
      },
    );
    const f = await fixture({ root: original });
    const replacement = vi.fn(
      async (
        _kind: keyof Inputs & string,
        _input: unknown,
        { context }: Parameters<Handlers["root"]>[1],
      ) => {
        await context.db.run(sql`INSERT INTO execution_value VALUES('replacement',99)`);
        return 99;
      },
    );
    const candidate: typeof f.registry = {
      ...f.registry,
      execute: replacement,
      replay: replacement,
    };
    const getter = vi.fn().mockReturnValueOnce(2).mockReturnValue(1);
    Object.defineProperty(candidate, "contractVersion", { get: getter });
    const catalog = createActionRegistryCatalog([f.registry, candidate]);
    const { options, complete } = rootOptions(f, mode);
    const group = await runActionGroup({ ...options, registry: catalog.select(1, 19) });
    expect(group.result).toBe(7);
    expect(group.invocation.contractVersion).toBe(1);
    expect(original).toHaveBeenCalledOnce();
    expect(replacement).not.toHaveBeenCalled();
    expect(getter).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
    expect(await stored(f)).toEqual([{ id: "owned", value: 7 }]);
  },
);

it.each(
  (["record", "replay"] as const).flatMap((mode) =>
    (["invocation", "input"] as const).flatMap((field) =>
      (["replace", "throw"] as const).map((later) => [mode, field, later] as const),
    ),
  ),
)("owns the first %s root %s before a later getter can %s", async (mode, field, later) => {
  const f = await fixture({
    root: async (input, { context }) => {
      await context.db.run(sql`INSERT INTO execution_value VALUES('owned',${input.value})`);
      return input.value;
    },
  });
  const { options, complete } = rootOptions(f, mode);
  const first = options.invocation;
  const getter = vi
    .fn()
    .mockImplementationOnce(() => (field === "invocation" ? first : { value: 7 }));
  getter.mockImplementation(() => {
    if (later === "throw") throw new Error("root getter was read twice");
    return field === "invocation"
      ? { ...first, id: "replacement", input: { value: 99 } }
      : { value: 99 };
  });
  Object.defineProperty(field === "invocation" ? options : first, field, {
    enumerable: true,
    get: getter,
  });
  const group = await runActionGroup(options);
  expect(getter).toHaveBeenCalledOnce();
  expect(group.result).toBe(7);
  expect(group.invocation).toEqual({
    id: "owned-root",
    kind: "root",
    contractVersion: 1,
    input: { value: 7 },
  });
  expect(group.executions[0].input).toEqual({ value: 7 });
  expect(Object.isFrozen(group.invocation.input)).toBe(true);
  expect(f.enter.mock.calls[0][1].input).toEqual({ value: 7 });
  expect(complete).toHaveBeenCalledOnce();
  expect(await stored(f)).toEqual([{ id: "owned", value: 7 }]);
  const [receipt] = await f.db
    .select({ executions: sql<string>`executions` })
    .from(sql`execution_group`);
  expect(JSON.parse(receipt.executions)[0].input).toEqual({ value: 7 });
});

it.each(["record", "replay"] as const)(
  "retains the %s database before invocation preparation can redirect it",
  async (mode) => {
    const f = await fixture({
      root: async (input, { context }) => {
        await context.db.run(sql`INSERT INTO execution_value VALUES('owned',${input.value})`);
      },
    });
    const other = await fixture();
    const { options } = rootOptions(f, mode);
    Object.defineProperty(options.invocation, "input", {
      enumerable: true,
      value: new Proxy(
        { value: 7 },
        {
          ownKeys(target) {
            options.db = other.db;
            return Reflect.ownKeys(target);
          },
        },
      ),
    });
    await runActionGroup(options);
    expect(options.db).toBe(other.db);
    expect(await stored(f)).toEqual([{ id: "owned", value: 7 }]);
    expect(await stored(other)).toEqual([]);
    expect(await audit(other)).toEqual([]);
    expect(await other.db.select({ id: sql<string>`root_id` }).from(sql`execution_group`)).toEqual(
      [],
    );
  },
);

it.each(["record", "replay"] as const)(
  "keeps a %s provider available after an invocation getter fails preflight",
  async (mode) => {
    const f = await fixture();
    const { options, complete } = rootOptions(f, mode);
    const failure = new Error("input source failed");
    const getter = vi
      .fn()
      .mockImplementationOnce(() => {
        throw failure;
      })
      .mockReturnValue({ value: 7 });
    Object.defineProperty(options.invocation, "input", { enumerable: true, get: getter });
    const rejected = runActionGroup(options);
    expect(rejected).toBeInstanceOf(Promise);
    await expect(rejected).rejects.toBe(failure);
    expect(f.enter).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(await audit(f)).toEqual([]);
    const group = await runActionGroup(options);
    expect(getter).toHaveBeenCalledTimes(2);
    expect(group.invocation.input).toEqual({ value: 7 });
    expect(f.enter).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
  },
);

it("refuses a recording provider reused by a different root before hooks or stale allocations", async () => {
  const allocateId = vi.fn(() => "entity");
  const now = vi.fn(() => 123);
  const provider = createActionBindings({ mode: "record", allocateId, now });
  const handler = vi.fn(
    async (_input: Inputs["root"], { bindings, context }: Parameters<Handlers["root"]>[1]) => {
      const id = bindings.entityId("entity");
      bindings.clock("created");
      await context.db.run(sql`INSERT INTO execution_value VALUES(${id},1)`);
      return id;
    },
  );
  const f = await fixture({ root: handler });
  const first = await f.execute("record", {}, {}, 1, provider, "first-root");
  await expect(f.execute("record", {}, {}, 1, provider, "second-root")).rejects.toThrow(
    "Binding provider has already been used",
  );
  expect(handler).toHaveBeenCalledOnce();
  expect(f.enter).toHaveBeenCalledOnce();
  expect(allocateId).toHaveBeenCalledOnce();
  expect(now).toHaveBeenCalledOnce();
  expect(provider.snapshot()).toEqual(first.generated);
  expect(await stored(f)).toEqual([{ id: "entity", value: 1 }]);
});

it.each(["record", "replay"] as const)(
  "does not consume %s providers rejected by contract preflight",
  async (mode) => {
    const provider =
      mode === "record"
        ? createActionBindings({ mode, allocateId: () => "unused", now: () => 123 })
        : createActionBindings({ mode, bindings: {} });
    const f = await fixture();
    await expect(f.execute(mode, {}, {}, 2, provider)).rejects.toMatchObject({
      code: "action-contract-required",
    });
    await expect(f.execute(mode, {}, {}, 1, provider)).resolves.toBeDefined();
    await expect(f.execute(mode, {}, {}, 1, provider)).rejects.toThrow(
      "Binding provider has already been used",
    );
    expect(f.enter).toHaveBeenCalledOnce();
  },
);

it.each(["handler", "completion", "commit"] as const)(
  "requires a fresh provider after a failed %s",
  async (phase) => {
    const failure = new Error("first attempt failed");
    let shouldFail = true;
    let next = 0;
    const sources = {
      mode: "record" as const,
      allocateId: () => `entity-${++next}`,
      now: () => 123,
    };
    const provider = createActionBindings(sources);
    const handler = vi.fn(
      async (_input: Inputs["root"], { bindings, context }: Parameters<Handlers["root"]>[1]) => {
        const id = bindings.entityId("entity");
        await context.db.run(sql`INSERT INTO execution_value VALUES(${id},1)`);
        if (phase === "handler" && shouldFail) throw failure;
        return id;
      },
    );
    const f = await fixture({ root: handler }, undefined, async (tx) => {
      if (phase === "completion" && shouldFail) throw failure;
      if (phase === "commit" && shouldFail)
        await tx.run(sql`INSERT INTO provider_deferred VALUES('missing')`);
    });
    if (phase === "commit") {
      await f.db.run(sql`CREATE TABLE provider_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE provider_deferred(id TEXT REFERENCES provider_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await expect(f.execute("record", {}, {}, 1, provider)).rejects.toBeDefined();
    } else await expect(f.execute("record", {}, {}, 1, provider)).rejects.toBe(failure);
    expect(await stored(f)).toEqual([]);
    expect(await audit(f)).toEqual([]);
    shouldFail = false;
    await expect(f.execute("record", {}, {}, 1, provider)).rejects.toThrow(
      "Binding provider has already been used",
    );
    expect(handler).toHaveBeenCalledOnce();
    const fresh = await f.execute("record", {}, {}, 1, createActionBindings(sources));
    expect(fresh.result).toBe("entity-2");
    expect(await stored(f)).toEqual([{ id: "entity-2", value: 1 }]);
  },
);

it("refuses concurrent root calls sharing a provider before a second boundary opens", async () => {
  const provider = createActionBindings({
    mode: "record",
    allocateId: () => "unused",
    now: () => 123,
  });
  const registry = defineActionRegistry<{ root: unknown }, unknown>({
    contractVersion: 1,
    schemaVersions: [19],
    definitions: {
      root: { eligibility: "syncable", prepare: (input) => input, replay: async () => {} },
    },
  });
  const failure = new Error("boundary interrupted");
  let reject!: (cause: unknown) => void;
  const held = new Promise<never>((_resolve, fail) => {
    reject = fail;
  });
  const firstBoundary = vi.fn(() => held);
  const secondBoundary = vi.fn(async () => {
    throw new Error("Second boundary opened");
  });
  const options = {
    registry,
    schemaVersion: 19,
    invocation: { id: "first", kind: "root", contractVersion: 1, input: {} },
    bindings: provider,
    createContext: () => ({}),
  };
  const first = runActionGroupAtBoundary(options, firstBoundary);
  try {
    await expect(
      runActionGroupAtBoundary(
        { ...options, invocation: { ...options.invocation, id: "second" } },
        secondBoundary,
      ),
    ).rejects.toThrow("Binding provider has already been used");
    expect(firstBoundary).toHaveBeenCalledOnce();
    expect(secondBoundary).not.toHaveBeenCalled();
  } finally {
    reject(failure);
    await expect(first).rejects.toBe(failure);
  }
  await expect(runActionGroupAtBoundary(options, secondBoundary)).rejects.toThrow(
    "Binding provider has already been used",
  );
  expect(secondBoundary).not.toHaveBeenCalled();
});

it("attributes nested and effect-free children in handler-entry order", async () => {
  const f = await fixture({
    root: async (_input, { context }) => {
      await context.actions.child(["audit-only"], "noop", { label: "none" });
      await context.actions.child(["entity-a"], "nested", { id: "a" });
      await context.actions.child(["entity-b"], "write", { id: "b", value: 2 });
    },
  });
  const output = await f.execute();
  expect(
    output.executions.map(({ kind, executionOrd, parentId }) => ({ kind, executionOrd, parentId })),
  ).toEqual([
    { kind: "root", executionOrd: 0, parentId: null },
    { kind: "noop", executionOrd: 1, parentId: "root-id" },
    { kind: "nested", executionOrd: 2, parentId: "root-id" },
    { kind: "write", executionOrd: 3, parentId: "allocated-2" },
    { kind: "write", executionOrd: 4, parentId: "root-id" },
  ]);
  expect((await audit(f)).map(({ kind, ord }) => [kind, ord])).toEqual([
    ["root", 0],
    ["noop", 1],
    ["nested", 2],
    ["write", 3],
    ["write", 4],
  ]);
  expect(await stored(f)).toEqual([
    { id: "a", value: 1 },
    { id: "b", value: 2 },
  ]);
  expect(await marker(f)).toEqual([{ id: null }]);
});

it("rolls back a root even if its handler catches a child failure and undoes its savepoint", async () => {
  const failure = new Error("child failed");
  let shouldFail = true;
  const f = await fixture({
    root: async (_input, { context }) => {
      await context.db.run(sql`INSERT INTO execution_value VALUES('parent',1)`);
      await context.db.run(sql`SAVEPOINT child_work`);
      try {
        await context.actions.child(["child"], "write", { id: "child", value: 2 });
      } catch {
        await context.undoSavepoint();
      }
    },
    write: async (input, { context }) => {
      await context.db.run(sql`INSERT INTO execution_value VALUES(${input.id},${input.value})`);
      if (shouldFail) throw failure;
    },
  });
  await expect(f.execute()).rejects.toBe(failure);
  expect(await stored(f)).toEqual([]);
  expect(await audit(f)).toEqual([]);
  expect(await marker(f)).toEqual([{ id: null }]);
  shouldFail = false;
  await expect(f.execute()).resolves.toBeDefined();
  expect(await stored(f)).toEqual([
    { id: "child", value: 2 },
    { id: "parent", value: 1 },
  ]);
});

it("latches caught SQL failures even after raw savepoint rollback", async () => {
  const f = await fixture({
    root: async (_input, { context }) => {
      await context.db.run(sql`INSERT INTO execution_value VALUES('same',1)`);
      await context.db.run(sql`SAVEPOINT child_work`);
      try {
        await context.db.run(sql`INSERT INTO execution_value VALUES('same',2)`);
      } catch {
        await context.undoSavepoint();
      }
    },
  });
  await expect(f.execute()).rejects.toThrow();
  expect(await stored(f)).toEqual([]);
  expect(await audit(f)).toEqual([]);
});

it("refuses overlapping children and drains the first child before rollback", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const began = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let settled = false;
  const f = await fixture({
    root: async (_input, { context }) => {
      const first = context.actions.child(["first"], "write", { id: "a", value: 1 });
      await began;
      const second = context.actions.child(["second"], "noop", { label: "overlap" });
      await Promise.allSettled([first, second]);
    },
    write: async () => {
      entered();
      await held;
      settled = true;
    },
  });
  const running = f.execute();
  await began;
  let completed = false;
  void running.then(
    () => {
      completed = true;
    },
    () => {
      completed = true;
    },
  );
  await Promise.resolve();
  expect(completed).toBe(false);
  release();
  await expect(running).rejects.toThrow("does not own");
  expect(settled).toBe(true);
  expect(await audit(f)).toEqual([]);
});

it("waits for an unawaited child to settle and fails the root", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const began = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let settled = false;
  const f = await fixture({
    root: async (_input, { context }) => {
      void context.actions.child(["first"], "write", { id: "a", value: 1 });
      await began;
    },
    write: async () => {
      entered();
      await held;
      settled = true;
    },
  });
  const running = f.execute();
  await began;
  let completed = false;
  void running.then(
    () => {
      completed = true;
    },
    () => {
      completed = true;
    },
  );
  await Promise.resolve();
  expect(completed).toBe(false);
  release();
  await expect(running).rejects.toThrow("outstanding work");
  expect(settled).toBe(true);
  expect(await stored(f)).toEqual([]);
});

it("refuses parent SQL while a child owns the frame, including prebuilt queries", async () => {
  for (const prebuilt of [false, true]) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({
      root: async (_input, { context }) => {
        const query = context.db.select({ one: sql<number>`1` }).from(sql`execution_value`);
        const child = context.actions.child(["child"], "write", { id: "child", value: 1 });
        try {
          if (prebuilt) await query;
          else await context.db.run(sql`INSERT INTO execution_value VALUES('parent',1)`);
        } catch {}
        release();
        await child;
      },
      write: async () => {
        await held;
      },
    });
    await expect(f.execute()).rejects.toThrow("does not own");
    expect(await stored(f)).toEqual([]);
  }
});

it("refuses local-only children and preserves the first failure after later dispatch attempts", async () => {
  const recover = vi.fn(async () => "should not run");
  let later: unknown;
  const f = await fixture({
    file: recover,
    root: async (_input, { context }) => {
      try {
        await context.actions.child(["file"], "file", { path: "local.md" });
      } catch {}
      try {
        await context.actions.child(["later"], "write", { id: "later", value: 1 });
      } catch (error) {
        later = error;
      }
    },
  });
  const failure = await f.execute().then(
    () => {
      throw new Error("Unexpected commit");
    },
    (error: unknown) => error,
  );
  expect(failure).toBe(later);
  expect(String(later)).toContain("local-only");
  expect(recover).not.toHaveBeenCalled();
  expect(await stored(f)).toEqual([]);
});

it.each(["record", "replay"] as const)(
  "refuses ineligible roots before opening the %s boundary or calling hooks",
  async (mode) => {
    const prepareInput = vi.fn((input: unknown) => input);
    const handler = vi.fn(async () => "not called");
    const registry = defineActionRegistry<{ file: unknown }, unknown>({
      contractVersion: 1,
      schemaVersions: [19],
      definitions: { file: { eligibility: "local-only", prepare: prepareInput, recover: handler } },
    });
    const boundary = vi.fn(async () => {
      throw new Error("Boundary must not open");
    });
    const hook = vi.fn(async () => {});
    const createContext = vi.fn(() => ({}));
    const allocateId = vi.fn(() => "unused");
    const bindings =
      mode === "record"
        ? createActionBindings({ mode, allocateId, now: () => 123 })
        : createActionBindings({ mode, bindings: {} });
    for (const [kind, message] of [
      ["file", "Action is local-only: file"],
      ["__proto__", "Unknown action kind: __proto__"],
    ]) {
      await expect(
        runActionGroupAtBoundary(
          {
            schemaVersion: 19,
            registry,
            invocation: { id: "root", kind, contractVersion: 1, input: {} },
            bindings,
            createContext,
            enter: hook,
            leave: hook,
            complete: hook,
          },
          boundary,
        ),
      ).rejects.toThrow(message);
    }
    for (const callback of [boundary, hook, createContext, allocateId, prepareInput, handler])
      expect(callback).not.toHaveBeenCalled();
  },
);

it.each([" ", "root\0id", "bad\ud800", "bad\udc00", "x".repeat(1001)])(
  "refuses unrecoverable root IDs and kinds before opening a boundary: %j",
  async (id) => {
    const handler = vi.fn(async () => {});
    const registry = defineActionRegistry<{ root: unknown }, unknown>({
      contractVersion: 1,
      schemaVersions: [19],
      definitions: {
        root: { eligibility: "syncable", prepare: (input) => input, replay: handler },
      },
    });
    const boundary = vi.fn(async () => {
      throw new Error("Boundary must not open");
    });
    for (const mode of ["record", "replay"] as const) {
      const bindings =
        mode === "record"
          ? createActionBindings({ mode, allocateId: () => "unused", now: () => 1 })
          : createActionBindings({ mode, bindings: {} });
      for (const identity of [
        { id, kind: "root" },
        { id: "root", kind: id },
      ]) {
        await expect(
          runActionGroupAtBoundary(
            {
              registry,
              schemaVersion: 19,
              invocation: { ...identity, contractVersion: 1, input: {} },
              bindings,
              createContext: () => ({}),
            },
            boundary,
          ),
        ).rejects.toThrow("Root action requires");
      }
    }
    expect(boundary).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  },
);

it.each([" ", "child\0id", "bad\ud800", "bad\udc00", "x".repeat(1001)])(
  "rolls back caught invalid child ID allocations before child persistence: %j",
  async (id) => {
    const child = vi.fn(async () => {});
    const caught = vi.fn();
    const f = await fixture({
      noop: child,
      root: async (_input, { context }) => {
        await context.db.run(sql`INSERT INTO execution_value VALUES('parent',1)`);
        try {
          await context.actions.child(["child"], "noop", { label: "unused" });
        } catch (cause) {
          caught(cause);
        }
      },
    });
    f.allocateId.mockReturnValue(id);
    await expect(f.execute()).rejects.toThrow("Invalid allocation");
    expect(caught).toHaveBeenCalledOnce();
    expect(child).not.toHaveBeenCalled();
    expect(f.enter).toHaveBeenCalledOnce();
    expect(await stored(f)).toEqual([]);
    expect(await audit(f)).toEqual([]);
    expect(await marker(f)).toEqual([{ id: null }]);
  },
);

it.each(["record", "replay"] as const)(
  "rejects ineligible children before allocation and persistence during %s, even when caught",
  async (mode) => {
    for (const method of ["child", "dispatch"] as const) {
      for (const [kind, message] of [
        ["file", "Action is local-only: file"],
        ["__proto__", "Unknown action kind: __proto__"],
      ]) {
        const recover = vi.fn(async () => "not called");
        const caught = vi.fn();
        const f = await fixture({
          file: recover,
          root: async (_input, { context }) => {
            await context.db.run(sql`INSERT INTO execution_value VALUES('parent',1)`);
            try {
              await context.actions[method](["invalid"], kind, { path: "local.md" });
            } catch (cause) {
              caught(cause);
            }
          },
        });
        await expect(f.execute(mode)).rejects.toThrow(message);
        expect(caught).toHaveBeenCalledOnce();
        expect(String(caught.mock.calls[0][0])).toContain(message);
        expect(f.allocateId).not.toHaveBeenCalled();
        expect(f.enter).toHaveBeenCalledOnce();
        expect(f.enter.mock.calls[0][1].kind).toBe("root");
        expect(recover).not.toHaveBeenCalled();
        expect(await stored(f)).toEqual([]);
        expect(await audit(f)).toEqual([]);
        expect(await marker(f)).toEqual([{ id: null }]);
      }
    }
  },
);

it("preserves origin inputs and bindings while replay records changed child arguments", async () => {
  let resolvedValue = 1;
  const f = await fixture({
    root: async (input, { context, bindings }) => {
      const id = bindings.entityId("entity");
      const time = bindings.clock("clock");
      await context.actions.child(["stable"], "noop", { label: `${id}:${time}:${resolvedValue}` });
    },
  });
  const origin = await f.execute("record", {}, { value: 1 });
  resolvedValue = 2;
  const replay = await f.execute("replay", origin.generated, { value: 1 });
  expect(replay.invocation.input).toEqual(origin.invocation.input);
  expect(origin.executions[1].input).toEqual({ label: "allocated-1:123:1" });
  expect(replay.executions[1].input).toEqual({ label: "allocated-1:123:2" });
  expect(replay.executions[1].id).toBe(origin.executions[1].id);
  expect(replay.generated).toEqual(origin.generated);
  expect(Object.isFrozen(origin.executions[1].input)).toBe(true);
});

it("refuses duplicate child paths and unsupported contract versions", async () => {
  const f = await fixture({
    root: async (_input, { context }) => {
      await context.actions.child(["same"], "noop", { label: "first" });
      await context.actions.child(["same"], "noop", { label: "second" });
    },
  });
  await expect(f.execute()).rejects.toThrow("used twice");
  expect(await audit(f)).toEqual([]);
  await expect(f.execute("record", {}, {}, 2)).rejects.toMatchObject({
    code: "action-contract-required",
  });
  expect(await audit(f)).toEqual([]);
});

it("refuses child entry while a parent SQL operation is still outstanding", async () => {
  const child = vi.fn(async () => "not entered");
  const f = await fixture({
    root: async (_input, { context }) => {
      const writing = context.db.run(sql`INSERT INTO execution_value VALUES('pending',1)`);
      try {
        await context.actions.child(["child"], "noop", { label: "blocked" });
      } catch {}
      await writing;
    },
    noop: child,
  });
  await expect(f.execute()).rejects.toThrow("parent SQL is outstanding");
  expect(child).not.toHaveBeenCalled();
  expect(await stored(f)).toEqual([]);
});

it("refuses escaped transaction handles after their execution frame closes", async () => {
  let escaped!: Tx;
  const f = await fixture({
    root: async (_input, { context }) => {
      escaped = context.db;
    },
  });
  await f.execute();
  expect(() => escaped.run(sql`INSERT INTO execution_value VALUES('late',1)`)).toThrow(
    "does not own",
  );
  await expect(f.execute()).resolves.toBeDefined();
  expect(await stored(f)).toEqual([]);
});

it("rolls back a caught unbound replay allocation without altering recorded bindings", async () => {
  let changed = false;
  const f = await fixture({
    root: async (_input, { context, bindings }) => {
      bindings.entityId("existing");
      if (changed) {
        await context.db.run(sql`INSERT INTO execution_value VALUES('partial',1)`);
        try {
          bindings.entityId("new-branch");
        } catch {}
      }
    },
  });
  const origin = await f.execute();
  const before = JSON.stringify(origin.generated);
  const originAudit = await audit(f);
  changed = true;
  await expect(f.execute("replay", origin.generated)).rejects.toThrow("Unbound replay allocation");
  expect(JSON.stringify(origin.generated)).toBe(before);
  expect(await stored(f)).toEqual([]);
  expect(await audit(f)).toEqual(originAudit);
});

it("reuses stable child IDs when replay changes query order or skips a branch", async () => {
  let keys = ["a", "b"];
  const f = await fixture({
    root: async (_input, { context }) => {
      for (const key of keys) await context.actions.child([key], "noop", { label: key });
    },
  });
  const origin = await f.execute();
  keys = ["b", "a"];
  const reordered = await f.execute("replay", origin.generated);
  expect(reordered.executions.map(({ id }) => id)).toEqual([
    "root-id",
    "allocated-2",
    "allocated-1",
  ]);
  keys = ["b"];
  const skipped = await f.execute("replay", origin.generated);
  expect(skipped.executions.map(({ id, executionOrd }) => [id, executionOrd])).toEqual([
    ["root-id", 0],
    ["allocated-2", 1],
  ]);
  expect(skipped.generated).toEqual(origin.generated);
  expect(origin.executions).toHaveLength(3);
});

it("supports transaction-bound resource services and relational reads through the guarded handle", async () => {
  const f = await fixture({
    root: async (_input, { context }) => {
      const created = await layersActions.createInTx(
        context.db,
        createServiceContext(),
        namespaceId,
        {
          name: "Scoped layer",
        },
      );
      const rows = await context.db.query.layerTable.findMany({
        where: eq(layerTable.id, created.id),
      });
      expect(rows).toMatchObject([{ id: created.id, name: "Scoped layer" }]);
    },
  });
  const namespaceId = await createNamespace({ db: f.db, name: "main" });
  await f.execute();
  expect((await f.db.select().from(layerTable)).map(({ name }) => name)).toContain("Scoped layer");
});

it.each(["unknown-kind", "invalid-json", "empty-path"])(
  "latches caught dispatch validation failures: %s",
  async (mode) => {
    const f = await fixture({
      root: async (_input, { context }) => {
        await context.db.run(sql`INSERT INTO execution_value VALUES('parent',1)`);
        try {
          await context.actions.child(
            mode === "empty-path" ? [] : ["child"],
            mode === "unknown-kind" ? "missing" : "noop",
            mode === "invalid-json" ? { label: NaN } : { label: "text" },
          );
        } catch {}
      },
    });
    await expect(f.execute()).rejects.toThrow();
    expect(await stored(f)).toEqual([]);
    expect(await audit(f)).toEqual([]);
  },
);

it("keeps the original envelope when a handler normalizes its private input copy", async () => {
  const input = { value: 7 };
  const f = await fixture({
    root: async (body) => {
      body.value = 99;
    },
  });
  const output = await f.execute("record", {}, input);
  expect(input).toEqual({ value: 7 });
  expect(output.invocation.input).toEqual({ value: 7 });
  expect(output.executions[0].input).toEqual({ value: 7 });
});

it("rolls back when a handler catches a service validation error before SQL", async () => {
  const f = await fixture({
    root: async (_input, { context }) => {
      await context.db.run(sql`INSERT INTO execution_value VALUES('parent',1)`);
      try {
        await layersActions.createInTx(context.db, createServiceContext(), namespaceId, {
          name: "",
        });
      } catch {}
    },
  });
  const namespaceId = await createNamespace({ db: f.db, name: "main" });
  await expect(f.execute()).rejects.toThrow();
  expect(await stored(f)).toEqual([]);
  expect((await f.db.select().from(layerTable)).map(({ name }) => name)).toEqual(["Base"]);
});

it.each([undefined, null, 0, false])(
  "preserves falsy child failures after they are caught: %s",
  async (cause) => {
    const f = await fixture({
      root: async (_input, { context }) => {
        try {
          await context.actions.child(["child"], "write", { id: "partial", value: 1 });
        } catch {}
      },
      write: async (input, { context }) => {
        await context.db.run(sql`INSERT INTO execution_value VALUES(${input.id},1)`);
        throw cause;
      },
    });
    let rejected = false;
    const error = await f.execute().then(
      () => undefined,
      (error: unknown) => {
        rejected = true;
        return error;
      },
    );
    expect(rejected).toBe(true);
    expect(error).toBe(cause);
    expect(await stored(f)).toEqual([]);
  },
);

it("separates hierarchical binding paths from multi-part sibling keys", async () => {
  const f = await fixture({
    root: async (_input, { context }) => {
      await context.actions.child(["a", "nested", "b"], "nested", { id: "left" });
      await context.actions.child(["a"], "nested", { id: "deep" });
    },
    nested: async (input, { context }) => {
      if (input.id === "deep") return context.actions.child(["b"], "nested", { id: "right" });
      return context.actions.child(["c"], "write", { id: input.id, value: 1 });
    },
    write: async (input, { context, bindings }) => {
      const id = bindings.entityId("entity");
      await context.db.run(sql`INSERT INTO execution_value VALUES(${id},${input.value})`);
    },
  });
  const output = await f.execute();
  expect(output.executions).toHaveLength(6);
  expect(await stored(f)).toHaveLength(2);
  expect(new Set(output.executions.map(({ id }) => id)).size).toBe(6);
});

it("observes an unawaited service validation failure and rolls back the root", async () => {
  const f = await fixture({
    root: async (_input, { context }) => {
      await context.db.run(sql`INSERT INTO execution_value VALUES('parent',1)`);
      void layersActions.createInTx(context.db, createServiceContext(), namespaceId, { name: "" });
    },
  });
  const namespaceId = await createNamespace({ db: f.db, name: "main" });
  await expect(f.execute()).rejects.toThrow();
  expect(await stored(f)).toEqual([]);
  expect(await audit(f)).toEqual([]);
});

it("persists complete execution bindings in the same transaction as data", async () => {
  const f = await fixture({
    root: async (_input, { context, bindings }) => {
      const id = bindings.entityId("entity");
      await context.actions.child(["created"], "write", { id, value: 1 });
    },
  });
  const output = await f.execute();
  const [saved] = await f.db
    .select({ generated: sql<string>`generated`, executions: sql<string>`executions` })
    .from(sql`execution_group`);
  expect(JSON.parse(saved.generated)).toEqual(output.generated);
  expect(JSON.parse(saved.executions)).toEqual(output.executions);
  expect(await stored(f)).toEqual([{ id: "allocated-1", value: 1 }]);
});

it("rolls back data and execution records when final persistence fails", async () => {
  const failure = new Error("effect-set persistence failed");
  const f = await fixture(
    {
      root: async (_input, { context }) => {
        await context.db.run(sql`INSERT INTO execution_value VALUES('partial',1)`);
      },
    },
    failure,
  );
  await expect(f.execute()).rejects.toBe(failure);
  expect(await stored(f)).toEqual([]);
  expect(await audit(f)).toEqual([]);
  expect(await f.db.select({ id: sql<string>`root_id` }).from(sql`execution_group`)).toEqual([]);
  expect(await marker(f)).toEqual([{ id: null }]);
});

it("reenables recursive triggers on every action transaction, including recycled connections", async () => {
  const f = await fixture({
    root: async (input, { context }) => {
      await context.db.run(sql`UPDATE execution_recursive SET value=1 WHERE id=${input.value}`);
    },
  });
  await f.db.run(sql`CREATE TABLE execution_recursive(id INTEGER PRIMARY KEY,value INTEGER)`);
  await f.db
    .run(sql`CREATE TRIGGER execution_repeat AFTER UPDATE ON execution_recursive WHEN NEW.value<3 BEGIN
    UPDATE execution_recursive SET value=value+1 WHERE id=NEW.id;
  END`);
  for (const id of [1, 2]) {
    await f.db.run(sql`INSERT INTO execution_recursive VALUES(${id},0)`);
    await f.db.run(sql`PRAGMA recursive_triggers=OFF`);
    await f.execute("record", {}, { value: id });
    const [row] = await f.db
      .select({ value: sql<number>`value` })
      .from(sql`execution_recursive`)
      .where(sql`id=${id}`);
    expect(row.value).toBe(3);
  }
});

it("refuses disabled foreign keys before entering handlers or writing execution records", async () => {
  const handler = vi.fn(async () => "must not run");
  const f = await fixture({ root: handler }, undefined, undefined, true);
  await f.db.run(sql`PRAGMA foreign_keys=OFF`);
  await expect(f.execute()).rejects.toMatchObject({
    code: "action-connection-required",
    pragma: "foreign_keys",
  });
  expect(handler).not.toHaveBeenCalled();
  expect(await audit(f)).toEqual([]);
  expect(await marker(f)).toEqual([{ id: null }]);
  await f.db.run(sql`PRAGMA foreign_keys=ON`);
  await expect(f.execute()).resolves.toBeDefined();
});

it("rolls back data and completed history if a handler disables required connection settings", async () => {
  let disable = true;
  const f = await fixture({
    root: async (_input, { context }) => {
      await context.db.run(sql`INSERT INTO execution_value VALUES('changed',1)`);
      if (disable) await context.db.run(sql`PRAGMA recursive_triggers=OFF`);
    },
  });
  await expect(f.execute()).rejects.toMatchObject({
    code: "action-connection-required",
    pragma: "recursive_triggers",
  });
  expect(await stored(f)).toEqual([]);
  expect(await audit(f)).toEqual([]);
  expect(await f.db.select({ id: sql<string>`root_id` }).from(sql`execution_group`)).toEqual([]);
  disable = false;
  await expect(f.execute()).resolves.toBeDefined();
  expect(await stored(f)).toEqual([{ id: "changed", value: 1 }]);
});

it("checks connection settings after the completion hook before committing data and history", async () => {
  const f = await fixture(
    {
      root: async (_input, { context }) => {
        await context.db.run(sql`INSERT INTO execution_value VALUES('changed',1)`);
      },
    },
    undefined,
    async (tx) => {
      await tx.run(sql`PRAGMA recursive_triggers=OFF`);
    },
  );
  await expect(f.execute()).rejects.toMatchObject({
    code: "action-connection-required",
    pragma: "recursive_triggers",
  });
  expect(await stored(f)).toEqual([]);
  expect(await audit(f)).toEqual([]);
  expect(await f.db.select({ id: sql<string>`root_id` }).from(sql`execution_group`)).toEqual([]);
});
