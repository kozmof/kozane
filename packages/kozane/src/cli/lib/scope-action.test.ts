import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  runActionGroup,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext } from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../test-utils/db.js";
import {
  installCapturePrototype,
  captureApplicationRows,
} from "../../test-utils/action-capture.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { changeScopeWithActions } from "./scope-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const scopeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  otherScope = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const cards = [
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
];
const value = createServiceContext();

async function fixture(captured = true) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  for (const [id, name, isDefault, suffix] of [
    [namespace, "Main", 1, "a"],
    [other, "Other", 0, "b"],
  ] as const) {
    await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES(${id},${name},${isDefault})`);
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES(${"p-" + suffix},${id},'Inbox',1)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES(${"l-" + suffix},${id},'Base',0,1)`,
    );
  }
  await db.run(sql`INSERT INTO scope VALUES(${scopeId},'Alpha'),(${otherScope},'Beta')`);
  for (const [index, id] of cards.entries()) {
    const suffix = index === 2 ? "b" : "a";
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES(${id},${"p-" + suffix},${"l-" + suffix},${"Card " + index},9007199254740993,9223372036854775807)`,
    );
  }
  await db.run(sql`INSERT INTO scope_rel VALUES(${scopeId},${cards[0]}),(${scopeId},${cards[2]})`);
  for (const [id, ns] of [
    ["frame-a", namespace],
    ["frame-b", other],
  ] as const)
    await db.run(
      sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES(${id},${scopeId},${ns},0,0,100,100)`,
    );
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,name,scope_id,created_at,updated_at) VALUES('attached',${namespace},'Attached',${scopeId},1600000000,1600000001)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/keep','workspace_relative',9007199254740993),('absent','local/orphan','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => "scope-child"),
    now = vi.fn(() => {
      throw Error("Scope writes must not allocate clocks");
    });
  const persistence = (id = "scope-action"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(id);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = () => ({
    id: "scope-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (overrides: Partial<Parameters<typeof changeScopeWithActions>[0]> = {}) =>
    changeScopeWithActions({
      db,
      context: value,
      operation: "add",
      scope: "aaaaaaa",
      cards: ["ddddddd"],
      recording: recording(),
      ...overrides,
    });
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
    runs: history ? await history.runs() : [],
    marker: history ? await history.marker() : [],
  });
  const members = async () =>
    (
      await db.values(sql`SELECT card_id FROM scope_rel WHERE scope_id=${scopeId} ORDER BY card_id`)
    ).map((row) => row[0]);
  const recover = async () => {
    throw Error("Unexpected local recovery");
  };
  const registry = createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  return {
    db,
    source,
    history,
    allocate,
    now,
    persistence,
    recording,
    run,
    state,
    members,
    registry,
  };
}

it.each(["short", "full"])(
  "records resolved scope and card IDs from %s references",
  async (form) => {
    const f = await fixture(),
      before = await f.state();
    const result = await f.run(
      form === "full" ? { scope: scopeId.toUpperCase(), cards: [cards[1]], namespace } : {},
    );
    expect(result.scopeId).toBe(scopeId);
    expect(result.cardIds).toEqual([cards[1]]);
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        args: {},
        body: {
          children: [
            {
              id: "scope-child",
              path: ["members"],
              kind: "scopes.addMembers",
              input: { args: { namespaceId: namespace, scopeId }, body: { cardIds: [cards[1]] } },
            },
          ],
        },
      },
    });
    expect(await f.members()).toEqual(cards);
    expect((await f.state()).local).toEqual(before.local);
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  },
);

it("removes only requested members of the selected namespace", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run({ operation: "remove", cards: ["ccccccc"] });
  expect(group.executions.map(({ kind }) => kind)).toEqual([
    "system.compose",
    "scopes.removeMembers",
  ]);
  expect(await f.members()).toEqual([cards[2]]);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});

it("records workspace scope deletion with cross-namespace cascades and retained local attachments", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run({ operation: "delete", cards: undefined, namespace: "missing" });
  expect(group.invocation.input).toMatchObject({
    body: {
      children: [
        { path: ["delete"], kind: "scopes.removeWorkspace", input: { args: { scopeId } } },
      ],
    },
  });
  expect(await f.members()).toEqual([]);
  expect(await f.db.values(sql`SELECT id FROM scope WHERE id=${scopeId}`)).toEqual([]);
  expect(await f.db.values(sql`SELECT id FROM scope_area WHERE scope_id=${scopeId}`)).toEqual([]);
  expect((await f.db.values(sql`SELECT scope_id FROM taskspace WHERE id='attached'`))[0][0]).toBe(
    null,
  );
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});

it.each(["scope", "card", "namespace"])(
  "refuses unknown %s references before allocating a child",
  async (field) => {
    const f = await fixture(),
      before = await f.state();
    await expect(
      f.run(
        field === "scope"
          ? { scope: "missing" }
          : field === "card"
            ? { cards: ["missing"] }
            : { namespace: "missing" },
      ),
    ).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    expect(f.allocate).not.toHaveBeenCalled();
  },
);

it.each(["add", "remove"] as const)(
  "refuses foreign cards for %s with the existing CLI message",
  async (operation) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run({ operation, cards: ["eeeeeee"] })).rejects.toThrow(
      "Cards must belong to the selected namespace.",
    );
    expect(await f.state()).toEqual(before);
  },
);

it.each(["add", "remove"] as const)(
  "captures a no-op %s without changing application or local rows",
  async (operation) => {
    const f = await fixture(),
      before = await f.state();
    const { group } = await f.run({
      operation,
      cards: operation === "add" ? [cards[0]] : [cards[1]],
    });
    expect(group.executions).toHaveLength(2);
    expect((await f.state()).rows).toEqual(before.rows);
    expect((await f.state()).local).toEqual(before.local);
    await f.history!.verify();
  },
);

it.each(["add", "remove", "delete"] as const)(
  "replays %s using recorded IDs after lookup becomes ambiguous and defaults change",
  async (operation) => {
    const f = await fixture();
    const { group } = await f.run({
      operation,
      cards: operation === "remove" ? [cards[0]] : [cards[1]],
    });
    await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
    const collision = "aaaaaaaa-0000-4000-8000-aaaaaaafffff";
    for (const [runId, invocation] of [
      [
        "collision",
        {
          id: "collision-root",
          kind: "scopes.create",
          contractVersion: 3,
          input: { args: { namespaceId: namespace }, body: { name: "Collision" } },
        },
      ],
      [
        "default",
        {
          id: "default-root",
          kind: "namespaces.setDefault",
          contractVersion: 3,
          input: { args: { namespaceId: other } },
        },
      ],
    ] as const)
      await runActionGroup({
        db: f.db,
        registry: f.registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => collision,
          now: () => {
            throw Error("Unexpected clock");
          },
        }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence(runId),
      });
    await withActionReplayTransaction(f.db, async (session) => {
      await session.replay({
        registry: f.registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence("scope-replay"),
      });
    });
    expect(await f.members()).toEqual(
      operation === "add" ? cards : operation === "remove" ? [cards[2]] : [],
    );
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  },
);

it.each(["add", "remove", "delete"] as const)(
  "rolls back %s after SQL, capture and deferred commit failures",
  async (operation) => {
    const f = await fixture();
    for (const failure of ["SQL", "capture", "commit"] as const) {
      if (failure === "SQL")
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_scope_action BEFORE ${operation === "add" ? "INSERT" : "DELETE"} ON scope_rel BEGIN SELECT RAISE(ABORT,'Scope refused'); END`,
          ),
        );
      if (failure === "commit") {
        await f.db.run(sql`CREATE TABLE scope_parent(id TEXT PRIMARY KEY)`);
        await f.db.run(
          sql`CREATE TABLE scope_child(id TEXT REFERENCES scope_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_scope_action AFTER ${operation === "add" ? "INSERT" : "DELETE"} ON scope_rel BEGIN INSERT INTO scope_child VALUES('missing'); END`,
          ),
        );
      }
      const before = await f.state(),
        recording = f.recording();
      if (failure === "capture") {
        const complete = recording.persistence.complete;
        Object.assign(recording.persistence, {
          complete: async (...args: Parameters<typeof complete>) => {
            await complete(...args);
            throw Error("Capture refused");
          },
        });
      }
      await expect(
        f.run({ operation, cards: operation === "remove" ? [cards[0]] : [cards[1]], recording }),
      ).rejects.toThrow();
      expect(await f.state()).toEqual(before);
      if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_scope_action`);
    }
    await f.run({ operation, cards: operation === "remove" ? [cards[0]] : [cards[1]] });
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  },
);

it.each(["accessor", "sparse", "extra"] as const)(
  "owns card references without invoking %s metadata",
  async (kind) => {
    const f = await fixture(),
      before = await f.state(),
      getter = vi.fn(() => cards[1]);
    const refs: string[] = kind === "sparse" ? new Array(2) : [cards[1]];
    if (kind === "accessor") Object.defineProperty(refs, "0", { get: getter });
    if (kind === "extra") Object.defineProperty(refs, "extra", { get: getter });
    await expect(f.run({ cards: refs })).rejects.toThrow("Invalid scope card references");
    expect(getter).not.toHaveBeenCalled();
    expect(f.allocate).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);

it("owns request arrays and persistence hooks before entering the boundary", async () => {
  const f = await fixture(),
    recording = f.recording(),
    refs = ["ddddddd"];
  const request = {
    db: f.db,
    context: value,
    operation: "add" as const,
    scope: "aaaaaaa",
    cards: refs,
    namespace: undefined as string | undefined,
    recording,
  };
  const enter = recording.persistence.enter;
  Object.assign(recording.persistence, {
    enter: async (...args: Parameters<typeof enter>) => {
      await enter(...args);
      refs[0] = "eeeeeee";
      refs.push("ccccccc");
      request.namespace = other;
      Object.assign(recording.persistence, {
        complete: async () => {
          throw Error("Changed hooks");
        },
      });
    },
  });
  expect((await changeScopeWithActions(request)).cardIds).toEqual([cards[1]]);
  expect(await f.members()).toEqual(cards);
  await f.history!.verify();
});

it("requires supplied recording hooks to be complete", async () => {
  const f = await fixture(),
    before = await f.state(),
    recording = f.recording();
  Reflect.deleteProperty(recording.persistence, "complete");
  await expect(f.run({ recording })).rejects.toThrow("CLI recording requires");
  expect(await f.state()).toEqual(before);
  expect(f.allocate).not.toHaveBeenCalled();
});

it("preserves capture validation errors without translating them as membership errors", async () => {
  const f = await fixture(),
    before = await f.state(),
    recording = f.recording(),
    refused = new ValidationError("Capture refused");
  Object.assign(recording.persistence, {
    complete: async () => {
      throw refused;
    },
  });
  await expect(f.run({ recording })).rejects.toBe(refused);
  expect(await f.state()).toEqual(before);
});

it("refuses ordinary writes through installed capture guards", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ recording: undefined })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});

it("runs ordinary workspace scopes through an in-memory action group", async () => {
  const f = await fixture(false);
  const { group } = await changeScopeWithActions({
    db: f.db,
    context: value,
    operation: "add",
    scope: scopeId,
    cards: [cards[1]],
  });
  expect(group.executions.map(({ kind }) => kind)).toEqual(["system.compose", "scopes.addMembers"]);
  expect(await f.members()).toEqual(cards);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
