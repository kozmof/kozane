import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ConflictError, NAME_MAX, ValidationError } from "@kozane/core";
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
import { isUniqueConstraintError } from "../../db/api/utils.js";
import { changeScopeWithActions, createScopeWithActions } from "./scope-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const scopeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  otherScope = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const createdScope = "01900000-0000-7000-8000-000000000001";
const cards = [
  "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
];
const value = createServiceContext();

async function fixture(captured = true, empty = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  if (!empty) {
    for (const [id, name, isDefault, suffix] of [
      [namespace, "Main", 1, "a"],
      [other, "Other", 0, "b"],
    ] as const) {
      await db.run(
        sql`INSERT INTO namespace(id,name,is_default) VALUES(${id},${name},${isDefault})`,
      );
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
    await db.run(
      sql`INSERT INTO scope_rel VALUES(${scopeId},${cards[0]}),(${scopeId},${cards[2]})`,
    );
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
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/keep','workspace_relative',9007199254740993),('absent','local/orphan','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn((index: number) => (index === 2 ? createdScope : "scope-child")),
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
  const recording = () => {
    let next = 0;
    return {
      id: "scope-root",
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(++next), now }),
      persistence: persistence(),
    };
  };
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
  const create = (overrides: Partial<Parameters<typeof createScopeWithActions>[0]> = {}) =>
    createScopeWithActions({
      db,
      context: value,
      name: "  New  ",
      recording: captured ? recording() : undefined,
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
    create,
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

it("records workspace scope creation with its generated identity and no namespace ownership", async () => {
  const f = await fixture(),
    before = await f.state(),
    result = await f.create();
  expect(result.id).toBe(createdScope);
  expect(result.name).toBe("New");
  expect(result.group.invocation).toMatchObject({
    kind: "system.compose",
    contractVersion: 3,
    input: {
      body: {
        children: [
          {
            id: "scope-child",
            path: ["create"],
            kind: "scopes.create",
            input: { args: { namespaceId: "" }, body: { name: "New" } },
          },
        ],
      },
    },
  });
  expect(
    Object.values(result.group.generated).filter((binding) => binding.type === "entity-id"),
  ).toEqual([{ type: "entity-id", value: createdScope }]);
  expect(f.allocate).toHaveBeenCalledTimes(2);
  expect(f.now).not.toHaveBeenCalled();
  expect(
    (await f.db.values(sql`SELECT id,name FROM scope WHERE id=${createdScope}`)).map((row) => [
      row[0],
      row[1],
    ]),
  ).toEqual([[createdScope, "New"]]);
  const after = await f.state();
  expect(after.rows.filter((row) => row.table !== "scope")).toEqual(
    before.rows.filter((row) => row.table !== "scope"),
  );
  expect(after.local).toEqual(before.local);
  await f.history!.verify();
});

it("creates scopes without any namespace and retains local evidence for absent taskspaces", async () => {
  const f = await fixture(true, true),
    before = await f.state();
  await f.create();
  expect(await f.db.values(sql`SELECT id FROM namespace`)).toEqual([]);
  expect(
    (await f.db.values(sql`SELECT id,name FROM scope`)).map((row) => [row[0], row[1]]),
  ).toEqual([[createdScope, "New"]]);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
it("uses UUIDv7 allocations for ordinary scope creation", async () => {
  const f = await fixture(false),
    result = await f.create();
  const ids = [
    result.id,
    result.group.invocation.id,
    ...Object.values(result.group.generated).map((binding) => binding.value),
  ];
  for (const id of ids)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
it("refuses guarded scope creation without complete capture routing", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.create({ recording: undefined })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(["enter", "leave", "complete"] as const)(
  "requires the %s hook before scope creation",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording();
    Object.assign(recording.persistence, { [hook]: undefined });
    await expect(f.create({ recording })).rejects.toThrow(
      "CLI recording requires enter, leave and complete hooks",
    );
    expect(f.allocate).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);
it("keeps blank scope names outside the action boundary", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.create({ name: "  " })).rejects.toThrow("Scope name cannot be empty.");
  expect(f.allocate).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("preserves scope name limits and accepts the maximum trimmed length", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.create({ name: "x".repeat(NAME_MAX + 1) })).rejects.toThrow(
    `name must be ${NAME_MAX} characters or fewer`,
  );
  expect(await f.state()).toEqual(before);
  expect((await f.create({ name: `  ${"x".repeat(NAME_MAX)}  ` })).name).toBe("x".repeat(NAME_MAX));
  await f.history!.verify();
});
it("restores the exact duplicate-scope message after rollback and retains case-sensitive names", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.create({ name: "  Alpha  " })).rejects.toThrow(
    new ConflictError('A scope named "Alpha" already exists'),
  );
  expect(await f.state()).toEqual(before);
  await f.create({ name: "alpha" });
  expect(await f.db.values(sql`SELECT id FROM scope WHERE name IN ('Alpha','alpha')`)).toHaveLength(
    2,
  );
  await f.history!.verify();
});

it("owns scope creation name, context and capture hooks before entry", async () => {
  const f = await fixture(),
    recording = f.recording(),
    context = { ...value };
  const request = { db: f.db, context, name: "  New  ", recording };
  const enter = recording.persistence.enter;
  Object.assign(recording.persistence, {
    enter: async (...args: Parameters<typeof enter>) => {
      await enter(...args);
      request.name = "  Alpha  ";
      Object.assign(context, { contentMax: 0 });
      Object.assign(recording.persistence, {
        complete: async () => {
          throw Error("Changed hooks");
        },
      });
    },
  });
  expect((await createScopeWithActions(request)).name).toBe("New");
  await f.history!.verify();
});
it("replays scope creation with the recorded identity after defaults change", async () => {
  const f = await fixture(),
    before = await f.state(),
    original = await f.create(),
    originalState = await f.state();
  await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
  await runActionGroup({
    db: f.db,
    registry: f.registry,
    schemaVersion: migrations.at(-1)!.idx,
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
      now: f.now,
    }),
    createContext: (actions, db) => ({ actions, db, value }),
    ...f.persistence("default"),
  });
  await withActionReplayTransaction(f.db, async (session) => {
    await session.replay({
      registry: f.registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence("create-replay"),
    });
  });
  const after = await f.state();
  expect(after.rows.filter((row) => row.table !== "namespace")).toEqual(
    originalState.rows.filter((row) => row.table !== "namespace"),
  );
  expect(after.local).toEqual(before.local);
  expect(f.allocate).toHaveBeenCalledTimes(2);
  expect(f.now).not.toHaveBeenCalled();
  await f.history!.verify();
});
it("refuses replay name conflicts without substituting an existing scope identity", async () => {
  const f = await fixture(),
    original = await f.create();
  await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
  await runActionGroup({
    db: f.db,
    registry: f.registry,
    schemaVersion: migrations.at(-1)!.idx,
    invocation: {
      id: "collision-root",
      kind: "scopes.create",
      contractVersion: 3,
      input: { args: { namespaceId: "" }, body: { name: "New" } },
    },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => "other-new-scope",
      now: f.now,
    }),
    createContext: (actions, db) => ({ actions, db, value }),
    ...f.persistence("collision"),
  });
  const before = await f.state();
  await expect(
    withActionReplayTransaction(f.db, async (session) => {
      await session.replay({
        registry: f.registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: original.group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence("create-replay"),
      });
    }),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect(
    (await f.db.values(sql`SELECT id FROM scope WHERE name='New'`)).map((row) => row[0]),
  ).toEqual(["other-new-scope"]);
});

it.each(["SQL", "capture", "commit"] as const)(
  "rolls back scope creation on %s failure and permits a fresh retry",
  async (failure) => {
    const f = await fixture();
    if (failure === "SQL")
      await f.db.run(
        sql`CREATE TRIGGER fail_scope_create AFTER INSERT ON scope BEGIN SELECT RAISE(ABORT,'Refused'); END`,
      );
    if (failure === "commit") {
      await f.db.run(sql`CREATE TABLE scope_create_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE scope_create_child(id TEXT REFERENCES scope_create_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await f.db.run(
        sql`CREATE TRIGGER fail_scope_create AFTER INSERT ON scope BEGIN INSERT INTO scope_create_child VALUES('missing'); END`,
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
    await expect(f.create({ recording })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_scope_create`);
    await f.create();
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  },
);
it.each([1, 2])("rolls back scope creation when allocation %s refuses", async (stop) => {
  const f = await fixture(),
    before = await f.state(),
    recording = f.recording();
  let next = 0;
  Object.assign(recording, {
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => {
        if (++next === stop) throw Error("Allocation refused");
        return `refused-${next}`;
      },
      now: f.now,
    }),
  });
  await expect(f.create({ recording })).rejects.toThrow("Allocation refused");
  expect(await f.state()).toEqual(before);
  await f.create();
  await f.history!.verify();
});

for (const phase of ["enter", "leave", "complete"] as const) {
  for (const failure of ["conflict", "SQL"] as const) {
    it(`keeps capture ${phase} ${failure} errors separate from scope-name conflicts`, async () => {
      const f = await fixture();
      await f.db.run(sql`CREATE TABLE capture_scope_probe(id TEXT PRIMARY KEY)`);
      await f.db.run(sql`INSERT INTO capture_scope_probe VALUES('existing')`);
      const before = await f.state(),
        recording = f.recording(),
        refused = new ConflictError('A scope named "New" already exists');
      const fail = async (tx: Parameters<typeof recording.persistence.enter>[0]) => {
        if (failure === "conflict") throw refused;
        await tx.run(sql`INSERT INTO capture_scope_probe VALUES('existing')`);
      };
      if (phase === "enter") {
        const enter = recording.persistence.enter;
        Object.assign(recording.persistence, {
          enter: async (...args: Parameters<typeof enter>) => {
            await enter(...args);
            if (args[1].parentId) await fail(args[0]);
          },
        });
      } else if (phase === "leave") {
        const leave = recording.persistence.leave;
        Object.assign(recording.persistence, {
          leave: async (...args: Parameters<typeof leave>) => {
            await leave(...args);
            if (args[2]) await fail(args[0]);
          },
        });
      } else {
        const complete = recording.persistence.complete;
        Object.assign(recording.persistence, {
          complete: async (...args: Parameters<typeof complete>) => {
            await complete(...args);
            await fail(args[0]);
          },
        });
      }
      if (failure === "conflict") await expect(f.create({ recording })).rejects.toBe(refused);
      else {
        const error = await f.create({ recording }).catch((error) => error);
        expect(isUniqueConstraintError(error)).toBe(true);
        expect(String(error)).not.toContain('A scope named "New" already exists');
      }
      expect(await f.state()).toEqual(before);
      expect(await f.db.values(sql`SELECT id FROM capture_scope_probe`)).toHaveLength(1);
    });
  }
}
