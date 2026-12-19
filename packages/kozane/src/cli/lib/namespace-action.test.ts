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
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext } from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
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
import { changeNamespaceWithActions } from "./namespace-action.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const created = "01900000-0000-7000-8000-000000000001",
  partition = "01900000-0000-7000-8000-000000000002",
  layer = "01900000-0000-7000-8000-000000000003";
const value = createServiceContext();
const requests = [
  { operation: "create", name: "  New  " },
  { operation: "default", target: "2222222" },
] as const;
type Request = (typeof requests)[number];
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
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(
    (index: number) => ["namespace-child", created, partition, layer][index - 1],
  );
  const now = vi.fn(() => {
    throw Error("Namespace changes must not allocate clocks");
  });
  const persistence = (runId = "namespace"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => {
    let next = 0;
    return {
      id: "namespace-root",
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(++next), now }),
      persistence: persistence(),
    };
  };
  const run = (
    request: Request,
    options: { name?: string; target?: string; recording?: CliActionRecording } = {},
  ) =>
    changeNamespaceWithActions({
      db,
      context: value,
      ...request,
      recording: captured ? recording() : undefined,
      ...options,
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
  const registry = () => prepareCliReferenceAction(value, recording()).registry;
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
  return { db, history, run, state, allocate, now, recording, persistence, registry, invoke };
}

for (const request of requests) {
  it(`records namespace ${request.operation} with exact shared and local preservation`, async () => {
    const f = await fixture(),
      before = await f.state(),
      result = await f.run(request);
    const id = request.operation === "create" ? created : other;
    expect(result.id).toBe(id);
    expect(result.name).toBe(request.operation === "create" ? "New" : "Other");
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        body: {
          children: [
            {
              id: "namespace-child",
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
    expect(f.allocate).toHaveBeenCalledTimes(request.operation === "create" ? 4 : 1);
    expect(f.now).not.toHaveBeenCalled();
    const entities = Object.values(result.group.generated).filter(
      (binding) => binding.type === "entity-id",
    );
    expect(entities.map((binding) => binding.value)).toEqual(
      request.operation === "create" ? [created, partition, layer] : [],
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
        (await f.db.values(sql`SELECT name,is_default FROM namespace WHERE id=${created}`)).map(
          (row) => [row[0], row[1]],
        ),
      ).toEqual([["New", 0]]);
      expect(
        (
          await f.db.values(
            sql`SELECT id,name,is_default FROM partition WHERE namespace_id=${created}`,
          )
        ).map((row) => [row[0], row[1], row[2]]),
      ).toEqual([[partition, DEFAULT_PARTITION_NAME, 1]]);
      expect(
        (
          await f.db.values(
            sql`SELECT id,name,position,is_default FROM layer WHERE namespace_id=${created}`,
          )
        ).map((row) => [row[0], row[1], row[2], row[3]]),
      ).toEqual([[layer, DEFAULT_LAYER_NAME, 0, 1]]);
    }
    expect(
      (await f.db.values(sql`SELECT id FROM namespace WHERE is_default=1`)).map((row) => row[0]),
    ).toEqual([request.operation === "create" ? namespace : other]);
    await f.history!.verify();
  });

  it(`requires complete capture routing for guarded namespace ${request.operation}`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(request, { recording: undefined })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  });
  it.each(["enter", "leave", "complete"] as const)(
    `requires the %s hook before namespace ${request.operation} entry`,
    async (hook) => {
      const f = await fixture(),
        before = await f.state(),
        recording = f.recording();
      Object.assign(recording.persistence, { [hook]: undefined });
      await expect(f.run(request, { recording })).rejects.toThrow(
        "CLI recording requires enter, leave and complete hooks",
      );
      expect(f.allocate).not.toHaveBeenCalled();
      expect(await f.state()).toEqual(before);
    },
  );
  it(`uses UUIDv7 in-memory groups for ordinary namespace ${request.operation}`, async () => {
    const f = await fixture(false),
      result = await f.run(request);
    const ids = [
      result.group.invocation.id,
      ...Object.values(result.group.generated).map((binding) => binding.value),
    ];
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
      [],
    );
  });
  it(`owns namespace ${request.operation} inputs, context and hooks before entry`, async () => {
    const f = await fixture(),
      recording = f.recording(),
      context = { ...value };
    const options = { db: f.db, context, ...request, recording };
    const enter = recording.persistence.enter;
    Object.assign(recording.persistence, {
      enter: async (...args: Parameters<typeof enter>) => {
        await enter(...args);
        Object.assign(options, {
          operation: request.operation === "create" ? "default" : "create",
          name: "Changed",
          target: namespace,
        });
        Object.assign(context, { contentMax: 0 });
        Object.assign(recording.persistence, {
          complete: async () => {
            throw Error("Changed hooks");
          },
        });
      },
    });
    const result = await changeNamespaceWithActions(options);
    expect(result.id).toBe(request.operation === "create" ? created : other);
    expect(result.name).toBe(request.operation === "create" ? "New" : "Other");
    await f.history!.verify();
  });
  it.each(["enter", "leave", "complete"] as const)(
    `preserves capture %s validation errors during namespace ${request.operation}`,
    async (phase) => {
      const f = await fixture(),
        before = await f.state(),
        recording = f.recording(),
        refused = new ValidationError("Capture refused");
      if (phase === "enter") {
        const enter = recording.persistence.enter;
        Object.assign(recording.persistence, {
          enter: async (...args: Parameters<typeof enter>) => {
            await enter(...args);
            if (args[1].parentId) throw refused;
          },
        });
      } else if (phase === "leave") {
        const leave = recording.persistence.leave;
        Object.assign(recording.persistence, {
          leave: async (...args: Parameters<typeof leave>) => {
            await leave(...args);
            if (args[2]) throw refused;
          },
        });
      } else
        Object.assign(recording.persistence, {
          complete: async () => {
            throw refused;
          },
        });
      await expect(f.run(request, { recording })).rejects.toBe(refused);
      expect(await f.state()).toEqual(before);
    },
  );
  it.each(["SQL", "capture", "commit"] as const)(
    `rolls back ${request.operation} %s failure and permits a fresh retry`,
    async (failure) => {
      const f = await fixture();
      const trigger =
        request.operation === "create"
          ? "AFTER INSERT ON namespace"
          : "AFTER UPDATE ON namespace WHEN NEW.is_default=1";
      if (failure === "commit") {
        await f.db.run(sql`CREATE TABLE namespace_parent(id TEXT PRIMARY KEY)`);
        await f.db.run(
          sql`CREATE TABLE namespace_child(id TEXT REFERENCES namespace_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_namespace ${trigger} BEGIN INSERT INTO namespace_child VALUES('missing'); END`,
          ),
        );
      } else if (failure === "SQL")
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_namespace ${trigger} BEGIN SELECT RAISE(ABORT,'Refused'); END`,
          ),
        );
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
      await expect(f.run(request, { recording })).rejects.toThrow();
      expect(await f.state()).toEqual(before);
      if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_namespace`);
      await f.run(request);
      expect(await f.history!.runs()).toHaveLength(1);
      await f.history!.verify();
    },
  );
}

it.each(["partition", "layer"] as const)(
  "rolls back namespace creation after %s insertion refuses",
  async (table) => {
    const f = await fixture();
    await f.db.run(
      sql.raw(
        `CREATE TRIGGER fail_namespace AFTER INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'Refused'); END`,
      ),
    );
    const before = await f.state();
    await expect(f.run(requests[0])).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.db.run(sql`DROP TRIGGER fail_namespace`);
    await f.run(requests[0]);
    await f.history!.verify();
  },
);
it.each([1, 2, 3, 4])(
  "rolls back refused allocation %s without partial namespace structure",
  async (stop) => {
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
    await expect(f.run(requests[0], { recording })).rejects.toThrow("Allocation refused");
    expect(await f.state()).toEqual(before);
    await f.run(requests[0]);
    await f.history!.verify();
  },
);

it("replays all three created identities after the default namespace changes", async () => {
  const f = await fixture(),
    original = await f.run(requests[0]);
  await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
  await f.invoke("default", {
    id: "default-root",
    kind: "namespaces.setDefault",
    contractVersion: 3,
    input: { args: { namespaceId: other } },
  });
  await withActionReplayTransaction(f.db, async (session) => {
    await session.replay({
      registry: f.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence("replay"),
    });
  });
  expect(
    (await f.db.values(sql`SELECT id FROM namespace WHERE id=${created}`)).map((row) => row[0]),
  ).toEqual([created]);
  expect(
    (await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${created}`)).map(
      (row) => row[0],
    ),
  ).toEqual([partition]);
  expect(
    (await f.db.values(sql`SELECT id FROM layer WHERE namespace_id=${created}`)).map(
      (row) => row[0],
    ),
  ).toEqual([layer]);
  expect(
    (await f.db.values(sql`SELECT id FROM namespace WHERE is_default=1`)).map((row) => row[0]),
  ).toEqual([other]);
  expect(f.allocate).toHaveBeenCalledTimes(4);
  expect(f.now).not.toHaveBeenCalled();
  await f.history!.verify();
});
it("replays default selection by full ID after rename and an ambiguous short prefix", async () => {
  const f = await fixture(),
    original = await f.run(requests[1]);
  await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
  await f.invoke("rename", {
    id: "rename-root",
    kind: "namespaces.rename",
    contractVersion: 3,
    input: { args: { namespaceId: other }, body: { name: "Changed" } },
  });
  await f.invoke(
    "collision",
    {
      id: "collision-root",
      kind: "namespaces.create",
      contractVersion: 3,
      input: { args: {}, body: { name: "Other" } },
    },
    ["22222222-0000-4000-8000-2222222fffff", "collision-p", "collision-l"],
  );
  const before = await f.state();
  await expect(
    f.run(requests[1], {
      recording: { ...f.recording(), id: "probe-root", persistence: f.persistence("probe") },
    }),
  ).rejects.toThrow("Ambiguous namespace ID");
  expect(await f.state()).toEqual(before);
  await withActionReplayTransaction(f.db, async (session) => {
    await session.replay({
      registry: f.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence("replay"),
    });
  });
  expect(
    (await f.db.values(sql`SELECT id,name FROM namespace WHERE is_default=1`)).map((row) => [
      row[0],
      row[1],
    ]),
  ).toEqual([[other, "Changed"]]);
  expect(f.allocate).toHaveBeenCalledTimes(1);
  expect(f.now).not.toHaveBeenCalled();
  await f.history!.verify();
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
    expect(f.allocate).not.toHaveBeenCalled();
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
  await f.run(requests[0]);
  expect(
    (await f.db.values(sql`SELECT id,is_default FROM namespace`)).map((row) => [row[0], row[1]]),
  ).toEqual([[created, 0]]);
  expect(
    await f.db.values(sql`SELECT id FROM partition WHERE namespace_id=${created} AND is_default=1`),
  ).toHaveLength(1);
  expect(
    await f.db.values(sql`SELECT id FROM layer WHERE namespace_id=${created} AND is_default=1`),
  ).toHaveLength(1);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});
