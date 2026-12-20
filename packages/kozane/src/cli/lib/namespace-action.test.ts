import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  DEFAULT_LAYER_NAME,
  DEFAULT_PARTITION_NAME,
  NAME_MAX,
  ValidationError,
} from "@kozane/core";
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
import { changeNamespaceWithActions } from "./namespace-action.js";
import { prepareCliReferenceAction } from "./reference-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const value = createServiceContext();
const requests = [
  { operation: "create", name: "  New  " },
  { operation: "default", target: "2222222" },
] as const;
type Request = (typeof requests)[number];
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
async function fixture(captured = true, empty = false, collision = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  if (!empty) {
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespace},'Main',1),(${other},'Other',0)`,
    );
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p',${namespace},'General',1),('op',${other},'General',1)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('l',${namespace},'Base',0,1),('ol',${other},'Base',0,1)`,
    );
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray',${namespace},'Tray')`,
    );
    await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Scope')`);
    await db.run(
      sql`INSERT INTO taskspace(id,namespace_id,name,scope_id,created_at,updated_at) VALUES('attached',${namespace},'Attached','scope',1600000000,1600000001)`,
    );
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,taskspace_id,created_at,updated_at) VALUES('retained','p','l','Retained','tray',0,'attached',9007199254740993,9223372036854775807)`,
    );
    await db.run(sql`INSERT INTO scope_rel VALUES('scope','retained')`);
    if (collision)
      await db.run(
        sql`INSERT INTO namespace(id,name) VALUES('22222222-0000-4000-8000-2222222fffff','Collision')`,
      );
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "namespace-portable") => history!.persistence(id);
  const now = () => {
    throw Error("Namespace changes must not allocate clocks");
  };
  const portable = (allocateId: () => string) =>
    composeActionsV3({
      db,
      id: "namespace-portable-root",
      registry: prepareCliReferenceAction(value).registry,
      schemaVersion: migrations.at(-1)!.idx,
      value,
      bindings: createActionBindings({ mode: "record", allocateId, now }),
      ...persistence(),
      readers: {},
      operation: async (actions) =>
        actions.dispatch(["create"], "namespaces.create", { args: {}, body: { name: "New" } }),
    });
  const run = (request: Request, options: { name?: string; target?: string; db?: DB } = {}) =>
    changeNamespaceWithActions({
      db,
      context: value,
      ...request,
      ...options,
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
  const registry = () => prepareCliReferenceAction(value).registry;
  const invoke = (
    runId: string,
    invocation: Parameters<typeof runActionGroup>[0]["invocation"],
    ids: string[] = [],
  ) => {
    let next = 0;
    return runActionGroup({
      db,
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation,
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          if (!ids[next]) throw Error("Unexpected allocation");
          return ids[next++];
        },
        now,
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence(runId),
    });
  };
  return { db, history, run, state, portable, persistence, registry, invoke };
}

for (const request of requests) {
  it(`records namespace ${request.operation} with exact shared and local preservation`, async () => {
    const f = await fixture(),
      before = await f.state(),
      result = await f.run(request);
    const id = request.operation === "create" ? result.id : other;
    expect(result.id).toBe(id);
    expect(result.name).toBe(request.operation === "create" ? "New" : "Other");
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        body: {
          children: [
            {
              id: result.group.executions[1].id,
              path: [request.operation],
              kind: request.operation === "create" ? "namespaces.create" : "namespaces.setDefault",
              input:
                request.operation === "create"
                  ? { args: {}, body: { name: "  New  " } }
                  : { args: { namespaceId: other } },
            },
          ],
        },
      },
    });
    const generated = Object.values(result.group.generated),
      child = { type: "child-id", value: result.group.executions[1].id };
    expect(generated).toHaveLength(request.operation === "create" ? 4 : 1);
    if (request.operation === "default") expect(generated).toEqual([child]);
    else {
      const [partition] = await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${id}`),
        [layer] = await f.db.values(sql`SELECT id FROM layer WHERE namespace_id=${id}`);
      expect(generated).toEqual(
        expect.arrayContaining([
          child,
          { type: "entity-id", value: id },
          { type: "entity-id", value: partition[0] },
          { type: "entity-id", value: layer[0] },
        ]),
      );
    }
    expect((await readActionHistoryRoot(f.db, result.group.invocation.id))!.root.input).toEqual(
      result.group.invocation.input,
    );
    expect(result.group.executions).toHaveLength(2);
    const after = await f.state();
    expect(after.local).toEqual(before.local);
    const affected =
      request.operation === "create" ? ["namespace", "partition", "layer"] : ["namespace"];
    expect(after.rows.filter((row) => !affected.includes(row.table))).toEqual(
      before.rows.filter((row) => !affected.includes(row.table)),
    );
    if (request.operation === "create") {
      expect(
        (await f.db.values(sql`SELECT name,is_default FROM namespace WHERE id=${id}`)).map(
          (row) => [row[0], row[1]],
        ),
      ).toEqual([["New", 0]]);
      expect(
        (
          await f.db.values(sql`SELECT name,is_default FROM partition WHERE namespace_id=${id}`)
        ).map((row) => [row[0], row[1]]),
      ).toEqual([[DEFAULT_PARTITION_NAME, 1]]);
      expect(
        (
          await f.db.values(
            sql`SELECT name,position,is_default FROM layer WHERE namespace_id=${id}`,
          )
        ).map((row) => [row[0], row[1], row[2]]),
      ).toEqual([[DEFAULT_LAYER_NAME, 0, 1]]);
    }
    expect(
      (await f.db.values(sql`SELECT id FROM namespace WHERE is_default=1`)).map((row) => row[0]),
    ).toEqual([request.operation === "create" ? namespace : other]);
    await f.history!.verify();
  });

  it(`requires a host for namespace ${request.operation} before writes or reference reads`, async () => {
    const f = await fixture(false),
      before = await f.state();
    await expect(f.run(request)).rejects.toThrow(
      "Managed CLI writes require an enrolled action host",
    );
    expect(await f.state()).toEqual(before);
  });
  it.each(["enter", "leave", "complete"] as const)(
    `preserves SQL-shaped %s capture errors for namespace ${request.operation}`,
    async (hook) => {
      const f = await fixture(),
        before = await f.state(),
        failure = Object.assign(Error("Capture unique refusal"), {
          code: "SQLITE_CONSTRAINT_UNIQUE",
        });
      f.history!.after[hook] = async () => {
        throw failure;
      };
      await expect(f.run(request)).rejects.toBe(failure);
      expect(await f.state()).toEqual(before);
    },
  );
  it(`captures ordinary namespace ${request.operation} with UUIDv7 identities`, async () => {
    const f = await fixture(),
      result = await f.run(request);
    const ids = [
      result.group.invocation.id,
      ...Object.values(result.group.generated).map((binding) => binding.value),
    ];
    expect(new Set(ids).size).toBe(request.operation === "create" ? 5 : 2);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  });
  it(`owns namespace ${request.operation} inputs and context before entry`, async () => {
    const f = await fixture(),
      context = { ...value },
      options = { db: f.db, context, ...request };
    f.history!.after.enter = async (_tx, entry) => {
      if (entry.parentId === null) {
        Object.assign(options, {
          operation: request.operation === "create" ? "default" : "create",
          name: "Changed",
          target: namespace,
        });
        Object.assign(context, { contentMax: 0 });
      }
    };
    const result = await changeNamespaceWithActions(options);
    if (request.operation === "default") expect(result.id).toBe(other);
    expect(result.name).toBe(request.operation === "create" ? "New" : "Other");
    expect(result.group.executions[1].kind).toBe(
      request.operation === "create" ? "namespaces.create" : "namespaces.setDefault",
    );
    await f.history!.verify();
  });
  it(`ignores the removed recording option for namespace ${request.operation}`, async () => {
    const f = await fixture(),
      getter = vi.fn(() => {
        throw Error("Removed recording option was read");
      }),
      options = { db: f.db, context: value, ...request };
    Object.defineProperty(options, "recording", { get: getter });
    await changeNamespaceWithActions(options);
    expect(getter).not.toHaveBeenCalled();
    await f.history!.verify();
  });
  it.each(["enter", "leave", "complete"] as const)(
    `preserves capture %s validation errors during namespace ${request.operation}`,
    async (phase) => {
      const f = await fixture(),
        before = await f.state(),
        refused = new ValidationError("Capture refused");
      if (phase === "enter")
        f.history!.after.enter = async (_tx, entry) => {
          if (entry.parentId !== null) throw refused;
        };
      else if (phase === "leave")
        f.history!.after.leave = async (_tx, _id, parent) => {
          if (parent !== null) throw refused;
        };
      else
        f.history!.after.complete = async () => {
          throw refused;
        };
      await expect(f.run(request)).rejects.toBe(refused);
      expect(await f.state()).toEqual(before);
    },
  );
  it.each(["SQL", "capture", "commit"] as const)(
    `rolls back ${request.operation} %s failure and permits a fresh retry`,
    async (failure) => {
      const f = await fixture();
      let connection: DB = f.db;
      if (failure === "SQL")
        f.history!.after.enter = async (tx, entry) => {
          if (entry.parentId !== null)
            await tx.run(
              sql.raw(
                `CREATE TRIGGER fail_namespace ${request.operation === "create" ? "AFTER INSERT ON namespace" : "AFTER UPDATE ON namespace WHEN NEW.is_default=1"} BEGIN SELECT RAISE(ABORT,'Refused namespace'); END`,
              ),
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
        attempt = f.run(request, { db: connection });
      if (failure === "SQL") await expectSqlRefusal(attempt, "Refused namespace");
      else
        await expect(attempt).rejects.toThrow(
          failure === "capture" ? "Capture refused" : "Commit refused",
        );
      expect(await f.state()).toEqual(before);
      f.history!.after.enter = undefined;
      f.history!.publication.run = undefined;
      await f.run(request);
      expect(f.history!.groups).toHaveLength(1);
      await f.history!.verify();
    },
  );
}

it.each(["partition", "layer"] as const)(
  "rolls back namespace creation after %s insertion refuses",
  async (table) => {
    const f = await fixture();
    f.history!.after.enter = async (tx, entry) => {
      if (entry.parentId !== null)
        await tx.run(
          sql.raw(
            `CREATE TRIGGER fail_namespace AFTER INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'Refused substructure'); END`,
          ),
        );
    };
    const before = await f.state();
    await expectSqlRefusal(f.run(requests[0]), "Refused substructure");
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    await f.run(requests[0]);
    await f.history!.verify();
  },
);
it.each([1, 2, 3, 4])(
  "rolls back refused allocation %s without partial namespace structure",
  async (stop) => {
    const f = await fixture(),
      before = await f.state();
    let next = 0;
    await expect(
      f.portable(() => {
        if (++next === stop) throw Error("Allocation refused");
        return `refused-${next}`;
      }),
    ).rejects.toThrow("Allocation refused");
    expect(await f.state()).toEqual(before);
    await f.run(requests[0]);
    await f.history!.verify();
  },
);

it("replays all three created identities after the default namespace changes", async () => {
  const f = await fixture(),
    original = await f.run(requests[0]);
  const id = original.id;
  const partition = (
    await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${id}`)
  )[0][0];
  const layer = (await f.db.values(sql`SELECT id FROM layer WHERE namespace_id=${id}`))[0][0];
  const target = await fixture();
  await target.invoke("default", {
    id: "default-root",
    kind: "namespaces.setDefault",
    contractVersion: 3,
    input: { args: { namespaceId: other } },
  });
  await withActionReplayTransaction(target.db, async (session) => {
    await session.replay({
      registry: target.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    });
  });
  expect(
    (await target.db.values(sql`SELECT id FROM namespace WHERE id=${id}`)).map((row) => row[0]),
  ).toEqual([id]);
  expect(
    (await target.db.values(sql`SELECT id FROM partition WHERE namespace_id=${id}`)).map(
      (row) => row[0],
    ),
  ).toEqual([partition]);
  expect(
    (await target.db.values(sql`SELECT id FROM layer WHERE namespace_id=${id}`)).map(
      (row) => row[0],
    ),
  ).toEqual([layer]);
  expect(
    (await target.db.values(sql`SELECT id FROM namespace WHERE is_default=1`)).map((row) => row[0]),
  ).toEqual([other]);
  await target.history!.verify();
});
it("replays default selection by full ID after rename and an ambiguous short prefix", async () => {
  const f = await fixture(),
    original = await f.run(requests[1]);
  const target = await fixture();
  await target.invoke("rename", {
    id: "rename-root",
    kind: "namespaces.rename",
    contractVersion: 3,
    input: { args: { namespaceId: other }, body: { name: "Changed" } },
  });
  await target.invoke(
    "collision",
    {
      id: "collision-root",
      kind: "namespaces.create",
      contractVersion: 3,
      input: { args: {}, body: { name: "Other" } },
    },
    ["22222222-0000-4000-8000-2222222fffff", "collision-p", "collision-l"],
  );
  const before = await target.state();
  await expect(target.run(requests[1])).rejects.toThrow("Ambiguous namespace ID");
  expect(await target.state()).toEqual(before);
  await withActionReplayTransaction(target.db, async (session) => {
    await session.replay({
      registry: target.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    });
  });
  expect(
    (await target.db.values(sql`SELECT id,name FROM namespace WHERE is_default=1`)).map((row) => [
      row[0],
      row[1],
    ]),
  ).toEqual([[other, "Changed"]]);
  await target.history!.verify();
});

it.each(["2222222", other.toUpperCase(), other.replaceAll("-", "")])(
  "preserves namespace reference resolution for %s",
  async (target) => {
    const f = await fixture();
    expect((await f.run(requests[1], { target })).id).toBe(other);
    await f.history!.verify();
  },
);
it.each(["empty", "missing", "ambiguous"])(
  "refuses %s default selection before allocation",
  async (failure) => {
    const f = await fixture(true, failure === "empty", failure === "ambiguous"),
      before = await f.state();
    await expect(
      f.run(requests[1], failure === "missing" ? { target: "missing" } : {}),
    ).rejects.toThrow(failure === "ambiguous" ? "Ambiguous namespace ID" : "Namespace not found");
    expect(await f.state()).toEqual(before);
  },
);
it("captures selecting the existing default while retaining exact shared state", async () => {
  const f = await fixture(),
    before = await f.state(),
    result = await f.run(requests[1], { target: namespace });
  expect(result.id).toBe(namespace);
  expect((await f.state()).rows).toEqual(before.rows);
  expect((await f.state()).local).toEqual(before.local);
  expect(result.group.executions).toHaveLength(2);
  await f.history!.verify();
});
it("preserves blank and oversized namespace name validation without partial creation", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run(requests[0], { name: "  " })).rejects.toThrow("name is required");
  await expect(f.run(requests[0], { name: "x".repeat(NAME_MAX + 1) })).rejects.toThrow(
    `name must be ${NAME_MAX} characters or fewer`,
  );
  expect(await f.state()).toEqual(before);
});
it("allows duplicate namespace names and leaves the existing default in place", async () => {
  const f = await fixture();
  await f.run(requests[0], { name: "  Main  " });
  expect(await f.db.values(sql`SELECT id FROM namespace WHERE name='Main'`)).toHaveLength(2);
  expect(
    (await f.db.values(sql`SELECT id FROM namespace WHERE is_default=1`)).map((row) => row[0]),
  ).toEqual([namespace]);
  await f.history!.verify();
});
it("creates complete structure in a workspace with no existing namespace", async () => {
  const f = await fixture(true, true),
    before = await f.state();
  const { id } = await f.run(requests[0]);
  expect(
    (await f.db.values(sql`SELECT id,is_default FROM namespace`)).map((row) => [row[0], row[1]]),
  ).toEqual([[id, 0]]);
  expect(
    await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${id} AND is_default=1`),
  ).toHaveLength(1);
  expect(
    await f.db.values(sql`SELECT id FROM layer WHERE namespace_id=${id} AND is_default=1`),
  ).toHaveLength(1);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
