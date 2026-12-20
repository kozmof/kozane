import { migrations } from "../../../../core/src/generated/migrations.js";
import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  actionContractsV4,
  actionContractsV5,
  ACTION_CONTRACT_VERSION_V5,
  createActionBindings,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  composeActionsV4,
  composeActionsV5,
  runActionGroup,
  withActionReplayTransaction,
  ActionScopeRequiredError,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  withTx,
  withReadTx,
  createDatabaseAdapter,
  type DatabaseHandle,
} from "@kozane/core/database";
import { createActionRegistryCatalog } from "../../../../core/src/actions/registry.js";
import {
  createServiceActionRegistryV1,
  createServiceActionRegistryV2,
} from "../../../../core/src/actions/service-registry.js";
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
import { pruneTaskspaceWithActions } from "./taskspace-prune-action.js";

const value = createServiceContext();
afterEach(() => vi.restoreAllMocks());
const recovery = () => {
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
};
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
async function fixture(captured = true, noNamespaces = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Global')`);
  if (!noNamespaces) {
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
    );
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','General',1),('op','other','General',1)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1),('ol','other','Base',1)`,
    );
    await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray','n','Tray')`);
    await db.run(
      sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame','scope','n',0,0,100,100)`,
    );
  }
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('target',${noNamespaces ? null : "n"},'scope','Target',9007199254740993,9223372036854775807),('unplaced',NULL,'scope','Unplaced',9007199254740993,9223372036854775807),('foreign',${noNamespaces ? null : "other"},'scope','Foreign',9007199254740993,9223372036854775807),(' historical ',${noNamespaces ? null : "n"},NULL,'Historical',9007199254740993,9223372036854775807)`,
  );
  if (!noNamespaces) {
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,taskspace_id,created_at,updated_at) VALUES('stored','p','l','Stored','tray',0,'target',9007199254740993,9223372036854775807),('cross','op','ol','Cross namespace',NULL,NULL,'target',9007199254740993,9223372036854775807),('retained','op','ol','Retained',NULL,NULL,'foreign',9007199254740993,9223372036854775807)`,
    );
    await db.run(sql`INSERT INTO scope_rel VALUES('scope','stored'),('scope','retained')`);
    await db.run(sql`INSERT INTO glue VALUES('keep')`);
    await db.run(sql`INSERT INTO glue_rel VALUES('keep','cross'),('keep','retained')`);
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('target','local/target','workspace_relative',9007199254740993),('unplaced','local/unplaced','absolute',9223372036854775807),('absent','local/absent','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  // Explicit portable boundaries retain providers for contract and composition checks.
  const allocate = vi.fn(() => {
    throw Error("Pruning must not allocate IDs");
  });
  const now = vi.fn(() => {
    throw Error("Pruning must not allocate clocks");
  });
  const persistence = (id = "prune-portable") => history!.persistence(id);
  const portable = () => ({
    id: "prune-portable-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (overrides: Partial<Parameters<typeof pruneTaskspaceWithActions>[0]> = {}) =>
    pruneTaskspaceWithActions({
      db,
      context: value,
      taskspaceId: "target",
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
  const registry = () => createServiceActionRegistryV5(recovery());
  const root = (input: unknown, version = 5, schemaVersion = migrations.at(-1)!.idx) =>
    runActionGroup({
      db,
      registry: registry(),
      schemaVersion,
      invocation: { id: "prune-root", kind: "taskspaces.prune", contractVersion: version, input },
      bindings: portable().bindings,
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence(),
    });
  return { db, source, history, allocate, now, persistence, portable, run, state, registry, root };
}
it("records one prune root, clears card links and preserves all other shared rows and local authorities", async () => {
  const f = await fixture(),
    before = await f.state(),
    group = await f.run();
  expect(group.invocation).toEqual({
    id: group.invocation.id,
    kind: "taskspaces.prune",
    contractVersion: 5,
    input: { args: { taskspaceId: "target" } },
  });
  expect(group.executions).toHaveLength(1);
  expect(group.result).toEqual({ ok: true });
  expect(group.generated).toEqual({});
  const after = await f.state();
  expect(after.rows).toEqual(
    before.rows
      .filter((row) => !(row.table === "taskspace" && row.row.id[1] === "target"))
      .map((row) =>
        row.table === "card" && row.row.taskspace_id[1] === "target"
          ? { ...row, row: { ...row.row, taskspace_id: ["null"] } }
          : row,
      ),
  );
  expect(after.local).toEqual(before.local);
  await f.history!.verify();
});
it.each([false, true])(
  "prunes unplaced taskspaces with no namespace routing (no namespaces=%s)",
  async (noNamespaces) => {
    const f = await fixture(true, noNamespaces),
      before = await f.state(),
      group = await f.run({ taskspaceId: "unplaced" });
    const after = await f.state();
    expect(after.rows).toEqual(
      before.rows.filter((row) => !(row.table === "taskspace" && row.row.id[1] === "unplaced")),
    );
    expect(after.local).toEqual(before.local);
    expect(group.invocation.input).toEqual({ args: { taskspaceId: "unplaced" } });
    await f.history!.verify();
  },
);
it("records an already-absent taskspace as a successful no-op while retaining local evidence", async () => {
  const f = await fixture(),
    before = await f.state(),
    group = await f.run({ taskspaceId: "absent" });
  expect(group.result).toEqual({ ok: true });
  expect(group.executions).toHaveLength(1);
  expect(group.generated).toEqual({});
  expect(
    await f.db.values(sql`SELECT 1 FROM action_effect WHERE effect_set_id=${group.invocation.id}`),
  ).toEqual([]);
  const after = await f.state();
  expect(after.rows).toEqual(before.rows);
  expect(after.local).toEqual(before.local);
  await f.history!.verify();
});
it("retains exact historical IDs without trimming", async () => {
  const f = await fixture(),
    before = await f.state(),
    group = await f.run({ taskspaceId: " historical " });
  expect(group.invocation.input).toEqual({ args: { taskspaceId: " historical " } });
  expect((await f.state()).rows).toEqual(
    before.rows.filter((row) => !(row.table === "taskspace" && row.row.id[1] === " historical ")),
  );
  await f.history!.verify();
});
it("replays full IDs and clears current links while retaining destination local evidence", async () => {
  const origin = await fixture(),
    original = await origin.run(),
    destination = await fixture();
  await destination.db.run(
    sql`UPDATE taskspace_local SET path='local/destination' WHERE taskspace_id='target'`,
  );
  const before = await destination.state();
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: destination.registry(),
      invocation: original.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  const after = await destination.state();
  expect(after.rows).toEqual((await origin.state()).rows);
  expect(after.local).toEqual(before.local);
  await destination.history!.verify();
});
it("permits a replay whose selected record is already absent", async () => {
  const origin = await fixture(),
    group = await origin.run(),
    destination = await fixture();
  await destination.run();
  const before = await destination.state();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: destination.registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("repeat"),
    }),
  );
  const after = await destination.state();
  expect(after.rows).toEqual(before.rows);
  expect(after.local).toEqual(before.local);
  expect(
    await destination.db.values(sql`SELECT 1 FROM action_effect WHERE effect_set_id='repeat'`),
  ).toEqual([]);
  await destination.history!.verify();
});
it("owns taskspace identity, database routing and context before entry", async () => {
  const f = await fixture(),
    other = await fixture(false),
    otherBefore = await other.state();
  const options = { db: f.db, context: { ...value }, taskspaceId: "target" };
  f.history!.after.enter = async () => {
    Object.assign(options, {
      db: other.db,
      taskspaceId: "foreign",
      context: { ...value, contentMax: 0 },
    });
  };
  const group = await pruneTaskspaceWithActions(options);
  expect(group.invocation.input).toEqual({ args: { taskspaceId: "target" } });
  expect(await other.state()).toEqual(otherBefore);
  await f.history!.verify();
});
it("captures ordinary cleanup with a UUIDv7 root and no binding allocations", async () => {
  const f = await fixture(),
    group = await f.run();
  expect(group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(group.generated).toEqual({});
  expect(group.executions).toHaveLength(1);
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it.each(["", null, 17])(
  "refuses invalid helper taskspace ID %s before entry",
  async (taskspaceId) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run({ taskspaceId: taskspaceId as string })).rejects.toThrow(
      "Taskspace ID is required",
    );
    expect(await f.state()).toEqual(before);
  },
);
it("requires a host for pruning before changing shared or local rows", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(f.run()).rejects.toThrow("Managed CLI writes require an enrolled action host");
  expect(await f.state()).toEqual(before);
});
it("ignores the removed recording option for pruning", async () => {
  const f = await fixture(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  const options = { db: f.db, context: value, taskspaceId: "target" };
  Object.defineProperty(options, "recording", { get: getter });
  const group = await pruneTaskspaceWithActions(options);
  expect(getter).not.toHaveBeenCalled();
  expect(group.generated).toEqual({});
  await f.history!.verify();
});
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors for pruning",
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
it.each(["taskspace", "links", "publication", "commit"])(
  "rolls back %s failure and retries with a fresh root",
  async (stage) => {
    const f = await fixture();
    let connection = f.db;
    if (stage === "taskspace" || stage === "links")
      f.history!.after.enter = async (tx) => {
        await tx.run(
          stage === "taskspace"
            ? sql`CREATE TRIGGER refuse_prune BEFORE DELETE ON taskspace BEGIN SELECT RAISE(ABORT,'refused prune'); END`
            : sql`CREATE TRIGGER refuse_prune BEFORE UPDATE ON card WHEN NEW.taskspace_id IS NULL BEGIN SELECT RAISE(ABORT,'refused card unlink'); END`,
        );
      };
    if (stage === "publication")
      f.history!.publication.run = async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed' WHERE taskspace_id='target'`);
        throw Error("Publication refused");
      };
    if (stage === "commit") {
      connection = commitRefusal(f.db);
      const captured = bindCapturedServiceFixture(connection);
      captured.after.complete = async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed' WHERE taskspace_id='target'`);
      };
    }
    const before = await f.state(),
      attempt = f.run({ db: connection });
    if (stage === "taskspace" || stage === "links")
      await expectSqlRefusal(
        attempt,
        stage === "taskspace" ? "refused prune" : "refused card unlink",
      );
    else
      await expect(attempt).rejects.toThrow(
        stage === "publication" ? "Publication refused" : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.publication.run = undefined;
    const group = await f.run();
    expect(group.generated).toEqual({});
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves capture %s ValidationError identity",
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
it("keeps contracts 1–4 pinned and selects version 5 from schema 39", () => {
  const handlers = recovery();
  const older = [
      createServiceActionRegistryV1(handlers),
      createServiceActionRegistryV2(handlers),
      createServiceActionRegistryV3(handlers),
      createServiceActionRegistryV4(handlers),
    ],
    current = createServiceActionRegistryV5(handlers),
    catalog = createActionRegistryCatalog([...older, current]);
  expect(ACTION_CONTRACT_VERSION_V5).toBe(5);
  expect(Object.isFrozen(actionContractsV5)).toBe(true);
  expect(actionContractsV5["taskspaces.prune"]).toBe("syncable");
  expect("taskspaces.prune" in actionContractsV4).toBe(false);
  for (const previous of older)
    expect(() => previous.assertSyncable("taskspaces.prune")).toThrow("Unknown action kind");
  for (const [kind, eligibility] of Object.entries(actionContractsV4))
    expect(actionContractsV5[kind as keyof typeof actionContractsV5]).toBe(eligibility);
  expect(catalog.select(4, 39)).toBe(older[3]);
  expect(catalog.select(5, 39)).toBe(current);
  expect(catalog.select(3, 20)).toBe(older[2]);
  expect(() => catalog.select(5, 38)).toThrow("not supported");
});
it.each([20, 38, migrations.at(-1)!.idx + 1])(
  "rejects unsupported version 5 schema %s before allocation",
  async (schema) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.root({ args: { taskspaceId: "target" } }, 5, schema)).rejects.toThrow(
      "not supported",
    );
    expect(await f.state()).toEqual(before);
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
  },
);
it.each([
  { args: {} },
  { args: { taskspaceId: 7 } },
  { args: { taskspaceId: "target", namespaceId: "n" } },
  { args: { taskspaceId: "target" }, body: {} },
  { args: { taskspaceId: "target", path: "local/target" } },
])("refuses malformed prune envelope %# without side effects", async (input) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.root(input)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
});
it("refuses an empty taskspace ID in a structurally valid envelope", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.root({ args: { taskspaceId: "" } })).rejects.toThrow("taskspaceId is required");
  expect(await f.state()).toEqual(before);
});
it("refuses unscoped registry calls", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(
    withTx(f.db, (tx) =>
      f.registry().execute(
        "taskspaces.prune",
        { args: { taskspaceId: "target" } },
        {
          context: { db: tx, value, actions: undefined as never },
          bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
        },
      ),
    ),
  ).rejects.toBeInstanceOf(ActionScopeRequiredError);
  expect(await f.state()).toEqual(before);
});
it("rejects version 4 roots and composition children without allocating IDs", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.root({ args: { taskspaceId: "target" } }, 4)).rejects.toThrow();
  const options = f.portable();
  await expect(
    composeActionsV4({
      db: f.db,
      id: options.id,
      registry: createServiceActionRegistryV4(recovery()),
      schemaVersion: migrations.at(-1)!.idx,
      bindings: options.bindings,
      value,
      readers: {},
      ...options.persistence,
      operation: async (actions) => {
        await actions.dispatch(
          ["prune"],
          "taskspaces.prune" as never,
          { args: { taskspaceId: "target" } } as never,
        );
      },
    }),
  ).rejects.toThrow("Unknown action kind");
  expect(await f.state()).toEqual(before);
  expect(f.allocate).not.toHaveBeenCalled();
});
it("latches a caught later child failure and rolls back earlier pruning", async () => {
  const f = await fixture(),
    before = await f.state();
  let index = 0;
  await expect(
    composeActionsV5({
      db: f.db,
      id: "prune-compose-root",
      registry: f.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      value,
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => `child-${++index}`,
        now: f.now,
      }),
      ...f.persistence("compose-failure"),
      readers: {},
      operation: async (actions) => {
        await actions.dispatch(["first"], "taskspaces.prune", { args: { taskspaceId: "target" } });
        try {
          await actions.dispatch(["bad"], "taskspaces.prune", {
            args: { taskspaceId: "target" },
            body: {},
          } as never);
        } catch {
          /* The root latch must survive the catch. */
        }
      },
    }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("records and replays nested version 5 prune children", async () => {
  const origin = await fixture();
  let index = 0;
  const group = await composeActionsV5({
    db: origin.db,
    id: "prune-nested-root",
    registry: origin.registry(),
    schemaVersion: migrations.at(-1)!.idx,
    value,
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => `nested-${++index}`,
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
              path: ["prune"],
              kind: "taskspaces.prune",
              input: { args: { taskspaceId: "target" } },
            },
          ],
        },
      });
    },
  });
  expect(group.executions.map((row) => row.kind)).toEqual([
    "system.compose",
    "system.compose",
    "taskspaces.prune",
  ]);
  const destination = await fixture();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: destination.registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  expect((await destination.state()).rows).toEqual((await origin.state()).rows);
  expect(destination.allocate).not.toHaveBeenCalled();
  expect(destination.now).not.toHaveBeenCalled();
  await destination.history!.verify();
});
