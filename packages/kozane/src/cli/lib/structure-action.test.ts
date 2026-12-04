import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ConflictError, DefaultLayerError, DefaultPartitionError } from "@kozane/core";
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
import { NAME_MAX } from "../../lib/constants.js";
import { changeStructureWithActions } from "./structure-action.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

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
  layer = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  created = "01900000-0000-7000-8000-000000000001";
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
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn((index: number) => (index === 1 ? "structure-child" : created)),
    now = vi.fn(() => {
      throw Error("Structure changes must not allocate clocks");
    });
  const persistence = (runId = "structure"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => {
    let index = 0;
    return {
      id: "structure-root",
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(++index), now }),
      persistence: persistence(),
    };
  };
  const run = (
    test: Case,
    options: {
      namespace?: string;
      target?: string;
      name?: string;
      recording?: CliActionRecording;
    } = {},
  ) =>
    changeStructureWithActions({
      db,
      context: value,
      ...test,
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
  const stored = async () =>
    (
      await db.values(
        sql`SELECT id,partition_id,layer_id,z_index,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT),taskspace_id FROM card ORDER BY id`,
      )
    ).map((row) => Array.from({ length: 11 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceAction(value, recording()).registry;
  return { db, history, recording, persistence, registry, run, state, stored, allocate, now };
}

for (const test of cases) {
  it(`records ${test.label} with resolved IDs and preserves unrelated data`, async () => {
    const f = await fixture(),
      before = await f.state(),
      stored = await f.stored(),
      result = await f.run(test);
    const id = test.operation === "create" ? created : test.kind === "layer" ? layer : partition;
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
              id: "structure-child",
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
    expect(f.allocate).toHaveBeenCalledTimes(test.operation === "create" ? 2 : 1);
    expect(f.now).not.toHaveBeenCalled();
    expect(
      Object.values(result.group.generated).filter((binding) => binding.type === "entity-id"),
    ).toEqual(test.operation === "create" ? [{ type: "entity-id", value: created }] : []);
    await f.history!.verify();
  });
  it(`refuses missing namespaces before allocating ${test.label}`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(test, { namespace: "missing" })).rejects.toThrow("Namespace not found");
    expect(f.allocate).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  });
  it(`requires capture routing for guarded ${test.label}`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(test, { recording: undefined })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  });
  it(`uses an in-memory group for ordinary ${test.label}`, async () => {
    const f = await fixture(false),
      { group } = await f.run(test);
    expect(group.executions).toHaveLength(2);
    expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
      [],
    );
  });
}

it.each(
  [cases[0], cases[1], cases[3]].flatMap((test) =>
    (["enter", "leave", "complete"] as const).map((phase) => ({ ...test, phase })),
  ),
)("preserves capture $phase conflicts for $label", async (test) => {
  const f = await fixture(),
    before = await f.state(),
    recording = f.recording(),
    refused = new ConflictError("Capture conflict");
  if (test.phase === "enter") {
    const enter = recording.persistence.enter;
    Object.assign(recording.persistence, {
      enter: async (...args: Parameters<typeof enter>) => {
        await enter(...args);
        if (args[1].id === "structure-child") throw refused;
      },
    });
  } else if (test.phase === "leave") {
    const leave = recording.persistence.leave;
    Object.assign(recording.persistence, {
      leave: async (...args: Parameters<typeof leave>) => {
        await leave(...args);
        if (args[1] === "structure-child") throw refused;
      },
    });
  } else
    Object.assign(recording.persistence, {
      complete: async () => {
        throw refused;
      },
    });
  await expect(f.run(test, { recording })).rejects.toBe(refused);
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
  expect(f.allocate).not.toHaveBeenCalled();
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
    expect(f.allocate).not.toHaveBeenCalled();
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
    expect(f.allocate).not.toHaveBeenCalled();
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
      registry = f.registry();
    await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
    const invoke = async (
      runId: string,
      invocation: Parameters<typeof runActionGroup>[0]["invocation"],
      allocated = "unexpected",
    ) =>
      runActionGroup({
        db: f.db,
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
        ...f.persistence(runId),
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
      await expect(
        f.run(test, {
          namespace,
          target: test.kind === "layer" ? "eeeeeee" : "bbbbbbb",
          recording: { ...f.recording(), id: "probe-root", persistence: f.persistence("probe") },
        }),
      ).rejects.toThrow("Ambiguous");
    }
    await withActionReplayTransaction(f.db, async (session) => {
      await session.replay({
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: original.group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence("replay"),
      });
    });
    const rows = await f.db.values(
      sql`SELECT namespace_id,name FROM ${sql.identifier(test.kind)} WHERE id=${original.targetId}`,
    );
    expect(rows.map((row) => [row[0], row[1]])).toEqual(
      test.operation === "delete" ? [] : [[namespace, test.name.trim()]],
    );
    expect(f.allocate).toHaveBeenCalledTimes(test.operation === "create" ? 2 : 1);
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  });

  it(`rolls back ${test.label} on SQL, capture and deferred commit failure with fresh retries`, async () => {
    const f = await fixture(),
      event =
        test.operation === "create" ? "INSERT" : test.operation === "rename" ? "UPDATE" : "DELETE";
    for (const failure of ["SQL", "capture", "commit"] as const) {
      if (failure === "SQL")
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_structure AFTER ${event} ON ${test.kind} BEGIN SELECT RAISE(ABORT,'Refused'); END`,
          ),
        );
      if (failure === "commit") {
        await f.db.run(sql`CREATE TABLE structure_parent(id TEXT PRIMARY KEY)`);
        await f.db.run(
          sql`CREATE TABLE structure_child(id TEXT REFERENCES structure_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_structure AFTER ${event} ON ${test.kind} BEGIN INSERT INTO structure_child VALUES('missing'); END`,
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
      await expect(f.run(test, { recording })).rejects.toThrow();
      expect(await f.state()).toEqual(before);
      if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_structure`);
    }
    await f.run(test);
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  });

  it(`owns ${test.label} inputs and hooks before boundary entry`, async () => {
    const f = await fixture(),
      recording = f.recording();
    const request = {
      db: f.db,
      context: value,
      ...test,
      namespace: undefined as string | undefined,
      recording,
    };
    const enter = recording.persistence.enter;
    Object.assign(recording.persistence, {
      enter: async (...args: Parameters<typeof enter>) => {
        await enter(...args);
        Object.assign(request, {
          kind: "partition",
          operation: "delete",
          namespace: other,
          name: "Changed",
          target: foreign,
        });
        Object.assign(recording.persistence, {
          complete: async () => {
            throw Error("Changed hooks");
          },
        });
      },
    });
    const result = await changeStructureWithActions(request);
    expect(result.namespaceId).toBe(namespace);
    expect(result.targetId).toBe(
      test.operation === "create" ? created : test.kind === "layer" ? layer : partition,
    );
    await f.history!.verify();
  });
}
