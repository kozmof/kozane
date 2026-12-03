import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  withActionReplayTransaction,
  runActionGroup,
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
import { deleteCardsWithActions, type CardDeletionLocalWork } from "./card-delete-action.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  stored = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  retained = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  foreign = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const value = createServiceContext({ contentMax: 1000, canvasWidth: 800, canvasHeight: 600 });
afterEach(() => vi.restoreAllMocks());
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
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => "delete-child"),
    now = vi.fn(() => {
      throw Error("Unexpected clock");
    });
  const persistence = (runId = "delete"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => ({
    id: "delete-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (options: Partial<Parameters<typeof deleteCardsWithActions>[0]> = {}) =>
    deleteCardsWithActions({
      db,
      context: value,
      cards: ["aaaaaaa"],
      recording: captured ? recording() : undefined,
      ...options,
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
  const registry = () => prepareCliReferenceAction(value).registry;
  const ids = async () =>
    (await db.values(sql`SELECT id FROM card ORDER BY id`)).map((row) => row[0]);
  return {
    db,
    source,
    history,
    allocate,
    now,
    recording,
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
    id: "delete-root",
    kind: "system.compose",
    contractVersion: 3,
    input: {
      args: {},
      body: {
        children: [
          {
            id: "delete-child",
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
    { type: "child-id", value: "delete-child" },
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
  expect(f.allocate).toHaveBeenCalledOnce();
  expect(f.now).not.toHaveBeenCalled();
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
  const f = await fixture(false, 2000),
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
});
it("preserves the legacy refusal above the 2000-card service limit", async () => {
  const f = await fixture(false, 2001),
    before = await f.state();
  await expect(f.run({ cards: f.extra })).rejects.toThrow(
    "Cards must belong to the same namespace.",
  );
  expect(await f.state()).toEqual(before);
});
it("replays full deletion IDs after prefixes become ambiguous, defaults change and reads reverse", async () => {
  const origin = await fixture(),
    original = await origin.run({ cards: ["aaaaaaa", "bbbbbbb"] });
  const destination = await fixture(true, 0, true);
  await expect(destination.run()).rejects.toThrow("Ambiguous");
  await runActionGroup({
    db: destination.db,
    registry: destination.registry(),
    schemaVersion: 39,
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
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      registry: destination.registry(),
      schemaVersion: 39,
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
  expect(after.local).toEqual(expected.local);
  expect(destination.allocate).not.toHaveBeenCalled();
  expect(destination.now).not.toHaveBeenCalled();
  await destination.history!.verify();
});
it("owns card references, context, local callbacks and capture hooks before entry", async () => {
  const f = await fixture(),
    cards = ["aaaaaaa"],
    context = { ...value },
    recording = f.recording();
  const before = vi.fn(async () => {}),
    complete = vi.fn(async () => {}),
    local = { before, complete };
  const request = { db: f.db, context, cards, recording, local };
  const enter = recording.persistence.enter;
  Object.assign(recording.persistence, {
    enter: async (...args: Parameters<typeof enter>) => {
      await enter(...args);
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
      Object.assign(recording.persistence, {
        enter: async () => {
          throw Error("Changed enter");
        },
        leave: async () => {
          throw Error("Changed leave");
        },
        complete: async () => {
          throw Error("Changed complete");
        },
      });
    },
  });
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
  expect(f.now).not.toHaveBeenCalled();
  expect(f.allocate).toHaveBeenCalledTimes(
    cards.includes("ddddddd") || cards.includes(first) ? 1 : 0,
  );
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
    expect(f.allocate).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);
it("uses a UUIDv7 child in ordinary workspaces", async () => {
  const f = await fixture(false),
    result = await f.run();
  expect(result.group.invocation.id).toMatch(/^[0-9a-f-]{14}7/);
  expect(result.group.executions[1].id).toMatch(/^[0-9a-f-]{14}7/);
  expect(result.group.invocation.contractVersion).toBe(3);
  expect(await f.ids()).not.toContain(first);
});
it("refuses guarded writes without capture hooks", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ recording: undefined })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(["enter", "leave", "complete"] as const)(
  "requires a complete capture setup including %s",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording();
    Object.assign(recording.persistence, { [hook]: undefined });
    await expect(f.run({ recording })).rejects.toThrow(
      "CLI recording requires enter, leave and complete hooks",
    );
    expect(f.allocate).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);
it.each(["card", "glue", "membership", "complete", "commit"])(
  "rolls back %s failure and retries with fresh bindings",
  async (stage) => {
    const f = await fixture(),
      recording = f.recording();
    if (stage === "card")
      await f.db.run(
        sql.raw(
          "CREATE TRIGGER refuse_delete BEFORE DELETE ON card BEGIN SELECT RAISE(ABORT,'refused delete'); END",
        ),
      );
    if (stage === "glue")
      await f.db.run(
        sql.raw(
          "CREATE TRIGGER refuse_delete BEFORE DELETE ON glue BEGIN SELECT RAISE(ABORT,'refused delete'); END",
        ),
      );
    if (stage === "membership")
      await f.db.run(
        sql.raw(
          "CREATE TRIGGER refuse_delete BEFORE DELETE ON scope_rel BEGIN SELECT RAISE(ABORT,'refused delete'); END",
        ),
      );
    if (stage === "commit") {
      await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      const complete = recording.persistence.complete;
      Object.assign(recording.persistence, {
        complete: async (...args: Parameters<typeof complete>) => {
          await complete(...args);
          await args[0].run(sql`INSERT INTO deferred_child VALUES('missing')`);
        },
      });
    }
    const failure = Error("Refused capture completion");
    if (stage === "complete") {
      const complete = recording.persistence.complete;
      Object.assign(recording.persistence, {
        complete: async (...args: Parameters<typeof complete>) => {
          await complete(...args);
          throw failure;
        },
      });
    }
    const before = await f.state();
    await expect(f.run({ recording })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (["card", "glue", "membership"].includes(stage))
      await f.db.run(sql`DROP TRIGGER refuse_delete`);
    await f.run();
    expect(await f.ids()).not.toContain(first);
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  },
);
it.each([false, true])(
  "preserves refused child allocation errors (validation=%s) and retries",
  async (validation) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording();
    const failure = validation ? new ValidationError("Refused child") : Error("Refused child");
    const bindings = createActionBindings({
      mode: "record",
      allocateId: () => {
        throw failure;
      },
      now: f.now,
    });
    await expect(f.run({ recording: { ...recording, bindings } })).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
    await f.run();
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves %s capture ValidationError identity",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      failure = new ValidationError("Some cards do not belong to this namespace");
    const hook = recording.persistence[stage];
    Object.assign(recording.persistence, {
      [stage]: async (...args: never[]) => {
        await (hook as (...args: never[]) => Promise<void>)(...args);
        throw failure;
      },
    });
    await expect(f.run({ recording })).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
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
    expect(f.allocate).not.toHaveBeenCalled();
  },
);
it("orders local capture before removal and completion before publication, with no local callback in replay", async () => {
  const f = await fixture(),
    recording = f.recording(),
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
  const publish = recording.persistence.complete;
  Object.assign(recording.persistence, {
    complete: async (...args: Parameters<typeof publish>) => {
      events.push("publish");
      expect(
        (
          await args[0].values(sql`SELECT path FROM taskspace_local WHERE taskspace_id='attached'`)
        )[0][0],
      ).toBe("completed");
      await publish(...args);
    },
  });
  const original = await f.run({ local, recording });
  expect(events).toEqual(["before", "complete", "publish"]);
  const destination = await fixture(),
    before = await destination.state();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      registry: destination.registry(),
      schemaVersion: 39,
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
