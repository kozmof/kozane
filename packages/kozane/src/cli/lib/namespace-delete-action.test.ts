import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  runActionGroup,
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
} from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { namespaces } from "@kozane/core/services";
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
import { deleteNamespaceWithActions, type NamespaceDeletionLocalWork } from "./namespace-action.js";
import { prepareCliReferenceAction } from "./reference-action.js";

const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222",
  third = "33333333-3333-4333-8333-333333333333";
const collision = "99999999-9999-4999-8999-111111100000",
  oldest = "00000000-0000-4000-8000-000000000000";
const value = createServiceContext();
afterEach(() => vi.restoreAllMocks());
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
  variant: "populated" | "single" | "empty" | "collision" | "older" = "populated",
  bulk = 0,
) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespace},'Main',1),(${other},'Other',0),(${third},'Third',0)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p',${namespace},'General',1),('p2',${namespace},'Extra',0),('op',${other},'General',1),('tp',${third},'General',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l',${namespace},'Base',1),('l2',${namespace},'Extra',0),('ol',${other},'Base',1),('tl',${third},'Base',1)`,
  );
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Global scope')`);
  await db.run(
    sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame','scope',${namespace},0,0,100,100),('foreign-frame','scope',${other},0,0,100,100)`,
  );
  await db.run(
    sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray',${namespace},'Tray'),('foreign-tray',${other},'Foreign tray')`,
  );
  await db.run(
    sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES('warp',${namespace},1,2),('foreign-warp',${other},3,4)`,
  );
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached',${namespace},'scope','Attached',9007199254740993,9223372036854775807),('foreign-attached',${other},'scope','Foreign',9007199254740993,9223372036854775807),('unplaced',NULL,'scope','Unplaced',9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,taskspace_id,created_at,updated_at) VALUES('first','p','l','First','attached',9007199254740993,9223372036854775807),('orphan-member','op','ol','Orphan member','attached',9007199254740993,9223372036854775807),('span-one','op','ol','Span one','foreign-attached',9007199254740993,9223372036854775807),('span-two','op','ol','Span two',NULL,9007199254740993,9223372036854775807),('keep-one','tp','tl','Keep one',NULL,9007199254740993,9223372036854775807),('keep-two','tp','tl','Keep two',NULL,9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,created_at,updated_at) VALUES('stored','p2','l2','Stored','tray',0,9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO scope_rel VALUES('scope','first'),('scope','stored'),('scope','orphan-member')`,
  );
  await db.run(sql`INSERT INTO glue VALUES('orphan'),('span'),('keep')`);
  await db.run(
    sql`INSERT INTO glue_rel VALUES('orphan','first'),('orphan','orphan-member'),('span','stored'),('span','span-one'),('span','span-two'),('keep','keep-one'),('keep','keep-two')`,
  );
  if (variant === "single" || variant === "empty") {
    await namespaces.remove(db, value, other);
    await namespaces.remove(db, value, third);
    if (variant === "empty") await namespaces.remove(db, value, namespace);
  }
  if (variant === "collision" || variant === "older")
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES(${variant === "collision" ? collision : oldest},'Additional',0)`,
    );
  for (let offset = 0; offset < bulk; offset += 150) {
    const rows = Array.from(
      { length: Math.min(150, bulk - offset) },
      (_, i) => sql`(${`bulk-${offset + i}`},'p','l','Bulk',9007199254740993,9223372036854775807)`,
    );
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES ${sql.join(rows, sql`,`)}`,
    );
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('foreign-attached','local/foreign','workspace_relative',9223372036854775807),('absent','local/absent','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "namespace-delete-portable") => history!.persistence(id);
  const now = () => {
    throw Error("Unexpected clock");
  };
  const portable = (allocateId: () => string) =>
    composeActionsV3({
      db,
      id: "namespace-delete-portable-root",
      registry: prepareCliReferenceAction(value).registry,
      schemaVersion: migrations.at(-1)!.idx,
      value,
      bindings: createActionBindings({ mode: "record", allocateId, now }),
      ...persistence(),
      readers: {},
      operation: async (actions) =>
        actions.dispatch(["delete"], "namespaces.remove", { args: { namespaceId: namespace } }),
    });
  const run = (options: Partial<Parameters<typeof deleteNamespaceWithActions>[0]> = {}) =>
    deleteNamespaceWithActions({
      db,
      context: value,
      target: "1111111",
      ...options,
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
  const registry = () => prepareCliReferenceAction(value).registry;
  const invoke = (id: string, kind: string, input: unknown) =>
    runActionGroup({
      db,
      schemaVersion: migrations.at(-1)!.idx,
      registry: registry(),
      invocation: { id, kind, contractVersion: 3, input },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected allocation");
        },
        now,
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence(id),
    });
  const defaults = async () =>
    (await db.values(sql`SELECT id FROM namespace WHERE is_default=1 ORDER BY id`)).map(
      (row) => row[0],
    );
  return {
    db,
    source,
    history,
    persistence,
    portable,
    run,
    state,
    registry,
    invoke,
    defaults,
  };
}
it("records the full namespace ID and preserves exact cascades, surviving glue and local attachments", async () => {
  const f = await fixture(),
    before = await f.state(),
    result = await f.run();
  expect(result).toMatchObject({ id: namespace, name: "Main", ids: [namespace, other, third] });
  expect(result.group.invocation).toEqual({
    id: result.group.invocation.id,
    kind: "system.compose",
    contractVersion: 3,
    input: {
      args: {},
      body: {
        children: [
          {
            id: result.group.executions[1].id,
            path: ["delete"],
            kind: "namespaces.remove",
            input: { args: { namespaceId: namespace } },
          },
        ],
      },
    },
  });
  expect(result.group.executions.map((entry) => entry.kind)).toEqual([
    "system.compose",
    "namespaces.remove",
  ]);
  expect(Object.values(result.group.generated)).toEqual([
    { type: "child-id", value: result.group.executions[1].id },
  ]);
  const after = await f.state(),
    removed: Record<string, string[]> = {
      namespace: [namespace],
      partition: ["p", "p2"],
      layer: ["l", "l2"],
      inventory: ["tray"],
      warp: ["warp"],
      taskspace: ["attached"],
      card: ["first", "stored"],
      scope_area: ["frame"],
      glue: ["orphan"],
    };
  const expected = before.rows
    .filter((entry) => {
      if (removed[entry.table]?.includes(String(entry.row.id?.[1]))) return false;
      if (entry.table === "scope_rel" && ["first", "stored"].includes(String(entry.row.card_id[1])))
        return false;
      if (
        entry.table === "glue_rel" &&
        (entry.row.glue_id[1] === "orphan" || entry.row.card_id[1] === "stored")
      )
        return false;
      return true;
    })
    .map((entry) => {
      if (entry.table === "namespace" && entry.row.id[1] === other)
        return { ...entry, row: { ...entry.row, is_default: ["integer", "1"] as const } };
      if (entry.table === "card" && entry.row.id[1] === "orphan-member")
        return { ...entry, row: { ...entry.row, taskspace_id: ["null"] as const } };
      return entry;
    });
  expect(after.rows).toEqual(expected);
  expect(after.local).toEqual(before.local);
  expect(await f.defaults()).toEqual([other]);
  await f.history!.verify();
});
it("retains the existing default when removing a non-default namespace", async () => {
  const f = await fixture(),
    before = await f.state();
  await f.run({ target: third });
  expect(await f.defaults()).toEqual([namespace]);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
it("allows deletion of the final namespace while retaining global scopes and detached local metadata", async () => {
  const f = await fixture(true, "single"),
    before = await f.state();
  await f.run();
  const after = await f.state();
  expect(
    after.rows.filter((row) =>
      ["namespace", "partition", "layer", "card", "inventory", "warp"].includes(row.table),
    ),
  ).toEqual([]);
  expect(after.rows.filter((row) => row.table === "scope")).toEqual(
    before.rows.filter((row) => row.table === "scope"),
  );
  expect(after.local).toEqual(before.local);
  expect(await f.defaults()).toEqual([]);
  await f.history!.verify();
});
it("removes namespaces containing more cards than the per-card batch limit", async () => {
  const f = await fixture(true, "populated", 2101),
    before = await f.state();
  await f.run();
  const after = await f.state();
  expect(
    after.rows.filter((row) => row.table === "card").map((row) => row.row.content[1]),
  ).not.toContain("Bulk");
  expect(after.local).toEqual(before.local);
  expect(await f.defaults()).toEqual([other]);
  await f.history!.verify();
}, 60_000);
it.each([
  { variant: "populated", target: "missing", message: "Namespace not found: missing" },
  { variant: "collision", target: "1111111", message: "Ambiguous namespace ID" },
  { variant: "empty", target: "1111111", message: "Namespace not found: 1111111" },
] as const)(
  "refuses $variant target $target before allocation",
  async ({ variant, target, message }) => {
    const f = await fixture(true, variant),
      before = await f.state();
    await expect(f.run({ target })).rejects.toThrow(message);
    expect(await f.state()).toEqual(before);
  },
);
it.each([null, 17])("rejects invalid target %s before entry", async (target) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ target: target as unknown as string })).rejects.toThrow(
    "Invalid namespace reference",
  );
  expect(await f.state()).toEqual(before);
});
it("replays full IDs after names, defaults and short prefixes change under reversed reads", async () => {
  const origin = await fixture(),
    original = await origin.run(),
    destination = await fixture(true, "collision");
  const before = await destination.state();
  await expect(destination.run()).rejects.toThrow("Ambiguous namespace ID");
  expect(await destination.state()).toEqual(before);
  await destination.invoke("rename", "namespaces.rename", {
    args: { namespaceId: namespace },
    body: { name: "Changed" },
  });
  await destination.invoke("default", "namespaces.setDefault", { args: { namespaceId: third } });
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: destination.registry(),
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  const after = await destination.state(),
    expected = await origin.state();
  expect(after.rows.filter((row) => row.table !== "namespace")).toEqual(
    expected.rows.filter((row) => row.table !== "namespace"),
  );
  expect(after.local).toEqual(before.local);
  expect(await destination.defaults()).toEqual([third]);
  await destination.history!.verify();
});
it("replay chooses the oldest current survivor when replacing a deleted default", async () => {
  const origin = await fixture(),
    original = await origin.run(),
    destination = await fixture(true, "older");
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: destination.registry(),
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  expect(await destination.defaults()).toEqual([oldest]);
  await destination.history!.verify();
});
it("owns target, context and local callbacks before entry", async () => {
  const f = await fixture(),
    before = vi.fn(async () => {}),
    complete = vi.fn(async () => {}),
    local = { before, complete };
  const options = { db: f.db, context: { ...value }, target: "1111111", local };
  f.history!.after.enter = async (_tx, entry) => {
    if (entry.parentId === null) {
      Object.assign(options, { target: other });
      Object.assign(options.context, { contentMax: 0 });
      Object.assign(local, {
        before: async () => {
          throw Error("Changed before");
        },
        complete: async () => {
          throw Error("Changed complete");
        },
      });
    }
  };
  const result = await deleteNamespaceWithActions(options);
  expect(result.id).toBe(namespace);
  expect(await f.defaults()).toEqual([other]);
  expect(before).toHaveBeenCalledOnce();
  expect(complete).toHaveBeenCalledOnce();
  const scope = (before.mock.calls[0] as unknown as [unknown, { namespaceId: string }])[1];
  expect(scope).toEqual({ namespaceId: namespace });
  expect(Object.isFrozen(scope)).toBe(true);
  await f.history!.verify();
});
it("captures ordinary namespace deletion with UUIDv7 identities", async () => {
  const f = await fixture(),
    result = await f.run();
  for (const id of [result.group.invocation.id, result.group.executions[1].id])
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(result.group.invocation.contractVersion).toBe(3);
  expect(Object.values(result.group.generated)).toEqual([
    { type: "child-id", value: result.group.executions[1].id },
  ]);
  expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it("requires a host before namespace reference reads or local work", async () => {
  const f = await fixture(false),
    before = await f.state(),
    local = { before: vi.fn(async () => {}), complete: vi.fn(async () => {}) };
  await expect(f.run({ local })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  expect(local.before).not.toHaveBeenCalled();
  expect(local.complete).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("ignores the removed recording option for namespace deletion", async () => {
  const f = await fixture(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  const options = { db: f.db, context: value, target: "1111111" };
  Object.defineProperty(options, "recording", { get: getter });
  await deleteNamespaceWithActions(options);
  expect(getter).not.toHaveBeenCalled();
  await f.history!.verify();
});
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors for namespace deletion",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(f.run()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each(["before", "complete"] as const)(
  "requires the local %s callback before entry",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      local = { before: async () => {}, complete: async () => {} };
    Object.assign(local, { [hook]: undefined });
    await expect(f.run({ local })).rejects.toThrow(
      "Namespace deletion requires before and complete local hooks",
    );
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  "namespace",
  "card",
  "glue",
  "scope_area",
  "taskspace",
  "default",
  "publication",
  "commit",
])("rolls back %s failure and retries with fresh bindings", async (stage) => {
  const f = await fixture();
  let connection = f.db;
  if (["namespace", "card", "glue", "scope_area", "taskspace", "default"].includes(stage))
    f.history!.after.enter = async (tx, entry) => {
      if (entry.parentId !== null)
        await tx.run(
          stage === "default"
            ? sql`CREATE TRIGGER refuse_delete BEFORE UPDATE ON namespace WHEN NEW.is_default=1 BEGIN SELECT RAISE(ABORT,'refused default'); END`
            : sql.raw(
                `CREATE TRIGGER refuse_delete BEFORE DELETE ON ${stage} BEGIN SELECT RAISE(ABORT,'refused delete'); END`,
              ),
        );
    };
  if (stage === "publication")
    f.history!.publication.run = async () => {
      throw Error("Refused publication");
    };
  if (stage === "commit") {
    connection = commitRefusal(f.db);
    bindCapturedServiceFixture(connection);
  }
  const before = await f.state(),
    attempt = f.run({ db: connection });
  if (!["publication", "commit"].includes(stage))
    await expectSqlRefusal(attempt, stage === "default" ? "refused default" : "refused delete");
  else
    await expect(attempt).rejects.toThrow(
      stage === "publication" ? "Refused publication" : "Commit refused",
    );
  expect(await f.state()).toEqual(before);
  f.history!.after.enter = undefined;
  f.history!.publication.run = undefined;
  await f.run();
  expect(f.history!.groups).toHaveLength(1);
  expect(await f.defaults()).toEqual([other]);
  await f.history!.verify();
});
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
it.each(["before", "complete"] as const)(
  "preserves local %s errors and rolls back local SQL",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = new ValidationError("Local work refused");
    const local: NamespaceDeletionLocalWork = {
      before: async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed' WHERE taskspace_id='attached'`);
        if (hook === "before") throw failure;
      },
      complete: async () => {
        if (hook === "complete") throw failure;
      },
    };
    await expect(f.run({ local })).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each([false, true])(
  "preserves allocation errors (validation=%s) and retries with a fresh provider",
  async (validation) => {
    const f = await fixture(),
      before = await f.state(),
      failure = validation
        ? new ValidationError("Allocation refused")
        : Error("Allocation refused");
    await expect(
      f.portable(() => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
    await f.run();
    await f.history!.verify();
  },
);
it("runs local work before removal and publication and keeps it outside shared replay", async () => {
  const f = await fixture(),
    events: string[] = [];
  const local: NamespaceDeletionLocalWork = {
    before: async (tx, scope) => {
      events.push("before");
      expect(scope).toEqual({ namespaceId: namespace });
      expect((await tx.values(sql`SELECT id FROM namespace WHERE id=${namespace}`)).length).toBe(1);
      await tx.run(sql`UPDATE taskspace_local SET path='prepared' WHERE taskspace_id='attached'`);
    },
    complete: async (tx) => {
      events.push("complete");
      expect((await tx.values(sql`SELECT id FROM namespace WHERE id=${namespace}`)).length).toBe(0);
      await tx.run(sql`UPDATE taskspace_local SET path='completed' WHERE taskspace_id='attached'`);
    },
  };
  f.history!.publication.run = async (tx) => {
    events.push("publish");
    expect(
      (await tx.values(sql`SELECT path FROM taskspace_local WHERE taskspace_id='attached'`))[0][0],
    ).toBe("completed");
  };
  const original = await f.run({ local });
  expect(events).toEqual(["before", "complete", "publish"]);
  const destination = await fixture(),
    before = await destination.state();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: destination.registry(),
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  expect((await destination.state()).rows).toEqual((await f.state()).rows);
  expect((await destination.state()).local).toEqual(before.local);
  expect(events).toEqual(["before", "complete", "publish"]);
  await destination.history!.verify();
});
