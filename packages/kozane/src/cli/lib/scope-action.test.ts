import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ConflictError, NAME_MAX, ValidationError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV3,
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
  type Tx,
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
  empty = false,
  beforeCapture?: (db: SourceDB) => Promise<void>,
) {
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
  await beforeCapture?.(source);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const allocate = vi.fn((index: number): string => (index === 2 ? createdScope : "scope-child")),
    now = vi.fn(() => {
      throw Error("Scope writes must not allocate clocks");
    });
  const persistence = (id = "scope-replay") => history!.persistence(id);
  const run = (overrides: Partial<Parameters<typeof changeScopeWithActions>[0]> = {}) =>
    changeScopeWithActions({
      db,
      context: value,
      operation: "add",
      scope: "aaaaaaa",
      cards: ["ddddddd"],
      ...overrides,
    });
  const create = (overrides: Partial<Parameters<typeof createScopeWithActions>[0]> = {}) =>
    createScopeWithActions({
      db,
      context: value,
      name: "  New  ",
      ...overrides,
    });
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
    portableCreate: () => {
      let next = 0;
      return composeActionsV3({
        db,
        registry,
        value,
        schemaVersion: migrations.at(-1)!.idx,
        id: "portable-scope-root",
        bindings: createActionBindings({ mode: "record", allocateId: () => allocate(++next), now }),
        ...persistence("portable-scope-set"),
        readers: {},
        operation: async (actions) =>
          actions.dispatch(["create"], "scopes.create", {
            args: { namespaceId: "" },
            body: { name: "New" },
          }),
      });
    },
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
              id: expect.any(String),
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
    expect(Object.values(result.group.generated)).toEqual([
      { type: "child-id", value: result.group.executions[1].id },
    ]);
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
    const target = await fixture();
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
        db: target.db,
        registry: target.registry,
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
        ...target.persistence(runId),
      });
    await withActionReplayTransaction(target.db, async (session) => {
      await session.replay({
        registry: target.registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...target.persistence("scope-replay"),
      });
    });
    expect(await target.members()).toEqual(
      operation === "add" ? cards : operation === "remove" ? [cards[2]] : [],
    );
    expect(Object.values(group.generated)).toEqual([
      { type: "child-id", value: group.executions[1].id },
    ]);
    await target.history!.verify();
  },
);

it.each(["add", "remove", "delete"] as const)(
  "rolls back %s after SQL, capture and commit failures",
  async (operation) => {
    const f = await fixture();
    for (const failure of ["SQL", "capture", "commit"] as const) {
      const options = {
        db: f.db,
        context: value,
        operation,
        scope: "aaaaaaa",
        cards: operation === "remove" ? [cards[0]] : [cards[1]],
      };
      if (failure === "SQL")
        f.history!.after.enter = async (tx, entry) => {
          if (entry.parentId !== null)
            await tx.run(
              sql.raw(
                `CREATE TRIGGER fail_scope_action BEFORE ${operation === "add" ? "INSERT" : "DELETE"} ON scope_rel BEGIN SELECT RAISE(ABORT,'Scope refused'); END`,
              ),
            );
        };
      if (failure === "capture")
        f.history!.publication.run = async () => {
          throw Error("Capture refused");
        };
      if (failure === "commit") {
        options.db = commitRefusal(f.db);
        bindCapturedServiceFixture(options.db);
      }
      const before = await f.state();
      const attempt = changeScopeWithActions(options);
      if (failure === "SQL") await expectSqlRefusal(attempt, "Scope refused");
      else
        await expect(attempt).rejects.toThrow(
          failure === "capture" ? "Capture refused" : "Commit refused",
        );
      expect(await f.state()).toEqual(before);
      f.history!.after.enter = undefined;
      f.history!.publication.run = undefined;
    }
    await f.run({ operation, cards: operation === "remove" ? [cards[0]] : [cards[1]] });
    expect(f.history!.groups).toHaveLength(1);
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
    expect(await f.state()).toEqual(before);
  },
);

it("owns request arrays before host admission yields", async () => {
  const f = await fixture(),
    refs = ["ddddddd"],
    request = {
      db: f.db,
      context: value,
      operation: "add" as const,
      scope: "aaaaaaa",
      cards: refs,
      namespace: undefined as string | undefined,
    };
  f.history!.after.enter = async (_tx, entry) => {
    if (entry.parentId === null) {
      refs[0] = "eeeeeee";
      refs.push("ccccccc");
      request.namespace = other;
    }
  };
  expect((await changeScopeWithActions(request)).cardIds).toEqual([cards[1]]);
  expect(await f.members()).toEqual(cards);
  await f.history!.verify();
});

it.each(["enter", "leave", "complete"] as const)(
  "preserves %s capture validation errors without translating them as membership errors",
  async (phase) => {
    const f = await fixture(),
      before = await f.state(),
      refused = new ValidationError("Capture refused");
    f.history!.after[phase] = async () => {
      throw refused;
    };
    await expect(f.run()).rejects.toBe(refused);
    expect(await f.state()).toEqual(before);
  },
);

it.each(["add", "remove", "delete"] as const)(
  "requires a host for scope %s before reference reads",
  async (operation) => {
    const f = await fixture(false),
      before = await f.state();
    await expect(f.run({ operation })).rejects.toThrow(
      "Managed CLI writes require an enrolled action host",
    );
    expect(await f.state()).toEqual(before);
  },
);
it("captures ordinary scope membership changes durably", async () => {
  const f = await fixture(),
    { group } = await f.run();
  expect(group.executions.map(({ kind }) => kind)).toEqual(["system.compose", "scopes.addMembers"]);
  expect(await f.members()).toEqual(cards);
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});

it("records workspace scope creation with its generated identity and no namespace ownership", async () => {
  const f = await fixture(),
    before = await f.state(),
    result = await f.create();
  const createdScope = result.id;
  expect(result.name).toBe("New");
  expect(result.group.invocation).toMatchObject({
    kind: "system.compose",
    contractVersion: 3,
    input: {
      body: {
        children: [
          {
            id: expect.any(String),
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
  expect(Object.values(result.group.generated)).toHaveLength(2);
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
  const createdScope = (await f.create()).id;
  expect(await f.db.values(sql`SELECT id FROM namespace`)).toEqual([]);
  expect(
    (await f.db.values(sql`SELECT id,name FROM scope`)).map((row) => [row[0], row[1]]),
  ).toEqual([[createdScope, "New"]]);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
it("uses UUIDv7 allocations for ordinary scope creation", async () => {
  const f = await fixture(),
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
it("requires a host for scope creation before changing rows", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(f.create()).rejects.toThrow("Managed CLI writes require an enrolled action host");
  expect(await f.state()).toEqual(before);
});
it.each(["create", "change"] as const)(
  "ignores the removed recording option during scope %s",
  async (kind) => {
    const f = await fixture(),
      options = {
        db: f.db,
        context: value,
        name: "New",
        operation: "add" as const,
        scope: "aaaaaaa",
        cards: ["ddddddd"],
      },
      getter = vi.fn(() => {
        throw Error("Removed recording option was read");
      });
    Object.defineProperty(options, "recording", { get: getter });
    if (kind === "create") await createScopeWithActions(options);
    else await changeScopeWithActions(options);
    expect(getter).not.toHaveBeenCalled();
    await f.history!.verify();
  },
);
it("keeps blank scope names outside the action boundary", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.create({ name: "  " })).rejects.toThrow("Scope name cannot be empty.");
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

it("owns scope creation name and context before entry", async () => {
  const f = await fixture(),
    context = { ...value },
    request = { db: f.db, context, name: "  New  " };
  f.history!.after.enter = async (_tx, entry) => {
    if (entry.parentId === null) {
      request.name = "Alpha";
      context.contentMax = 0;
    }
  };
  expect((await createScopeWithActions(request)).name).toBe("New");
  await f.history!.verify();
});
it("replays scope creation with the recorded identity after defaults change", async () => {
  const f = await fixture(),
    original = await f.create(),
    originalState = await f.state();
  const target = await fixture();
  const targetLocal = await target.state();
  await runActionGroup({
    db: target.db,
    registry: target.registry,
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
      now: target.now,
    }),
    createContext: (actions, db) => ({ actions, db, value }),
    ...target.persistence("default"),
  });
  await withActionReplayTransaction(target.db, async (session) => {
    await session.replay({
      registry: target.registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("create-replay"),
    });
  });
  const after = await target.state();
  expect(after.rows.filter((row) => row.table !== "namespace")).toEqual(
    originalState.rows.filter((row) => row.table !== "namespace"),
  );
  expect(after.local).toEqual(targetLocal.local);
  expect(target.now).not.toHaveBeenCalled();
  await target.history!.verify();
});
it("refuses replay name conflicts without substituting an existing scope identity", async () => {
  const f = await fixture(),
    original = await f.create();
  const target = await fixture();
  await runActionGroup({
    db: target.db,
    registry: target.registry,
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
      now: target.now,
    }),
    createContext: (actions, db) => ({ actions, db, value }),
    ...target.persistence("collision"),
  });
  const before = await target.state();
  await expect(
    withActionReplayTransaction(target.db, async (session) => {
      await session.replay({
        registry: target.registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: original.group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...target.persistence("create-replay"),
      });
    }),
  ).rejects.toThrow();
  expect(await target.state()).toEqual(before);
  expect(
    (await target.db.values(sql`SELECT id FROM scope WHERE name='New'`)).map((row) => row[0]),
  ).toEqual(["other-new-scope"]);
});

it.each(["SQL", "capture", "commit"] as const)(
  "rolls back scope creation on %s failure and permits a fresh retry",
  async (failure) => {
    const f = await fixture();
    let connection = f.db;
    if (failure === "SQL")
      f.history!.after.enter = async (tx, entry) => {
        if (entry.parentId !== null)
          await tx.run(
            sql`CREATE TRIGGER fail_scope_create AFTER INSERT ON scope BEGIN SELECT RAISE(ABORT,'Refused creation'); END`,
          );
      };
    if (failure === "capture")
      f.history!.publication.run = async () => {
        throw Error("Capture refused");
      };
    if (failure === "commit") {
      connection = commitRefusal(f.db);
      bindCapturedServiceFixture(connection);
    }
    const before = await f.state(),
      attempt = f.create({ db: connection });
    if (failure === "SQL") await expectSqlRefusal(attempt, "Refused creation");
    else
      await expect(attempt).rejects.toThrow(
        failure === "capture" ? "Capture refused" : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.publication.run = undefined;
    await f.create();
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
it.each([1, 2])("rolls back scope creation when allocation %s refuses", async (stop) => {
  const f = await fixture(),
    before = await f.state();
  f.allocate.mockImplementation((index) => {
    if (index === stop) throw Error("Allocation refused");
    return `refused-${index}`;
  });
  await expect(f.portableCreate()).rejects.toThrow("Allocation refused");
  expect(await f.state()).toEqual(before);
  await f.create();
  await f.history!.verify();
});

for (const phase of ["enter", "leave", "complete"] as const) {
  for (const failure of ["conflict", "SQL"] as const) {
    it(`keeps capture ${phase} ${failure} errors separate from scope-name conflicts`, async () => {
      const f = await fixture();
      const before = await f.state(),
        refused = new ConflictError('A scope named "New" already exists');
      const fail = async (tx: Tx) => {
        if (failure === "conflict") throw refused;
        await tx.run(
          sql`INSERT INTO taskspace_local VALUES('attached','duplicate','workspace_relative',NULL)`,
        );
      };
      if (phase === "enter")
        f.history!.after.enter = async (tx, entry) => {
          if (entry.parentId !== null) await fail(tx);
        };
      else if (phase === "leave")
        f.history!.after.leave = async (tx, _id, parentId) => {
          if (parentId !== null) await fail(tx);
        };
      else f.history!.after.complete = async (tx) => fail(tx);
      if (failure === "conflict") await expect(f.create()).rejects.toBe(refused);
      else {
        const error = await f.create().catch((error) => error);
        expect(isUniqueConstraintError(error)).toBe(true);
        expect(String(error)).not.toContain('A scope named "New" already exists');
      }
      expect(await f.state()).toEqual(before);
      expect(
        await f.db.values(
          sql`SELECT taskspace_id FROM taskspace_local WHERE taskspace_id='attached'`,
        ),
      ).toHaveLength(1);
    });
  }
}
