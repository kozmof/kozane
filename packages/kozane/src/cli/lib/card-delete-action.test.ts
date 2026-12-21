import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  withActionReplayTransaction,
  runActionGroup,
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
import { migrations } from "@kozane/core/migrations";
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
import { deleteCardsWithActions, type CardDeletionLocalWork } from "./card-delete-action.js";
import { prepareCliReferenceAction } from "./reference-action.js";

const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  stored = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  retained = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  foreign = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const value = createServiceContext({ contentMax: 1000, canvasWidth: 800, canvasHeight: 600 });
afterEach(() => vi.restoreAllMocks());
const latestSchema = migrations.at(-1)!.idx;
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
async function fixture(captured = true, large = 0, ambiguous = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespace},'Main',1),(${other},'Other',0)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('main-p',${namespace},'General',1),('other-p',${other},'General',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('main-l',${namespace},'Base',0,1),('other-l',${other},'Base',0,1)`,
  );
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Scope')`);
  await db.run(
    sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame','scope',${namespace},0,0,100,100)`,
  );
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,name,scope_id,created_at,updated_at) VALUES('attached',${namespace},'Attached','scope',1600000000,1600000001)`,
  );
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray',${namespace},'Tray')`);
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,z_index,taskspace_id,created_at,updated_at) VALUES(${first},'main-p','main-l','First',10,20,9,'attached',9007199254740993,9223372036854775807),(${retained},'main-p','main-l','Retained',100,200,11,'attached',9007199254740993,9223372036854775807),(${foreign},'other-p','other-l','Foreign',0,0,0,NULL,9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,z_index,inventory_id,inventory_slot,created_at,updated_at) VALUES(${stored},'main-p','main-l','Stored',30,40,7,'tray',0,9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO scope_rel VALUES('scope',${first}),('scope',${stored}),('scope',${retained})`,
  );
  await db.run(sql`INSERT INTO glue VALUES('pair'),('keep')`);
  await db.run(
    sql`INSERT INTO glue_rel VALUES('pair',${first}),('pair',${retained}),('keep',${stored}),('keep',${foreign})`,
  );
  if (ambiguous)
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('99999999-9999-4999-8999-aaaaaaa00000','main-p','main-l','Ambiguous',1,1)`,
    );
  const extra = Array.from({ length: large }, (_, i) => `extra-${String(i).padStart(5, "0")}`);
  for (let offset = 0; offset < extra.length; offset += 150) {
    const rows = extra
      .slice(offset, offset + 150)
      .map((id) => sql`(${id},'main-p','main-l','Bulk',9007199254740993,9223372036854775807)`);
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES ${sql.join(rows, sql`,`)}`,
    );
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id: string) => history!.persistence(id);
  const run = (options: Partial<Parameters<typeof deleteCardsWithActions>[0]> = {}) =>
    deleteCardsWithActions({
      db,
      context: value,
      cards: ["aaaaaaa"],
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
  const portableRemove = (bindings: ReturnType<typeof createActionBindings>) =>
    composeActionsV3({
      db,
      ...prepareCliReferenceAction(value),
      bindings,
      ...persistence("portable"),
      readers: {},
      operation: async (actions) => {
        await actions.dispatch(["delete"], "cards.remove", {
          args: { namespaceId: namespace },
          body: { cardIds: [first] },
        });
      },
    });
  const ids = async () =>
    (await db.values(sql`SELECT id FROM card ORDER BY id`)).map((row) => row[0]);
  return {
    db,
    source,
    history,
    portableRemove,
    persistence,
    run,
    state,
    registry,
    ids,
    extra,
  };
}

it("records one removal child with full IDs and retains caller order", async () => {
  const f = await fixture(),
    before = await f.state();
  const result = await f.run({ cards: ["bbbbbbb", "aaaaaaa"] });
  expect(result).toMatchObject({
    namespaceId: namespace,
    cardIds: [stored, first],
    allIds: expect.arrayContaining([first, stored, retained, foreign]),
  });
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
            kind: "cards.remove",
            input: { args: { namespaceId: namespace }, body: { cardIds: [stored, first] } },
          },
        ],
      },
    },
  });
  expect(result.group.executions.map((entry) => entry.kind)).toEqual([
    "system.compose",
    "cards.remove",
  ]);
  expect(Object.values(result.group.generated)).toEqual([
    { type: "child-id", value: result.group.executions[1].id },
  ]);
  expect(await f.ids()).toEqual([retained, foreign]);
  const after = await f.state();
  expect(
    after.rows.filter((row) => !["card", "glue", "glue_rel", "scope_rel"].includes(row.table)),
  ).toEqual(
    before.rows.filter((row) => !["card", "glue", "glue_rel", "scope_rel"].includes(row.table)),
  );
  expect(after.rows.filter((row) => row.table === "card")).toEqual(
    before.rows.filter(
      (row) => row.table === "card" && ![first, stored].includes(String(row.row.id[1])),
    ),
  );
  expect(after.rows.filter((row) => row.table === "scope_rel")).toEqual(
    before.rows.filter(
      (row) => row.table === "scope_rel" && String(row.row.card_id[1]) === retained,
    ),
  );
  expect(after.rows.filter((row) => row.table === "glue" || row.table === "glue_rel")).toEqual([]);
  expect(after.local).toEqual(before.local);
  await f.history!.verify();
});
it("only dissolves glue groups made orphaned by deletion", async () => {
  const f = await fixture(),
    before = await f.state();
  await f.run();
  const after = await f.state();
  expect(after.rows.filter((row) => row.table === "glue" || row.table === "glue_rel")).toEqual(
    before.rows.filter(
      (row) =>
        (row.table === "glue" && row.row.id[1] === "keep") ||
        (row.table === "glue_rel" && row.row.glue_id[1] === "keep"),
    ),
  );
  expect(after.local).toEqual(before.local);
  await f.history!.verify();
});
it("deletes a complete service batch without changing retained timestamps", async () => {
  const f = await fixture(true, 2000),
    before = await f.state();
  await f.run({ cards: f.extra });
  expect(await f.ids()).toEqual([first, stored, retained, foreign]);
  const after = await f.state();
  expect(after.rows).toEqual(
    before.rows.filter(
      (row) => row.table !== "card" || !["Bulk"].includes(String(row.row.content[1])),
    ),
  );
  expect(after.local).toEqual(before.local);
  await f.history!.verify();
}, 30_000);
it("preserves the legacy refusal above the 2000-card service limit", async () => {
  const f = await fixture(true, 2001),
    before = await f.state();
  await expect(f.run({ cards: f.extra })).rejects.toThrow(
    "Cards must belong to the same namespace.",
  );
  expect(await f.state()).toEqual(before);
}, 30_000);
it("replays full deletion IDs after prefixes become ambiguous, defaults change and reads reverse", async () => {
  const origin = await fixture(),
    original = await origin.run({ cards: ["aaaaaaa", "bbbbbbb"] });
  const destination = await fixture(true, 0, true);
  await expect(destination.run()).rejects.toThrow("Ambiguous");
  await runActionGroup({
    db: destination.db,
    registry: destination.registry(),
    schemaVersion: latestSchema,
    invocation: {
      id: "default-root",
      kind: "namespaces.setDefault",
      contractVersion: 3,
      input: { args: { namespaceId: other } },
    },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => {
        throw Error("Unexpected allocation");
      },
      now: () => {
        throw Error("Unexpected clock");
      },
    }),
    createContext: (actions, db) => ({ actions, db, value }),
    ...destination.persistence("default"),
  });
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  const before = await destination.state();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      registry: destination.registry(),
      schemaVersion: latestSchema,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  const after = await destination.state(),
    expected = await origin.state();
  expect(
    after.rows.filter(
      (row) =>
        row.table !== "namespace" &&
        !(row.table === "card" && row.row.id[1] === "99999999-9999-4999-8999-aaaaaaa00000"),
    ),
  ).toEqual(expected.rows.filter((row) => row.table !== "namespace"));
  expect(after.local).toEqual(before.local);
  await destination.history!.verify();
});
it("owns card references, context and local callbacks before entry", async () => {
  const f = await fixture(),
    cards = ["aaaaaaa"],
    context = { ...value };
  const before = vi.fn(async () => {}),
    complete = vi.fn(async () => {}),
    local = { before, complete };
  const request = { db: f.db, context, cards, local };
  f.history!.after.enter = async (_tx, entry) => {
    if (entry.parentId !== null) return;
    cards[0] = "ddddddd";
    Object.assign(context, { contentMax: 0 });
    Object.assign(local, {
      before: async () => {
        throw Error("Changed local before");
      },
      complete: async () => {
        throw Error("Changed local complete");
      },
    });
  };
  const result = await deleteCardsWithActions(request);
  expect(result.cardIds).toEqual([first]);
  expect(await f.ids()).not.toContain(first);
  expect(await f.ids()).toContain(foreign);
  expect(before).toHaveBeenCalledOnce();
  expect(complete).toHaveBeenCalledOnce();
  const target = before.mock.calls[0] as unknown as [
    unknown,
    { namespaceId: string; cardIds: readonly string[] },
  ];
  expect(target[1]).toEqual({ namespaceId: namespace, cardIds: [first] });
  expect(Object.isFrozen(target[1])).toBe(true);
  expect(Object.isFrozen(target[1].cardIds)).toBe(true);
  await f.history!.verify();
});
it.each([
  { cards: [], message: "Card not found" },
  { cards: ["missing"], message: "Card not found: missing" },
  { cards: ["a"], message: "Ambiguous" },
  { cards: ["aaaaaaa", "ddddddd"], message: "Cards must belong to the same namespace." },
  { cards: ["aaaaaaa", first], message: "Cards must belong to the same namespace." },
])("refuses $cards and preserves exact state", async ({ cards, message }) => {
  const f = await fixture(true, 0, cards[0] === "a"),
    before = await f.state();
  await expect(f.run({ cards })).rejects.toThrow(message);
  expect(await f.state()).toEqual(before);
  expect(f.history!.groups).toEqual([]);
});
it.each(["accessor", "sparse", "extra"])(
  "rejects %s reference arrays without reading entries",
  async (kind) => {
    const f = await fixture(),
      before = await f.state(),
      getter = vi.fn(() => "aaaaaaa"),
      cards = ["aaaaaaa"];
    if (kind === "accessor") Object.defineProperty(cards, 0, { get: getter });
    if (kind === "sparse") delete cards[0];
    if (kind === "extra") Object.assign(cards, { extra: "ignored" });
    await expect(f.run({ cards })).rejects.toThrow("Invalid card references");
    expect(getter).not.toHaveBeenCalled();
    expect(f.history!.groups).toEqual([]);
    expect(await f.state()).toEqual(before);
  },
);
it("captures UUIDv7 roots and children without entity IDs or clocks", async () => {
  const f = await fixture(),
    result = await f.run();
  for (const id of [result.group.invocation.id, result.group.executions[1].id])
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(Object.values(result.group.generated)).toEqual([
    { type: "child-id", value: result.group.executions[1].id },
  ]);
  expect(result.group.invocation.id).not.toBe(result.group.executions[1].id);
  expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it("requires a host before references or local callbacks", async () => {
  const f = await fixture(false),
    before = await f.state(),
    local = { before: vi.fn(async () => {}), complete: vi.fn(async () => {}) };
  await expect(f.run({ cards: ["missing"], local })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  expect(local.before).not.toHaveBeenCalled();
  expect(local.complete).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("ignores the removed deletion recording option", async () => {
  const f = await fixture(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  const options = { db: f.db, context: value, cards: [first] };
  Object.defineProperty(options, "recording", { get: getter });
  await deleteCardsWithActions(options);
  expect(getter).not.toHaveBeenCalled();
  await f.history!.verify();
});
it.each(["card", "glue", "membership", "complete", "commit"] as const)(
  "rolls back %s failure and retries with fresh bindings",
  async (stage) => {
    const f = await fixture();
    let connection: DB = f.db;
    if (stage === "commit") {
      connection = commitRefusal(f.db);
      bindCapturedServiceFixture(connection);
    } else if (stage === "complete")
      f.history!.publication.run = async () => {
        throw Error("Publication refused");
      };
    else
      f.history!.after.enter = async (tx, entry) => {
        if (entry.parentId !== null)
          await tx.run(
            sql.raw(
              `CREATE TRIGGER refuse_delete BEFORE DELETE ON ${stage === "membership" ? "scope_rel" : stage} BEGIN SELECT RAISE(ABORT,'Deletion SQL refused'); END`,
            ),
          );
      };
    const before = await f.state(),
      attempt = f.run({ db: connection });
    if (stage === "card" || stage === "glue" || stage === "membership")
      await expectSqlRefusal(attempt, "Deletion SQL refused");
    else
      await expect(attempt).rejects.toThrow(
        stage === "complete" ? "Publication refused" : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.publication.run = undefined;
    const result = await f.run();
    expect(await f.ids()).not.toContain(first);
    expect(Object.values(result.group.generated)).toEqual([
      { type: "child-id", value: result.group.executions[1].id },
    ]);
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
it.each([false, true])(
  "preserves refused portable child allocation errors (validation=%s) and retries",
  async (validation) => {
    const f = await fixture(),
      before = await f.state(),
      failure = validation ? new ValidationError("Refused child") : Error("Refused child");
    const bindings = createActionBindings({
      mode: "record",
      allocateId: () => {
        throw failure;
      },
      now: () => {
        throw Error("Unexpected clock");
      },
    });
    await expect(f.portableRemove(bindings)).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
    await f.run();
    await f.history!.verify();
  },
);
for (const shape of ["validation", "SQL-shaped"] as const) {
  it.each(["enter", "leave", "complete"] as const)(
    `preserves ${shape} capture %s errors during deletion`,
    async (stage) => {
      const f = await fixture(),
        before = await f.state(),
        failure =
          shape === "validation"
            ? new ValidationError("Some cards do not belong to this namespace")
            : Object.assign(Error("Capture unique refusal"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
      if (stage === "enter")
        f.history!.after.enter = async (_tx, entry) => {
          if (entry.parentId !== null) throw failure;
        };
      else if (stage === "leave")
        f.history!.after.leave = async (_tx, _id, parent) => {
          if (parent !== null) throw failure;
        };
      else
        f.history!.after.complete = async () => {
          throw failure;
        };
      await expect(f.run()).rejects.toBe(failure);
      expect(await f.state()).toEqual(before);
    },
  );
}
it.each(["before", "complete"] as const)(
  "preserves %s local ValidationError identity and rolls back local SQL",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      failure = new ValidationError("Some cards do not belong to this namespace");
    const local: CardDeletionLocalWork = {
      before: async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed' WHERE taskspace_id='attached'`);
        if (stage === "before") throw failure;
      },
      complete: async () => {
        if (stage === "complete") throw failure;
      },
    };
    await expect(f.run({ local })).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each(["before", "complete"] as const)(
  "rejects incomplete local work missing %s before allocation",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      local = { before: async () => {}, complete: async () => {} };
    Object.assign(local, { [stage]: undefined });
    await expect(f.run({ local })).rejects.toThrow(
      "Card deletion requires before and complete local hooks",
    );
    expect(await f.state()).toEqual(before);
    expect(f.history!.groups).toEqual([]);
  },
);
it("orders local capture before removal and completion before publication, with no local callback in replay", async () => {
  const f = await fixture(),
    events: string[] = [];
  const local: CardDeletionLocalWork = {
    before: async (tx, scope) => {
      events.push("before");
      expect(scope).toEqual({ namespaceId: namespace, cardIds: [first] });
      expect((await tx.values(sql`SELECT id FROM card WHERE id=${first}`)).length).toBe(1);
      await tx.run(sql`UPDATE taskspace_local SET path='prepared' WHERE taskspace_id='attached'`);
    },
    complete: async (tx) => {
      events.push("complete");
      expect((await tx.values(sql`SELECT id FROM card WHERE id=${first}`)).length).toBe(0);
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
      registry: destination.registry(),
      schemaVersion: latestSchema,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  expect((await destination.state()).local).toEqual(before.local);
  expect(events).toEqual(["before", "complete", "publish"]);
  await destination.history!.verify();
});

it.each(["before", "complete"] as const)(
  "preserves %s SQL-shaped local errors and rolls back local SQL",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Local unique refusal"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
    const local: CardDeletionLocalWork = {
      before: async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed' WHERE taskspace_id='attached'`);
        if (stage === "before") throw failure;
      },
      complete: async () => {
        if (stage === "complete") throw failure;
      },
    };
    await expect(f.run({ local })).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
