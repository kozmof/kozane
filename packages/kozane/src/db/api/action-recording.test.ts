import { expect, it, vi } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import { createTestDB } from "../../test-utils/db.js";
import { createDatabaseAdapter, withTx, type DB, type Tx } from "../../../../core/src/database.js";
import { createActionBindings, actionBindingPath } from "../../../../core/src/actions/bindings.js";
import { defineActionRegistry, type ActionHandler } from "../../../../core/src/actions/registry.js";
import type {
  ActionFrameAccess,
  ActionGroupOptions,
} from "../../../../core/src/actions/execution.js";
import {
  withActionRecordingTransaction,
  ActionRecordingCleanupError,
  type ActionRecordingSession,
} from "../../../../core/src/actions/replay.js";

type Input = { id: string; fail?: boolean; childFail?: boolean };
type Inputs = { root: Input; child: Input };
type Context = { db: Tx; actions: ActionFrameAccess };
const failure = Error("Recording failed");
const prepare = (input: unknown) => input as Input;
async function fixture(
  handler?: ActionHandler<Input, Context>,
  complete?: (tx: Tx, id: string) => Promise<void>,
) {
  const db = (await createTestDB()) as unknown as DB;
  await db.run(sql`CREATE TABLE recording_value(id TEXT PRIMARY KEY)`);
  await db.run(sql`CREATE TABLE recording_receipt(id TEXT PRIMARY KEY)`);
  const calls = vi.fn();
  const root: ActionHandler<Input, Context> =
    handler ??
    (async (input, { context, bindings }) => {
      calls(input.id, bindings.mode);
      await context.db.run(sql`INSERT INTO recording_value VALUES(${input.id})`);
      bindings.clock(actionBindingPath("root", input.id));
      if (input.childFail) {
        try {
          await context.actions.child(["child"], "child", { id: `${input.id}-child`, fail: true });
        } catch {
          /* The root failure latch still owns this failure. */
        }
      }
      if (input.fail) throw failure;
      return input.id;
    });
  const registry = defineActionRegistry<Inputs, Context>({
    contractVersion: 1,
    schemaVersions: [19],
    definitions: {
      root: { eligibility: "syncable", prepare, replay: root },
      child: {
        eligibility: "syncable",
        prepare,
        replay: async (input, { context }) => {
          await context.db.run(sql`INSERT INTO recording_value VALUES(${input.id})`);
          if (input.fail) throw failure;
        },
      },
    },
  });
  const options = (
    id: string,
    extra: Partial<Input> = {},
  ): ActionGroupOptions<Inputs, Context> => ({
    registry,
    schemaVersion: 19,
    invocation: { id, kind: "root", contractVersion: 1, input: { id, ...extra } },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => `${id}:child`,
      now: () => 1700000000,
    }),
    createContext: (actions, db) => ({ actions, db }),
    complete: async (tx, group) => {
      await tx.run(sql`INSERT INTO recording_receipt VALUES(${group.invocation.id})`);
      await complete?.(tx, group.invocation.id);
    },
  });
  return { db, calls, options };
}
async function rows(db: DB | Tx, table = "recording_value") {
  return (await db.values(sql`SELECT id FROM ${sql.identifier(table)} ORDER BY id`)).map(
    (row) => row[0],
  );
}
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("records sequential roots and host state under one writer and outer commit", async () => {
  const f = await fixture();
  const write = vi.fn();
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    write: (work) => {
      write();
      return withTx(f.db, work);
    },
    read: async () => {
      throw Error("Unexpected read boundary");
    },
  });
  const result = await withActionRecordingTransaction(db, async (session) => {
    expect(Object.isFrozen(session)).toBe(true);
    await session.db.run(sql`INSERT INTO recording_value VALUES('host-before')`);
    const group = await session.record(f.options("a"));
    expect(Object.values(group.generated)).toContainEqual({ type: "clock", value: 1700000000 });
    await session.record(f.options("b"));
    await session.db.run(sql`INSERT INTO recording_value VALUES('host-after')`);
    return "committed";
  });
  expect(result).toBe("committed");
  expect(write).toHaveBeenCalledOnce();
  expect(f.calls.mock.calls).toEqual([
    ["a", "record"],
    ["b", "record"],
  ]);
  expect(await rows(f.db)).toEqual(["a", "b", "host-after", "host-before"]);
  expect(await rows(f.db, "recording_receipt")).toEqual(["a", "b"]);
});

it("isolates handler, caught child and completion failures before an explicit fresh retry", async () => {
  const f = await fixture(undefined, async (_tx, id) => {
    if (id === "completion") throw failure;
  });
  await withActionRecordingTransaction(f.db, async (session) => {
    await session.record(f.options("earlier"));
    for (const options of [
      f.options("handler", { fail: true }),
      f.options("child", { childFail: true }),
      f.options("completion"),
    ])
      await expect(session.record(options)).rejects.toBe(failure);
    expect(await rows(session.db)).toEqual(["earlier"]);
    expect(await rows(session.db, "recording_receipt")).toEqual(["earlier"]);
    await session.record(f.options("retry"));
  });
  expect(await rows(f.db)).toEqual(["earlier", "retry"]);
});

it.each(["orchestration", "commit"])(
  "rolls all released root savepoints back after %s failure",
  async (kind) => {
    const f = await fixture();
    await f.db.run(sql`CREATE TABLE recording_parent(id TEXT PRIMARY KEY)`);
    await f.db.run(
      sql`CREATE TABLE recording_deferred(id TEXT REFERENCES recording_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
    );
    await expect(
      withActionRecordingTransaction(f.db, async (session) => {
        await session.record(f.options("a"));
        await session.record(f.options("b"));
        if (kind === "orchestration") throw failure;
        await session.db.run(sql`INSERT INTO recording_deferred VALUES('missing')`);
        return "must not escape a failed commit";
      }),
    ).rejects.toThrow();
    expect(await rows(f.db)).toEqual([]);
    expect(await rows(f.db, "recording_receipt")).toEqual([]);
  },
);

it("requires recording mode and fresh providers without entering rejected roots", async () => {
  const f = await fixture();
  const first = f.options("first");
  await withActionRecordingTransaction(f.db, async (session) => {
    await expect(
      session.record({
        ...f.options("wrong-mode"),
        bindings: createActionBindings({ mode: "replay", bindings: {} }),
      }),
    ).rejects.toThrow("recording bindings");
    await expect(
      session.record({ ...f.options("unsupported"), schemaVersion: 20 }),
    ).rejects.toMatchObject({ code: "action-contract-required" });
    await session.record(first);
    await expect(
      session.record({ ...f.options("reuse"), bindings: first.bindings }),
    ).rejects.toThrow("already been used");
    await session.record(f.options("fresh"));
  });
  expect(f.calls.mock.calls.map(([id]) => id)).toEqual(["first", "fresh"]);
});

it.each(["overlap", "unawaited"])(
  "drains an %s root before outer rollback and closes retained sessions",
  async (kind) => {
    const began = gate(),
      held = gate(),
      returned = gate();
    const f = await fixture(async (input, { context }) => {
      await context.db.run(sql`INSERT INTO recording_value VALUES(${input.id})`);
      began.resolve();
      await held.promise;
    });
    let retained!: ActionRecordingSession;
    const running = withActionRecordingTransaction(f.db, async (session) => {
      retained = session;
      const first = session.record(f.options("a"));
      await began.promise;
      if (kind === "overlap") {
        await expect(session.record(f.options("b"))).rejects.toThrow("sequentially");
        returned.resolve();
        await expect(first).rejects.toThrow("sequentially");
      } else {
        returned.resolve();
        void first.catch(() => {});
      }
    });
    await returned.promise;
    let settled = false;
    void running.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    held.resolve();
    await expect(running).rejects.toThrow(kind === "overlap" ? "sequentially" : "outstanding root");
    await expect(retained.record(f.options("late"))).rejects.toThrow("closed");
    expect(await rows(f.db)).toEqual([]);
  },
);

it.each(["mode", "input"])(
  "refuses reentrant recording admission through %s and rolls earlier roots back",
  async (phase) => {
    const f = await fixture();
    await expect(
      withActionRecordingTransaction(f.db, async (session) => {
        await session.record(f.options("earlier"));
        let nested: Promise<unknown> | undefined,
          armed = true;
        const reenter = () => {
          if (armed) {
            armed = false;
            nested = session.record(f.options("nested"));
          }
        };
        const options = f.options("outer");
        const supplied =
          phase === "mode"
            ? {
                ...options,
                bindings: new Proxy(options.bindings, {
                  get(target, key, receiver) {
                    if (key === "mode") reenter();
                    return Reflect.get(target, key, receiver);
                  },
                }),
              }
            : {
                ...options,
                invocation: {
                  ...options.invocation,
                  input: new Proxy(options.invocation.input as Input, {
                    ownKeys(target) {
                      reenter();
                      return Reflect.ownKeys(target);
                    },
                  }),
                },
              };
        await expect(session.record(supplied)).rejects.toThrow("sequentially");
        await expect(nested).rejects.toThrow("sequentially");
      }),
    ).rejects.toThrow("sequentially");
    expect(f.calls.mock.calls.map(([id]) => id)).toEqual(["earlier"]);
    expect(await rows(f.db)).toEqual([]);
  },
);

it.each(["SAVEPOINT", "RELEASE SAVEPOINT", "cleanup"])(
  "latches %s failure through a caught recording error",
  async (phase) => {
    const f = await fixture(undefined, async (tx, id) => {
      if (phase === "cleanup" && id === "bad") {
        await tx.run(sql`RELEASE SAVEPOINT kozane_action_record_2`);
        throw failure;
      }
    });
    const dialect = new SQLiteAsyncDialect();
    let injected = false;
    const db = createDatabaseAdapter(new Proxy(f.db, {}), {
      write: (work) =>
        withTx(f.db, async (tx) =>
          work(
            new Proxy(tx, {
              get(target, key) {
                if (key === "run")
                  return (query: SQL) => {
                    if (
                      !injected &&
                      phase !== "cleanup" &&
                      dialect.sqlToQuery(query).sql === `${phase} kozane_action_record_2`
                    ) {
                      injected = true;
                      return Promise.reject(failure);
                    }
                    return target.run(query);
                  };
                const value = Reflect.get(target, key, target);
                return typeof value === "function" ? value.bind(target) : value;
              },
            }),
          ),
        ),
      read: async () => {
        throw Error("Unexpected read");
      },
    });
    let caught: unknown;
    const operation = withActionRecordingTransaction(db, async (session) => {
      await session.record(f.options("earlier"));
      try {
        await session.record(f.options("bad"));
      } catch (error) {
        caught = error;
      }
      if (phase === "cleanup") expect(caught).toBeInstanceOf(ActionRecordingCleanupError);
      else expect(caught).toBe(failure);
      await expect(session.record(f.options("later"))).rejects.toBe(caught);
    });
    await operation.then(
      () => {
        throw Error("A failed recording boundary must roll back");
      },
      (error) => {
        expect(error).toBe(caught);
      },
    );
    expect(await rows(f.db)).toEqual([]);
    expect(await rows(f.db, "recording_receipt")).toEqual([]);
  },
);
