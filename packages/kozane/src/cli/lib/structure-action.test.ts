import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ConflictError, DefaultLayerError, DefaultPartitionError } from "@kozane/core";
import {
  createActionBindings,
  runActionGroup,
  withActionReplayTransaction,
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
import { NAME_MAX } from "../../lib/constants.js";
import { changeStructureWithActions } from "./structure-action.js";
import { prepareCliReferenceAction } from "./reference-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const basePartition = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  partition = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  foreign = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const baseLayer = "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  layer = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const cards = [
  "ffffffff-ffff-4fff-8fff-ffffffffffff",
  "99999999-9999-4999-8999-999999999999",
  "88888888-8888-4888-8888-888888888888",
  "77777777-7777-4777-8777-777777777777",
];
const value = createServiceContext();
const cases = [
  { label: "create-layer", kind: "layer", operation: "create", name: "  New  " },
  {
    label: "rename-layer",
    kind: "layer",
    operation: "rename",
    target: "Draft",
    name: "  Renamed  ",
  },
  { label: "delete-layer", kind: "layer", operation: "delete", target: "Draft" },
  { label: "create-partition", kind: "partition", operation: "create", name: "  New  " },
  { label: "delete-partition", kind: "partition", operation: "delete", target: "bbbbbbb" },
] as const;
type Case = (typeof cases)[number];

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
async function fixture(captured = true, collision = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespace},'Main',1),(${other},'Other',0)`,
  );
  for (const [id, ns, name, isDefault] of [
    [basePartition, namespace, "Inbox", 1],
    [partition, namespace, "Archive", 0],
    [foreign, other, "Other", 1],
  ] as const)
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES(${id},${ns},${name},${isDefault})`,
    );
  for (const [id, ns, name, position, isDefault] of [
    [baseLayer, namespace, "Base", 0, 1],
    [layer, namespace, "Draft", 3, 0],
    [foreign, other, "Foreign", 0, 1],
  ] as const)
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES(${id},${ns},${name},${position},${isDefault})`,
    );
  if (collision) {
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position) VALUES('eeeeeeee-0000-4000-8000-eeeeeeefffff',${namespace},'DRAFT',4)`,
    );
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name) VALUES('bbbbbbbb-0000-4000-8000-bbbbbbbfffff',${namespace},'Collision')`,
    );
  }
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray',${namespace},'Tray')`);
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,name,scope_id,created_at,updated_at) VALUES('attached',${namespace},'Attached',NULL,1600000000,1600000001)`,
  );
  for (const [index, id] of cards.entries())
    await db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at)
      VALUES(${id},${index === 2 ? foreign : index === 3 ? basePartition : partition},${index === 2 ? foreign : index === 3 ? baseLayer : layer},'Card',${index === 0 ? 4 : index === 1 ? 2 : 7},${index === 1 ? "tray" : null},${index === 1 ? 0 : null},${index === 0 ? "attached" : null},${50 + index},${60 + index},9007199254740993,9223372036854775807)`);
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair',${cards[0]}),('pair',${cards[3]})`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "structure-portable") => history!.persistence(id);
  const run = (
    test: Case,
    options: {
      namespace?: string;
      target?: string;
      name?: string;
      db?: DB;
    } = {},
  ) =>
    changeStructureWithActions({
      db,
      context: value,
      ...test,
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
  const stored = async () =>
    (
      await db.values(
        sql`SELECT id,partition_id,layer_id,z_index,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT),taskspace_id FROM card ORDER BY id`,
      )
    ).map((row) => Array.from({ length: 11 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceAction(value).registry;
  return { db, history, persistence, registry, run, state, stored };
}

for (const test of cases) {
  it(`records ${test.label} with resolved IDs and preserves unrelated data`, async () => {
    const f = await fixture(),
      before = await f.state(),
      stored = await f.stored(),
      result = await f.run(test);
    const id =
      test.operation === "create" ? result.targetId : test.kind === "layer" ? layer : partition;
    expect(result.namespaceId).toBe(namespace);
    expect(result.targetId).toBe(id);
    expect(result.position).toBe(test.label === "create-layer" ? 4 : null);
    const args = {
      namespaceId: namespace,
      ...(test.operation === "create"
        ? {}
        : { [test.kind === "layer" ? "layerId" : "partitionId"]: id }),
    };
    const input = {
      args,
      ...(test.operation === "delete" ? {} : { body: { name: test.name.trim() } }),
    };
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        body: {
          children: [
            {
              id: result.group.executions[1].id,
              path: [test.operation],
              kind: `${test.kind === "layer" ? "layers" : "partitions"}.${test.operation === "delete" ? "remove" : test.operation}`,
              input,
            },
          ],
        },
      },
    });
    const expected = stored.map((row) =>
      test.operation !== "delete" || (row[0] !== cards[0] && row[0] !== cards[1])
        ? row
        : test.kind === "layer"
          ? [row[0], row[1], baseLayer, row[0] === cards[0] ? 9 : 8, ...row.slice(4)]
          : [row[0], basePartition, ...row.slice(2)],
    );
    expect(await f.stored()).toEqual(expected);
    expect((await f.state()).local).toEqual(before.local);
    expect(await f.db.values(sql`SELECT card_id FROM glue_rel ORDER BY card_id`)).toHaveLength(2);
    const rows = await f.db.values(
      sql`SELECT name FROM ${sql.identifier(test.kind)} WHERE id=${id}`,
    );
    expect(rows.map((row) => row[0])).toEqual(
      test.operation === "delete" ? [] : [test.name.trim()],
    );
    const generated = Object.values(result.group.generated),
      child = { type: "child-id", value: result.group.executions[1].id };
    expect(generated).toHaveLength(test.operation === "create" ? 2 : 1);
    if (test.operation === "create")
      expect(generated).toEqual(expect.arrayContaining([child, { type: "entity-id", value: id }]));
    else expect(generated).toEqual([child]);
    expect((await readActionHistoryRoot(f.db, result.group.invocation.id))!.root.input).toEqual(
      result.group.invocation.input,
    );
    await f.history!.verify();
  });
  it(`refuses missing namespaces before allocating ${test.label}`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(test, { namespace: "missing" })).rejects.toThrow("Namespace not found");
    expect(await f.state()).toEqual(before);
  });
  it(`requires a host for ${test.label} before reference reads or writes`, async () => {
    const f = await fixture(false),
      before = await f.state();
    await expect(f.run(test)).rejects.toThrow("Managed CLI writes require an enrolled action host");
    expect(await f.state()).toEqual(before);
  });
  it(`captures ordinary ${test.label} with UUIDv7 identities`, async () => {
    const f = await fixture(),
      { group } = await f.run(test);
    expect(group.executions).toHaveLength(2);
    const ids = [
      group.invocation.id,
      ...Object.values(group.generated).map((binding) => binding.value),
    ];
    expect(new Set(ids).size).toBe(test.operation === "create" ? 3 : 2);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  });
  it(`ignores the removed recording option for ${test.label}`, async () => {
    const f = await fixture(),
      getter = vi.fn(() => {
        throw Error("Removed recording option was read");
      }),
      options = { db: f.db, context: value, ...test };
    Object.defineProperty(options, "recording", { get: getter });
    await changeStructureWithActions(options);
    expect(getter).not.toHaveBeenCalled();
    await f.history!.verify();
  });
  it.each(["enter", "leave", "complete"] as const)(
    `preserves SQL-shaped %s capture errors for ${test.label}`,
    async (hook) => {
      const f = await fixture(),
        before = await f.state(),
        failure = Object.assign(Error("Capture unique refusal"), {
          code: "SQLITE_CONSTRAINT_UNIQUE",
        });
      if (hook === "enter")
        f.history!.after.enter = async (_tx, entry) => {
          if (entry.parentId !== null) throw failure;
        };
      else if (hook === "leave")
        f.history!.after.leave = async (_tx, _id, parent) => {
          if (parent !== null) throw failure;
        };
      else
        f.history!.after.complete = async () => {
          throw failure;
        };
      await expect(f.run(test)).rejects.toBe(failure);
      expect(await f.state()).toEqual(before);
    },
  );
}

it.each(
  [cases[0], cases[1], cases[3]].flatMap((test) =>
    (["enter", "leave", "complete"] as const).map((phase) => ({ ...test, phase })),
  ),
)("preserves capture $phase conflicts for $label", async (test) => {
  const f = await fixture(),
    before = await f.state(),
    refused = new ConflictError("Capture conflict");
  if (test.phase === "enter")
    f.history!.after.enter = async (_tx, entry) => {
      if (entry.parentId !== null) throw refused;
    };
  else if (test.phase === "leave")
    f.history!.after.leave = async (_tx, _id, parent) => {
      if (parent !== null) throw refused;
    };
  else
    f.history!.after.complete = async () => {
      throw refused;
    };
  await expect(f.run(test)).rejects.toBe(refused);
  expect(await f.state()).toEqual(before);
});

it.each(["draft", "eeeeeee", layer.toUpperCase()])(
  "preserves layer target resolution for %s",
  async (target) => {
    const f = await fixture();
    expect((await f.run(cases[1], { target })).targetId).toBe(layer);
    await f.history!.verify();
  },
);
it("retains exact layer name priority and refuses ambiguous names and partition IDs", async () => {
  const f = await fixture(true, true),
    before = await f.state();
  await expect(f.run(cases[1], { target: "draft" })).rejects.toThrow("Ambiguous layer name");
  await expect(f.run(cases[4])).rejects.toThrow("Ambiguous partition ID");
  expect(await f.state()).toEqual(before);
  expect((await f.run(cases[1], { target: "Draft" })).targetId).toBe(layer);
  await f.history!.verify();
});
for (const test of [cases[1], cases[2], cases[4]]) {
  it(`refuses foreign and unknown ${test.label} targets before allocation`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(test, { target: foreign })).rejects.toThrow("not found");
    await expect(f.run(test, { target: "missing" })).rejects.toThrow("not found");
    expect(await f.state()).toEqual(before);
  });
}
it.each([cases[2], cases[4]])("preserves default deletion safeguards for $label", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    f.run(test, { target: test.kind === "layer" ? baseLayer : basePartition }),
  ).rejects.toBeInstanceOf(test.kind === "layer" ? DefaultLayerError : DefaultPartitionError);
  expect(await f.state()).toEqual(before);
});
it.each([cases[0], cases[1], cases[3]])(
  "preserves name validation and conflicts for $label",
  async (test) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(test, { name: "  " })).rejects.toThrow("name cannot be empty.");
    await expect(f.run(test, { name: "x".repeat(NAME_MAX + 1) })).rejects.toThrow("name must");
    await expect(f.run(test, { name: test.kind === "layer" ? "Base" : "Inbox" })).rejects.toThrow(
      new ConflictError(
        `A ${test.kind} named "${test.kind === "layer" ? "Base" : "Inbox"}" already exists`,
      ),
    );
    expect(await f.state()).toEqual(before);
  },
);
it("captures no-op rename without changing rows or timestamps", async () => {
  const f = await fixture(),
    before = await f.state(),
    { group } = await f.run(cases[1], { name: " Draft " });
  expect(group.executions).toHaveLength(2);
  expect((await f.state()).rows).toEqual(before.rows);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});

for (const test of cases) {
  it(`replays ${test.label} using recorded IDs after namespace and reference changes`, async () => {
    const f = await fixture(),
      original = await f.run(test),
      destination = await fixture(),
      registry = destination.registry();
    const invoke = async (
      runId: string,
      invocation: Parameters<typeof runActionGroup>[0]["invocation"],
      allocated = "unexpected",
    ) =>
      runActionGroup({
        db: destination.db,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => allocated,
          now: () => {
            throw Error("Unexpected clock");
          },
        }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...destination.persistence(runId),
      });
    await invoke("default", {
      id: "default-root",
      kind: "namespaces.setDefault",
      contractVersion: 3,
      input: { args: { namespaceId: other } },
    });
    if (test.operation !== "create") {
      const collision =
        test.kind === "layer"
          ? "eeeeeeee-0000-4000-8000-eeeeeeefffff"
          : "bbbbbbbb-0000-4000-8000-bbbbbbbfffff";
      if (test.kind === "layer")
        await invoke("rename", {
          id: "rename-root",
          kind: "layers.rename",
          contractVersion: 3,
          input: { args: { namespaceId: namespace, layerId: layer }, body: { name: "Changed" } },
        });
      await invoke(
        "collision",
        {
          id: "collision-root",
          kind: test.kind === "layer" ? "layers.create" : "partitions.create",
          contractVersion: 3,
          input: {
            args: { namespaceId: namespace },
            body: { name: test.kind === "layer" ? "Draft" : "Collision" },
          },
        },
        collision,
      );
      const before = await destination.state();
      await expect(
        destination.run(test, { namespace, target: test.kind === "layer" ? "eeeeeee" : "bbbbbbb" }),
      ).rejects.toThrow("Ambiguous");
      expect(await destination.state()).toEqual(before);
    }
    await withActionReplayTransaction(destination.db, async (session) => {
      await session.replay({
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: original.group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...destination.persistence("replay"),
      });
    });
    const rows = await destination.db.values(
      sql`SELECT namespace_id,name FROM ${sql.identifier(test.kind)} WHERE id=${original.targetId}`,
    );
    expect(rows.map((row) => [row[0], row[1]])).toEqual(
      test.operation === "delete" ? [] : [[namespace, test.name.trim()]],
    );
    await destination.history!.verify();
  });

  it(`rolls back ${test.label} on SQL, publication and commit failure with fresh retries`, async () => {
    const f = await fixture(),
      event =
        test.operation === "create" ? "INSERT" : test.operation === "rename" ? "UPDATE" : "DELETE";
    for (const failure of ["SQL", "capture", "commit"] as const) {
      let connection: DB = f.db;
      if (failure === "SQL")
        f.history!.after.enter = async (tx, entry) => {
          if (entry.parentId !== null)
            await tx.run(
              sql.raw(
                `CREATE TRIGGER fail_structure AFTER ${event} ON ${test.kind} BEGIN SELECT RAISE(ABORT,'Refused structure'); END`,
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
        attempt = f.run(test, { db: connection });
      if (failure === "SQL") await expectSqlRefusal(attempt, "Refused structure");
      else
        await expect(attempt).rejects.toThrow(
          failure === "capture" ? "Capture refused" : "Commit refused",
        );
      expect(await f.state()).toEqual(before);
      f.history!.after.enter = undefined;
      f.history!.publication.run = undefined;
    }
    await f.run(test);
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  });

  it(`owns ${test.label} inputs before boundary entry`, async () => {
    const f = await fixture(),
      request = { db: f.db, context: value, ...test, namespace: undefined as string | undefined };
    f.history!.after.enter = async (_tx, entry) => {
      if (entry.parentId === null)
        Object.assign(request, {
          kind: "partition",
          operation: "delete",
          namespace: other,
          name: "Changed",
          target: foreign,
        });
    };
    const result = await changeStructureWithActions(request);
    expect(result.namespaceId).toBe(namespace);
    if (test.operation !== "create")
      expect(result.targetId).toBe(test.kind === "layer" ? layer : partition);
    else {
      const rows = await f.db.values(
        sql`SELECT name FROM ${sql.identifier(test.kind)} WHERE id=${result.targetId}`,
      );
      expect(rows[0][0]).toBe(test.name.trim());
    }
    await f.history!.verify();
  });
}
