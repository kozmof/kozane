import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import type { DB, Tx } from "../../../../core/src/database.js";
import {
  createActionBindings,
  type ActionBindings,
} from "../../../../core/src/actions/bindings.js";
import { runActionGroup, type ActionFrameAccess } from "../../../../core/src/actions/execution.js";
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
  return { db, run, state, child, complete };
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
