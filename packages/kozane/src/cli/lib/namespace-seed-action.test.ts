import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { DEFAULT_LAYER_NAME, DEFAULT_PARTITION_NAME } from "@kozane/core";
import {
  createActionBindings,
  withActionReplayTransaction,
  composeActionsV3,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
  type DB,
} from "@kozane/core/database";
import { createTestDB } from "../../test-utils/db.js";
import { captureApplicationRows } from "../../test-utils/action-tables.js";
import { captureHistoryWriterState } from "../../test-utils/action-history-writer.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import type { DB as SourceDB } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { prepareCliReferenceAction } from "./reference-action.js";
import { seedNamespaceWithActions } from "./namespace-seed-action.js";

afterEach(() => vi.restoreAllMocks());
const ids = ["create-child", "seed-namespace", "seed-partition", "seed-layer", "default-child"];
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
async function fixture(captured = true) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(sql`INSERT INTO scope(id,name) VALUES('global','Retained scope')`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "seed-portable") => history!.persistence(id);
  const portable = (allocateId: () => string) => {
    const runtime = prepareCliReferenceAction(createServiceContext());
    return composeActionsV3({
      db,
      id: "seed-portable-root",
      registry: runtime.registry,
      schemaVersion: runtime.schemaVersion,
      value: runtime.value,
      bindings: createActionBindings({
        mode: "record",
        allocateId,
        now: () => {
          throw Error("Seeding must not allocate clocks");
        },
      }),
      ...persistence(),
      readers: {},
      operation: async (actions) => {
        const created = (await actions.dispatch(["namespace"], "namespaces.create", {
          args: {},
          body: { name: "main" },
        })) as { id: string };
        await actions.dispatch(["default"], "namespaces.setDefault", {
          args: { namespaceId: created.id },
        });
      },
    });
  };
  const local = async () => {
    const result: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      if (["action_workspace_run_context", "action_workspace_selection"].includes(table)) continue;
      const columns = (await db.values(sql.raw(`PRAGMA main.table_info("${table}")`))).map((row) =>
        String(row[1]),
      );
      result[table] = (
        await db.values(
          sql`SELECT ${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(table)}`,
        )
      )
        .map((row) => row[0])
        .sort();
    }
    return result;
  };
  const state = async () => ({
    rows: await captureApplicationRows(source),
    local: await local(),
    writer: await captureHistoryWriterState(source),
    marker: history ? await history.marker() : [],
  });
  return { db, history, persistence, portable, local, state };
}

it.each(["main", ":memory:"] as const)(
  "records and replays the %s seed atomically",
  async (name) => {
    const f = await fixture(),
      before = await f.state();
    const result = await seedNamespaceWithActions({ db: f.db, name });
    const rootId = result.group.invocation.id,
      namespaceId = result.namespace.id;
    expect(result.namespace).toEqual({ id: namespaceId, name, isDefault: true });
    expect(result.group.invocation).toEqual({
      id: rootId,
      kind: "system.compose",
      contractVersion: 3,
      input: {
        args: {},
        body: {
          children: [
            {
              id: result.group.executions[1].id,
              path: ["namespace"],
              kind: "namespaces.create",
              input: { args: {}, body: { name } },
            },
            {
              id: result.group.executions[2].id,
              path: ["default"],
              kind: "namespaces.setDefault",
              input: { args: { namespaceId } },
            },
          ],
        },
      },
    });
    expect(
      result.group.executions.map(({ kind, executionOrd, parentId }) => ({
        kind,
        executionOrd,
        parentId,
      })),
    ).toEqual([
      { kind: "system.compose", executionOrd: 0, parentId: null },
      { kind: "namespaces.create", executionOrd: 1, parentId: rootId },
      { kind: "namespaces.setDefault", executionOrd: 2, parentId: rootId },
    ]);
    expect((await f.db.values(sql`SELECT id,name,is_default FROM namespace`))[0]).toMatchObject({
      0: namespaceId,
      1: name,
      2: 1,
    });
    const partition = (
      await f.db.values(sql`SELECT id,namespace_id,name,is_default FROM partition`)
    )[0];
    const layer = (await f.db.values(sql`SELECT id,namespace_id,name,is_default FROM layer`))[0];
    expect([partition[1], partition[2], partition[3]]).toEqual([
      namespaceId,
      DEFAULT_PARTITION_NAME,
      1,
    ]);
    expect([layer[1], layer[2], layer[3]]).toEqual([namespaceId, DEFAULT_LAYER_NAME, 1]);
    const generated = Object.values(result.group.generated);
    expect(generated).toHaveLength(5);
    expect(generated).toEqual(
      expect.arrayContaining([
        { type: "child-id", value: result.group.executions[1].id },
        { type: "entity-id", value: namespaceId },
        { type: "entity-id", value: partition[0] },
        { type: "entity-id", value: layer[0] },
        { type: "child-id", value: result.group.executions[2].id },
      ]),
    );
    expect(new Set([rootId, ...generated.map((binding) => binding.value)]).size).toBe(6);
    expect((await readActionHistoryRoot(f.db, rootId))!.root.input).toEqual(
      result.group.invocation.input,
    );
    expect(await f.local()).toEqual(before.local);
    await f.history!.verify();
    const target = await fixture(),
      local = await target.local(),
      runtime = prepareCliReferenceAction(createServiceContext());
    await target.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
    await withActionReplayTransaction(target.db, (session) =>
      session.replay({
        registry: runtime.registry,
        schemaVersion: runtime.schemaVersion,
        invocation: result.group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: result.group.generated }),
        createContext: (actions, db) => ({ actions, db, value: runtime.value }),
        ...target.persistence("replay"),
      }),
    );
    expect((await target.state()).rows).toEqual((await f.state()).rows);
    expect(await target.local()).toEqual(local);
    await target.history!.verify();
  },
);

it.each(["create-sql", "default-sql", "enter", "child-entry", "leave", "publication", "commit"])(
  "rolls back %s failure and permits fresh seeding",
  async (stage) => {
    const f = await fixture();
    let connection: DB = f.db;
    if (stage.endsWith("sql"))
      f.history!.after.enter = async (tx, entry) => {
        if (entry.kind === (stage === "create-sql" ? "namespaces.create" : "namespaces.setDefault"))
          await tx.run(
            stage === "create-sql"
              ? sql`CREATE TRIGGER refuse_seed BEFORE INSERT ON layer BEGIN SELECT RAISE(ABORT,'seed creation refused'); END`
              : sql`CREATE TRIGGER refuse_seed BEFORE UPDATE ON namespace BEGIN SELECT RAISE(ABORT,'seed default refused'); END`,
          );
      };
    if (stage === "enter" || stage === "leave")
      f.history!.after[stage] = async () => {
        throw Error("Seed capture refused");
      };
    if (stage === "child-entry")
      f.history!.after.enter = async (_tx, entry) => {
        if (entry.kind === "namespaces.setDefault") throw Error("Default child entry refused");
      };
    if (stage === "publication")
      f.history!.publication.run = async () => {
        throw Error("Seed publication refused");
      };
    if (stage === "commit") {
      connection = commitRefusal(f.db);
      bindCapturedServiceFixture(connection);
    }
    const before = await f.state(),
      attempt = seedNamespaceWithActions({ db: connection, name: "main" });
    if (stage.endsWith("sql"))
      await expectSqlRefusal(
        attempt,
        stage === "create-sql" ? "seed creation refused" : "seed default refused",
      );
    else
      await expect(attempt).rejects.toThrow(
        stage === "commit"
          ? "Commit refused"
          : stage === "child-entry"
            ? "Default child entry refused"
            : stage === "publication"
              ? "Seed publication refused"
              : "Seed capture refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.after.leave = undefined;
    f.history!.publication.run = undefined;
    await seedNamespaceWithActions({ db: f.db, name: "main" });
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);

it("rolls back a portable allocation failure before default selection and retries with fresh bindings", async () => {
  const f = await fixture(),
    before = await f.state();
  let next = 0;
  await expect(
    f.portable(() => {
      if (next === 4) throw Error("Default child allocation refused");
      return ids[next++];
    }),
  ).rejects.toThrow("Default child allocation refused");
  expect(await f.state()).toEqual(before);
  next = 0;
  const group = await f.portable(() => ids[next++]);
  expect(next).toBe(5);
  expect(group.executions.map((entry) => entry.kind)).toEqual([
    "system.compose",
    "namespaces.create",
    "namespaces.setDefault",
  ]);
  await f.history!.verify();
});

it("refuses another seed before child entry or changes to the existing default", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main" });
  const before = await f.state(),
    entered: string[] = [];
  f.history!.after.enter = async (_tx, entry) => {
    entered.push(entry.kind);
  };
  await expect(seedNamespaceWithActions({ db: f.db, name: ":memory:" })).rejects.toThrow(
    "empty namespace table",
  );
  expect(entered).toEqual(["system.compose"]);
  expect(await f.state()).toEqual(before);
});

it("owns the selected name and database before yielding", async () => {
  const f = await fixture(),
    other = await createTestDB();
  const options = { db: f.db, name: "main" as "main" | ":memory:" };
  f.history!.after.enter = async (_tx, entry) => {
    if (entry.parentId === null) {
      options.db = other;
      options.name = ":memory:";
    }
  };
  const result = await seedNamespaceWithActions(options);
  expect(result.namespace.name).toBe("main");
  expect((await other.values(sql`SELECT id FROM namespace`)).length).toBe(0);
  await f.history!.verify();
});

it("refuses unsupported seed names before capture or bindings", async () => {
  const f = await fixture(),
    before = await f.state(),
    enter = vi.fn(async () => {});
  f.history!.after.enter = enter;
  await expect(seedNamespaceWithActions({ db: f.db, name: "different" as never })).rejects.toThrow(
    "initial namespace name",
  );
  expect(enter).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});

it.each(["main", ":memory:"] as const)(
  "captures ordinary %s seeding with UUIDv7 identities",
  async (name) => {
    const f = await fixture(),
      result = await seedNamespaceWithActions({ db: f.db, name });
    expect(result.namespace.isDefault).toBe(true);
    expect(Object.values(result.group.generated)).toHaveLength(5);
    for (const id of [
      result.group.invocation.id,
      ...Object.values(result.group.generated).map((binding) => binding.value),
    ])
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  },
);

it.each(["main", ":memory:"] as const)("requires a host before %s seeding", async (name) => {
  const f = await fixture(false),
    before = await f.state();
  await expect(seedNamespaceWithActions({ db: f.db, name })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  expect(await f.state()).toEqual(before);
});

it("ignores the removed recording option for seeding", async () => {
  const f = await fixture(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  const options = { db: f.db, name: "main" as const };
  Object.defineProperty(options, "recording", { get: getter });
  await seedNamespaceWithActions(options);
  expect(getter).not.toHaveBeenCalled();
  await f.history!.verify();
});

it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors for seeding",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Seed capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(seedNamespaceWithActions({ db: f.db, name: "main" })).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
