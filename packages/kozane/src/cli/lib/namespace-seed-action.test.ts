import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { DEFAULT_LAYER_NAME, DEFAULT_PARTITION_NAME } from "@kozane/core";
import {
  createActionBindings,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext } from "@kozane/core/database";
import { createTestDB } from "../../test-utils/db.js";
import {
  captureApplicationRows,
  installCapturePrototype,
} from "../../test-utils/action-capture.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { prepareCliReferenceAction } from "./reference-action.js";
import { seedNamespaceWithActions } from "./namespace-seed-action.js";

afterEach(() => vi.restoreAllMocks());
const ids = ["create-child", "seed-namespace", "seed-partition", "seed-layer", "default-child"];
async function fixture() {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(sql`INSERT INTO scope(id,name) VALUES('global','Retained scope')`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = await installCapturePrototype(source);
  const allocate = vi.fn((index: number) => ids[index - 1]),
    now = vi.fn(() => {
      throw Error("Namespace seeding must not allocate clocks");
    });
  const persistence = (id = "seed"): Required<CompositionPersistence> => {
    const hooks = history.hooks(id);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (root = "seed-root", run = "seed") => {
    let next = 0;
    return {
      id: root,
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(++next), now }),
      persistence: persistence(run),
    };
  };
  const local = async () => {
    const result: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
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
    runs: await history.runs(),
    marker: await history.marker(),
  });
  return { db, history, allocate, now, persistence, recording, local, state };
}

it.each(["main", ":memory:"] as const)(
  "records and replays the %s seed atomically",
  async (name) => {
    const f = await fixture(),
      before = await f.state();
    const result = await seedNamespaceWithActions({ db: f.db, name, recording: f.recording() });
    expect(result.namespace).toEqual({ id: ids[1], name, isDefault: true });
    expect(result.group.invocation).toEqual({
      id: "seed-root",
      kind: "system.compose",
      contractVersion: 3,
      input: {
        args: {},
        body: {
          children: [
            {
              id: ids[0],
              path: ["namespace"],
              kind: "namespaces.create",
              input: { args: {}, body: { name } },
            },
            {
              id: ids[4],
              path: ["default"],
              kind: "namespaces.setDefault",
              input: { args: { namespaceId: ids[1] } },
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
      { kind: "namespaces.create", executionOrd: 1, parentId: "seed-root" },
      { kind: "namespaces.setDefault", executionOrd: 2, parentId: "seed-root" },
    ]);
    expect((await f.db.values(sql`SELECT id,name,is_default FROM namespace`))[0]).toMatchObject({
      0: ids[1],
      1: name,
      2: 1,
    });
    expect(
      (await f.db.values(sql`SELECT id,namespace_id,name,is_default FROM partition`))[0],
    ).toMatchObject({ 0: ids[2], 1: ids[1], 2: DEFAULT_PARTITION_NAME, 3: 1 });
    expect(
      (await f.db.values(sql`SELECT id,namespace_id,name,is_default FROM layer`))[0],
    ).toMatchObject({ 0: ids[3], 1: ids[1], 2: DEFAULT_LAYER_NAME, 3: 1 });
    expect(f.allocate).toHaveBeenCalledTimes(5);
    expect(f.now).not.toHaveBeenCalled();
    expect(await f.local()).toEqual(before.local);
    await f.history.verify();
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
    expect(target.allocate).not.toHaveBeenCalled();
    expect(target.now).not.toHaveBeenCalled();
    await target.history.verify();
  },
);

it.each([
  "create-sql",
  "default-sql",
  "allocation",
  "enter",
  "child-entry",
  "leave",
  "publication",
  "commit",
])("rolls back %s failure and permits fresh seeding", async (stage) => {
  const f = await fixture(),
    before = await f.state(),
    recording = f.recording();
  if (stage === "create-sql")
    await f.db.run(
      sql`CREATE TRIGGER refuse_seed BEFORE INSERT ON layer BEGIN SELECT RAISE(ABORT,'seed creation refused'); END`,
    );
  if (stage === "default-sql")
    await f.db.run(
      sql`CREATE TRIGGER refuse_seed BEFORE UPDATE ON namespace BEGIN SELECT RAISE(ABORT,'seed default refused'); END`,
    );
  if (stage === "allocation")
    f.allocate.mockImplementation((index) => {
      if (index === 5) throw Error("Default child allocation refused");
      return ids[index - 1];
    });
  if (stage === "commit") {
    await f.db.run(sql`CREATE TABLE seed_parent(id TEXT PRIMARY KEY)`);
    await f.db.run(
      sql`CREATE TABLE seed_child(id TEXT REFERENCES seed_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
    );
  }
  for (const key of ["enter", "leave", "complete"] as const) {
    const original = recording.persistence[key];
    Object.assign(recording.persistence, {
      [key]: async (...args: Parameters<typeof original>) => {
        await (original as (...args: unknown[]) => Promise<void>)(...args);
        if (stage === key || (stage === "publication" && key === "complete"))
          throw Error("Seed capture refused");
        if (
          stage === "child-entry" &&
          key === "enter" &&
          (args[1] as { kind: string }).kind === "namespaces.setDefault"
        )
          throw Error("Default child entry refused");
        if (stage === "commit" && key === "complete")
          await args[0].run(sql`INSERT INTO seed_child VALUES('absent')`);
      },
    });
  }
  await expect(seedNamespaceWithActions({ db: f.db, name: "main", recording })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  if (stage.endsWith("sql")) await f.db.run(sql`DROP TRIGGER refuse_seed`);
  f.allocate.mockImplementation((index) => ids[index - 1]);
  await seedNamespaceWithActions({ db: f.db, name: "main", recording: f.recording() });
  await f.history.verify();
});

it("refuses another seed without allocating or changing the existing default", async () => {
  const f = await fixture();
  await seedNamespaceWithActions({ db: f.db, name: "main", recording: f.recording() });
  const before = await f.state();
  f.allocate.mockClear();
  await expect(
    seedNamespaceWithActions({
      db: f.db,
      name: ":memory:",
      recording: f.recording("second-root", "second"),
    }),
  ).rejects.toThrow("empty namespace table");
  expect(await f.state()).toEqual(before);
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
});

it("owns the selected name, database and hooks before yielding", async () => {
  const f = await fixture(),
    other = await createTestDB();
  const options = { db: f.db, name: "main" as "main" | ":memory:", recording: f.recording() };
  const pending = seedNamespaceWithActions(options);
  options.db = other;
  options.name = ":memory:";
  options.recording.id = "changed-root";
  Object.assign(options.recording.persistence, { complete: vi.fn() });
  const result = await pending;
  expect(result.namespace.name).toBe("main");
  expect(result.group.invocation.id).toBe("seed-root");
  expect((await other.values(sql`SELECT id FROM namespace`)).length).toBe(0);
  expect(options.recording.persistence.complete).not.toHaveBeenCalled();
  await f.history.verify();
});

it("refuses unsupported seed names before capture or bindings", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    seedNamespaceWithActions({ db: f.db, name: "different" as never, recording: f.recording() }),
  ).rejects.toThrow("initial namespace name");
  expect(await f.state()).toEqual(before);
  expect(f.allocate).not.toHaveBeenCalled();
});

it.each(["main", ":memory:"] as const)(
  "uses UUIDv7 bindings without persistent capture for %s",
  async (name) => {
    const db = await createTestDB();
    const result = await seedNamespaceWithActions({ db, name });
    expect(result.namespace.isDefault).toBe(true);
    expect(Object.values(result.group.generated)).toHaveLength(5);
    for (const binding of Object.values(result.group.generated))
      expect(binding.value).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    expect(
      (await db.values(sql`SELECT name FROM sqlite_schema WHERE name GLOB 'capture_*'`)).length,
    ).toBe(0);
  },
);
