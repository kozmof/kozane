import { migrations } from "../../../../core/src/generated/migrations.js";
import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError, INVENTORY_SLOT_MAX } from "@kozane/core";
import {
  actionContractsV3,
  actionContractsV4,
  ACTION_CONTRACT_VERSION_V4,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createActionBindings,
  composeActionsV4,
  runActionGroup,
  withActionReplayTransaction,
  ActionScopeRequiredError,
  readActionHistoryRoot,
  type ActionInputsV4,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
  type DB,
} from "@kozane/core/database";
import { createActionRegistryCatalog } from "../../../../core/src/actions/registry.js";
import {
  createServiceActionRegistryV1,
  createServiceActionRegistryV2,
} from "../../../../core/src/actions/service-registry.js";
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
import { createCardBatchWithActions } from "./card-batch-action.js";
import { prepareCliReferenceActionV4 } from "./reference-action.js";
import { cardCreationReaders } from "./card-create-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const basePartition = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  partition = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const baseLayer = "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  layer = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const scope = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  inventory = "01900000-0000-7000-8000-000000000010";
const idFor = (index: number) => `01900000-0000-7000-8000-${String(100 + index).padStart(12, "0")}`;
const stamp = 1700000000;
const value = createServiceContext({ contentMax: 1000, canvasWidth: 800, canvasHeight: 600 });
const refs = { namespace: "1111111", partition: "bbbbbbb", layer: "Review", scope: "ccccccc" };
const latestSchema = migrations.at(-1)!.idx;
const imageName = "01900000-0000-7000-8000-000000000001.svg";
const imageContent = `kozane-image:/api/images/${imageName}`;
const clockOf = (group: Awaited<ReturnType<typeof createCardBatchWithActions>>["group"]) =>
  Object.values(group.generated).find((binding) => binding.type === "clock")!.value;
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
const recovery = () => {
  const recover = async () => {
    throw Error("Unexpected local recovery");
  };
  return {
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  };
};
async function fixture(captured = true, empty = false, uploads = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  if (!empty) {
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespace},'Main',1),(${other},'Other',0)`,
    );
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES(${basePartition},${namespace},'General',1),(${partition},${namespace},'Archive',0),('other-p',${other},'General',1)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES(${baseLayer},${namespace},'Base',0,1),(${layer},${namespace},'Review',2,0),('other-l',${other},'Base',0,1)`,
    );
    await db.run(sql`INSERT INTO scope(id,name) VALUES(${scope},'Alpha')`);
    await db.run(
      sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame',${scope},${namespace},0,0,100,100)`,
    );
    await db.run(
      sql`INSERT INTO taskspace(id,namespace_id,name,scope_id,created_at,updated_at) VALUES('attached',${namespace},'Attached',${scope},1600000000,1600000001)`,
    );
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name,pos_x,pos_y) VALUES('squash-two',${namespace},'Squash 2',10,20),('squash-seven',${namespace},'Squash 7',30,40),('foreign',${other},'Squash 99',10,20)`,
    );
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,z_index,taskspace_id,created_at,updated_at) VALUES('first',${basePartition},${baseLayer},'Retained',0,0,9,'attached',9007199254740993,9223372036854775807),('second',${partition},${layer},'Other layer',280,0,7,NULL,9007199254740993,9223372036854775807)`,
    );
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,z_index,inventory_id,inventory_slot,created_at,updated_at) VALUES('stored',${partition},${layer},'Stored',0,160,20,'squash-seven',0,9007199254740993,9223372036854775807)`,
    );
    await db.run(sql`INSERT INTO scope_rel VALUES(${scope},'first')`);
    await db.run(sql`INSERT INTO glue VALUES('pair')`);
    await db.run(sql`INSERT INTO glue_rel VALUES('pair','first'),('pair','stored')`);
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  if (uploads)
    await db.run(sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at,installed_at)
    VALUES(${imageName},3,${"a".repeat(64)},'installed',9007199254740993,9223372036854775807),
    ('00000000-0000-4000-8000-000000000002.svg',3,${"b".repeat(64)},'pending',9223372036854775807,NULL)`);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const allocate = vi.fn((index: number) =>
      index === 1 ? "batch-child" : index === 2 ? inventory : idFor(index - 3),
    ),
    now = vi.fn(() => stamp);
  const persistence = (id: string) => history!.persistence(id);
  const portableBindings = () => {
    let next = 0;
    return createActionBindings({ mode: "record", allocateId: () => allocate(++next), now });
  };
  let lastInventory = inventory;
  const run = async (options: Partial<Parameters<typeof createCardBatchWithActions>[0]> = {}) => {
    const result = await createCardBatchWithActions({
      db,
      context: value,
      contents: [" one ", "two", "三"],
      ...options,
    });
    lastInventory = result.inventory.id;
    return result;
  };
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
  const stored = async (selected = lastInventory) =>
    (
      await db.values(
        sql`SELECT id,partition_id,layer_id,content,pos_x,pos_y,z_index,inventory_slot,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE inventory_id=${selected} ORDER BY inventory_slot`,
      )
    ).map((row) => Array.from({ length: 10 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceActionV4(value).registry;
  const input: ActionInputsV4["cards.createBatch"] = {
    args: { namespaceId: namespace },
    body: {
      partitionId: partition,
      layerId: layer,
      scopeId: scope,
      contents: [" one ", "two", "三"],
      posX: 0,
      posY: 0,
    },
  };
  const portableBatch = (bindings = portableBindings()) =>
    composeActionsV4({
      db,
      ...prepareCliReferenceActionV4(value),
      bindings,
      ...persistence("portable"),
      readers: cardCreationReaders,
      operation: async (actions) => {
        const targets = await actions.read("creationTargets", refs);
        await actions.dispatch(["create"], "cards.createBatch", {
          ...input,
          args: { namespaceId: targets.namespaceId },
          body: {
            ...input.body,
            partitionId: targets.partitionId,
            layerId: targets.layerId,
            scopeId: targets.scopeId,
          },
        });
      },
    });
  const root = (body: unknown, version = 4, schemaVersion = latestSchema) =>
    runActionGroup({
      db,
      registry: registry(),
      schemaVersion,
      invocation: {
        id: "direct-root",
        kind: "cards.createBatch",
        contractVersion: version,
        input: { args: { namespaceId: namespace }, body },
      },
      bindings: portableBindings(),
      createContext: (actions, db) => ({ actions, db, value }),
      ...(captured ? persistence("direct-root") : {}),
    });
  return {
    db,
    source,
    history,
    allocate,
    now,
    portableBindings,
    portableBatch,
    persistence,
    run,
    state,
    stored,
    registry,
    input,
    root,
  };
}

it.each([false, true])(
  "records one batch child with resolved targets and scope=%s",
  async (scoped) => {
    const f = await fixture(),
      before = await f.state(),
      result = await f.run(scoped ? refs : {}),
      inventory = result.inventory.id,
      stamp = clockOf(result.group);
    expect(result.inventory).toMatchObject({
      id: inventory,
      namespaceId: namespace,
      name: "Squash 8",
      posX: 0,
      posY: 0,
    });
    expect(result.ids).toHaveLength(3);
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 4,
      input: {
        body: {
          children: [
            {
              id: result.group.executions[1].id,
              path: ["create"],
              kind: "cards.createBatch",
              input: {
                args: { namespaceId: namespace },
                body: {
                  partitionId: scoped ? partition : basePartition,
                  layerId: scoped ? layer : baseLayer,
                  ...(scoped ? { scopeId: scope } : {}),
                  contents: [" one ", "two", "三"],
                  posX: 0,
                  posY: 0,
                },
              },
            },
          ],
        },
      },
    });
    const rows = await f.stored();
    expect(rows.map((row) => row.slice(0, 4))).toEqual(
      result.ids.map((id, index) => [
        id,
        scoped ? partition : basePartition,
        scoped ? layer : baseLayer,
        ["one", "two", "三"][index],
      ]),
    );
    expect(rows.map((row) => row.slice(4, 8))).toEqual([
      [0, 160, scoped ? 21 : 10, 0],
      [280, 160, scoped ? 22 : 11, 1],
      [0, 320, scoped ? 23 : 12, 2],
    ]);
    expect(rows.map((row) => row.slice(8))).toEqual(
      Array.from({ length: 3 }, () => [String(stamp), String(stamp)]),
    );
    expect(
      Object.values(result.group.generated)
        .filter((binding) => binding.type === "entity-id")
        .map((binding) => binding.value),
    ).toEqual(expect.arrayContaining([inventory, ...result.ids]));
    expect(
      Object.values(result.group.generated).filter((binding) => binding.type === "clock"),
    ).toEqual([{ type: "clock", value: stamp }]);
    expect(Object.values(result.group.generated)).toHaveLength(6);
    const after = await f.state(),
      newIds = new Set([inventory, ...result.ids]);
    expect(
      after.rows.filter(
        (row) =>
          !(row.table === "inventory" && newIds.has(String(row.row.id[1]))) &&
          !(row.table === "card" && newIds.has(String(row.row.id[1]))) &&
          !(row.table === "scope_rel" && newIds.has(String(row.row.card_id[1]))),
      ),
    ).toEqual(before.rows);
    expect(after.local).toEqual(before.local);
    expect(
      await f.db.values(
        sql`SELECT scope_id FROM scope_rel WHERE card_id IN (${result.ids[0]},${result.ids[1]},${result.ids[2]})`,
      ),
    ).toHaveLength(scoped ? 3 : 0);
    await f.history!.verify();
  },
);
it("clamps the origin and each card while retaining row spacing", async () => {
  const f = await fixture();
  await f.run({ x: 999, y: -5, contents: ["one", "two", "three", "four", "five"] });
  expect((await f.stored()).map((row) => row.slice(4, 6))).toEqual([
    [800, 0],
    [800, 160],
    [800, 320],
    [800, 480],
    [800, 600],
  ]);
  await f.history!.verify();
});
it("keeps one timestamp, input order and stable IDs across insert chunks", async () => {
  const f = await fixture(),
    contents = Array.from({ length: 300 }, (_, index) => `Card ${index}`);
  const result = await f.run({ contents, ...refs });
  expect(result.ids).toHaveLength(300);
  expect(new Set(result.ids).size).toBe(300);
  const rows = await f.stored();
  expect(rows.map((row) => row[0])).toEqual(result.ids);
  expect(rows.map((row) => row[3])).toEqual(contents);
  const stamp = clockOf(result.group);
  expect(rows.every((row) => row[8] === String(stamp) && row[9] === String(stamp))).toBe(true);
  expect(
    Object.values(result.group.generated).filter((binding) => binding.type === "clock"),
  ).toEqual([{ type: "clock", value: stamp }]);
  expect(Object.values(result.group.generated)).toHaveLength(303);
  await f.history!.verify();
});
it("replays the entire batch and layout deterministically after reversed database reads", async () => {
  const origin = await fixture(),
    original = await origin.run(refs),
    destination = await fixture();
  const before = await destination.state();
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await withActionReplayTransaction(destination.db, async (session) => {
    await session.replay({
      registry: destination.registry(),
      schemaVersion: latestSchema,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    });
  });
  expect((await destination.state()).rows).toEqual((await origin.state()).rows);
  expect((await destination.state()).local).toEqual(before.local);
  await destination.history!.verify();
});
it("replays full batch targets after defaults and layer names change", async () => {
  const origin = await fixture(),
    original = await origin.run(refs),
    stored = await origin.stored(),
    f = await fixture();
  const invoke = async (id: string, kind: string, input: unknown) =>
    runActionGroup({
      db: f.db,
      registry: f.registry(),
      schemaVersion: latestSchema,
      invocation: { id, kind, contractVersion: 4, input },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => "collision",
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence(id),
    });
  await invoke("default-root", "namespaces.setDefault", { args: { namespaceId: other } });
  await invoke("rename-root", "layers.rename", {
    args: { namespaceId: namespace, layerId: layer },
    body: { name: "Changed" },
  });
  await withActionReplayTransaction(f.db, async (session) => {
    await session.replay({
      registry: f.registry(),
      schemaVersion: latestSchema,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence("replay"),
    });
  });
  expect(await f.stored(original.inventory.id)).toEqual(stored);
  expect(f.history!.groups).toEqual([]);
  await f.history!.verify();
});
it("owns contents, references, position and context before root entry", async () => {
  const f = await fixture(),
    contents = [" one ", "two", "三"],
    context = { ...value };
  const request = { db: f.db, context, contents, ...refs, x: 0, y: 0 };
  f.history!.after.enter = async (_tx, entry) => {
    if (entry.parentId !== null) return;
    contents.splice(0, contents.length, "Changed");
    Object.assign(request, {
      namespace: other,
      partition: "other-p",
      layer: "other-l",
      scope: "missing",
      x: 800,
      y: 600,
    });
    Object.assign(context, { contentMax: 1, canvasWidth: 1, canvasHeight: 1 });
  };
  const result = await createCardBatchWithActions(request);
  expect(result.namespaceId).toBe(namespace);
  expect((await f.stored(result.inventory.id)).map((row) => row[3])).toEqual(["one", "two", "三"]);
  await f.history!.verify();
});
it.each(["namespace", "partition", "layer", "scope"] as const)(
  "refuses missing %s before allocating batch identities",
  async (target) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run({ ...refs, [target]: "missing", contents: [] })).rejects.toThrow(
      "not found",
    );
    expect(f.history!.groups).toEqual([]);
    expect(await f.state()).toEqual(before);
  },
);
it("requires a namespace before batch content validation", async () => {
  const f = await fixture(true, true),
    before = await f.state();
  await expect(f.run({ contents: [] })).rejects.toThrow("No namespaces found");
  expect(await f.state()).toEqual(before);
});
it.each([{ contents: [] }, { contents: ["one", "  "] }, { contents: ["one", "x".repeat(1001)] }])(
  "preserves parsed content validation and rollback for $contents",
  async ({ contents }) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run({ contents })).rejects.toThrow(
      contents.length && contents[1]?.length > 1000
        ? "Card 2 of 2: content must be a string under 1000 characters"
        : "Content must contain at least one non-empty card.",
    );
    expect(await f.state()).toEqual(before);
    expect(f.history!.groups).toEqual([]);
  },
);
it("refuses segments that cannot fit in one inventory without creating an inventory", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    f.run({ contents: Array.from({ length: INVENTORY_SLOT_MAX + 2 }, () => "x") }),
  ).rejects.toThrow("do not fit in one inventory");
  expect(await f.state()).toEqual(before);
  expect(f.history!.groups).toEqual([]);
});
it.each(["accessor", "sparse", "extra"] as const)(
  "refuses %s contents without invoking accessors or allocating",
  async (mode) => {
    const f = await fixture(),
      before = await f.state(),
      getter = vi.fn(() => "bad");
    const contents = ["one"];
    if (mode === "accessor") Object.defineProperty(contents, "0", { get: getter });
    if (mode === "sparse") contents.length = 2;
    if (mode === "extra") Object.assign(contents, { extra: "bad" });
    await expect(f.run({ contents })).rejects.toThrow("Invalid batch card contents");
    expect(getter).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);
it("captures ordinary batch creation with UUIDv7 identities and one bound clock", async () => {
  const f = await fixture(),
    result = await f.run();
  for (const id of [
    result.inventory.id,
    ...result.ids,
    result.group.invocation.id,
    result.group.executions[1].id,
  ])
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(
    new Set([
      result.inventory.id,
      ...result.ids,
      result.group.invocation.id,
      result.group.executions[1].id,
    ]).size,
  ).toBe(6);
  const stamp = clockOf(result.group),
    rows = await f.stored();
  expect(rows.map((row) => row.slice(8))).toEqual(
    result.ids.map(() => [String(stamp), String(stamp)]),
  );
  expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it("requires a host before batch reference reads", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(f.run({ namespace: "missing" })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  expect(await f.state()).toEqual(before);
});
it("ignores the removed batch recording option", async () => {
  const f = await fixture(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  const options = { db: f.db, context: value, contents: ["one"] };
  Object.defineProperty(options, "recording", { get: getter });
  await createCardBatchWithActions(options);
  expect(getter).not.toHaveBeenCalled();
  await f.history!.verify();
});
it.each(["inventory", "card", "scope_rel", "capture", "commit"] as const)(
  "rolls back %s failure with a fresh batch retry",
  async (failure) => {
    const f = await fixture();
    let connection: DB = f.db;
    if (failure === "commit") {
      connection = commitRefusal(f.db);
      bindCapturedServiceFixture(connection);
    } else if (failure === "capture")
      f.history!.publication.run = async () => {
        throw Error("Capture refused");
      };
    else
      f.history!.after.enter = async (tx, entry) => {
        if (entry.parentId !== null)
          await tx.run(
            sql.raw(
              `CREATE TRIGGER fail_batch AFTER INSERT ON ${failure} BEGIN SELECT RAISE(ABORT,'Batch SQL refused'); END`,
            ),
          );
      };
    const before = await f.state(),
      attempt = f.run({ ...refs, db: connection });
    if (failure === "inventory" || failure === "card" || failure === "scope_rel")
      await expectSqlRefusal(attempt, "Batch SQL refused");
    else
      await expect(attempt).rejects.toThrow(
        failure === "capture" ? "Capture refused" : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.publication.run = undefined;
    await f.run(refs);
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
it.each(["inventory", "clock", "card", "zero"] as const)(
  "rolls back refused %s bindings at the explicit portable boundary",
  async (failure) => {
    const f = await fixture(),
      before = await f.state();
    let next = 0;
    const bindings = createActionBindings({
      mode: "record",
      allocateId: () => {
        if (++next === (failure === "inventory" ? 2 : failure === "card" ? 4 : -1))
          throw Error("Allocation refused");
        return `refused-${next}`;
      },
      now: () => {
        if (failure === "clock") throw Error("Clock refused");
        return failure === "zero" ? 0 : stamp;
      },
    });
    await expect(f.portableBatch(bindings)).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run(refs);
    await f.history!.verify();
  },
);
for (const shape of ["validation", "SQL-shaped"] as const) {
  it.each(["enter", "leave", "complete"] as const)(
    `retains ${shape} capture %s errors during batch creation`,
    async (phase) => {
      const f = await fixture(),
        before = await f.state(),
        failure =
          shape === "validation"
            ? new ValidationError("Capture refused")
            : Object.assign(Error("Capture unique refusal"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
      if (phase === "enter")
        f.history!.after.enter = async (_tx, entry) => {
          if (entry.parentId !== null) throw failure;
        };
      else if (phase === "leave")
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
it("completes referenced batch image uploads before publication and retains unrelated local rows", async () => {
  const f = await fixture(true, false, true),
    before = await f.state();
  f.history!.publication.run = async (tx) => {
    expect(
      (
        await tx.values(sql`SELECT state FROM local_image_upload WHERE filename=${imageName}`)
      )[0][0],
    ).toBe("completed");
  };
  await f.run({ contents: [imageContent, "Text"] });
  const pin = (
    await f.db.values(
      sql`SELECT state,CAST(created_at AS TEXT),CAST(installed_at AS TEXT),typeof(completed_at) FROM local_image_upload WHERE filename=${imageName}`,
    )
  )[0];
  expect([pin[0], pin[1], pin[2], pin[3]]).toEqual([
    "completed",
    "9007199254740993",
    "9223372036854775807",
    "integer",
  ]);
  expect(
    (
      await f.db.values(
        sql`SELECT state,CAST(created_at AS TEXT) FROM local_image_upload WHERE filename<>${imageName}`,
      )
    ).map((row) => [row[0], row[1]]),
  ).toEqual([["pending", "9223372036854775807"]]);
  const after = await f.state();
  for (const table of Object.keys(before.local))
    if (table !== "local_image_upload") expect(after.local[table]).toEqual(before.local[table]);
  await f.history!.verify();
});
it("replays batch image cards without repeating local upload completion", async () => {
  const origin = await fixture(true, false, true),
    result = await origin.run({ contents: [imageContent, "Text"] });
  const destination = await fixture(true, false, true),
    before = await destination.state();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      registry: destination.registry(),
      schemaVersion: latestSchema,
      invocation: result.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: result.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("image-replay"),
    }),
  );
  expect((await destination.state()).rows).toEqual((await origin.state()).rows);
  expect((await destination.state()).local).toEqual(before.local);
  await destination.history!.verify();
});
it.each(["publication", "commit"] as const)(
  "rolls back batch image upload completion after %s refusal",
  async (failure) => {
    const f = await fixture(true, false, true);
    let connection: DB = f.db;
    if (failure === "commit") {
      connection = commitRefusal(f.db);
      bindCapturedServiceFixture(connection);
    } else
      f.history!.publication.run = async () => {
        throw Error("Publication refused");
      };
    const before = await f.state();
    await expect(f.run({ db: connection, contents: [imageContent, "Text"] })).rejects.toThrow(
      failure === "commit" ? "Commit refused" : "Publication refused",
    );
    expect(await f.state()).toEqual(before);
    f.history!.publication.run = undefined;
    await f.run({ contents: [imageContent, "Text"] });
    expect(
      (
        await f.db.values(sql`SELECT state FROM local_image_upload WHERE filename=${imageName}`)
      )[0][0],
    ).toBe("completed");
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);

it("keeps contracts 1–3 pinned and selects version 4 explicitly on schema 39", () => {
  const handlers = recovery();
  const older = [
    createServiceActionRegistryV1(handlers),
    createServiceActionRegistryV2(handlers),
    createServiceActionRegistryV3(handlers),
  ];
  expect(ACTION_CONTRACT_VERSION_V4).toBe(4);
  expect(Object.isFrozen(actionContractsV4)).toBe(true);
  expect(actionContractsV4["cards.createBatch"]).toBe("syncable");
  expect("cards.createBatch" in actionContractsV3).toBe(false);
  for (const entry of older)
    expect(() => entry.assertSyncable("cards.createBatch")).toThrow("Unknown action kind");
  const current = createServiceActionRegistryV4(handlers),
    catalog = createActionRegistryCatalog([...older, current]);
  expect(catalog.select(3, 39)).toBe(older[2]);
  expect(catalog.select(4, 39)).toBe(current);
  expect(catalog.select(3, 20)).toBe(older[2]);
  expect(() => catalog.select(4, 38)).toThrow("not supported");
  for (const [kind, eligibility] of Object.entries(actionContractsV3))
    expect(actionContractsV4[kind as keyof typeof actionContractsV4]).toBe(eligibility);
});
it.each([20, 38, migrations.at(-1)!.idx + 1])(
  "rejects unsupported version 4 schema %s before allocation",
  async (schema) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.root(f.input.body, 4, schema)).rejects.toThrow("not supported");
    expect(f.allocate).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  null,
  [],
  {},
  { partitionId: partition, layerId: layer, contents: "one" },
  { partitionId: partition, layerId: layer, contents: [1] },
  { partitionId: partition, layerId: layer, contents: ["one"], posX: "0" },
  { partitionId: partition, layerId: layer, contents: ["one"], extra: true },
])("refuses malformed batch envelopes without entity or clock allocation: %j", async (body) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.root(body)).rejects.toThrow("Batch creation requires");
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("refuses unscoped direct batch registry execution", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    withTx(f.db, (tx) =>
      f.registry().execute("cards.createBatch", f.input, {
        bindings: f.portableBindings(),
        context: { db: tx, value, actions: undefined as never },
      }),
    ),
  ).rejects.toBeInstanceOf(ActionScopeRequiredError);
  expect(f.allocate).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("rejects version 4 roots and batch children when selected through version 3", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.root(f.input.body, 3)).rejects.toThrow("not supported");
  await expect(
    runActionGroup({
      db: f.db,
      registry: createServiceActionRegistryV3(recovery()),
      schemaVersion: latestSchema,
      invocation: {
        id: "old-compose",
        kind: "system.compose",
        contractVersion: 3,
        input: {
          args: {},
          body: {
            children: [
              { id: "batch-child", kind: "cards.createBatch", path: ["batch"], input: f.input },
            ],
          },
        },
      },
      bindings: f.portableBindings(),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence("old-compose"),
    }),
  ).rejects.toThrow("Invalid recorded composition child");
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("latches a caught later child failure and rolls back an earlier batch", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    composeActionsV4({
      db: f.db,
      ...prepareCliReferenceActionV4(value),
      bindings: f.portableBindings(),
      ...f.persistence("caught-failure"),
      readers: {},
      operation: async (actions) => {
        await actions.dispatch(["first"], "cards.createBatch", f.input);
        try {
          await actions.dispatch(["bad"], "cards.createBatch", {
            ...f.input,
            body: { ...f.input.body, contents: [] },
          });
        } catch {}
      },
    }),
  ).rejects.toThrow("Content must contain at least one non-empty card");
  expect(await f.state()).toEqual(before);
  await f.run(refs);
  await f.history!.verify();
});
it("records and replays nested version 4 batch compositions", async () => {
  const f = await fixture();
  let next = 0;
  const group = await composeActionsV4({
    db: f.db,
    ...prepareCliReferenceActionV4(value),
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => `nested-${++next}`,
      now: () => stamp,
    }),
    ...f.persistence("nested"),
    readers: {},
    operation: async (actions) => {
      await actions.dispatch(["nested"], "system.compose", {
        args: {},
        body: {
          children: [
            { id: "nested-2", path: ["batch"], kind: "cards.createBatch", input: f.input },
          ],
        },
      });
    },
  });
  expect(group.executions.map((entry) => entry.kind)).toEqual([
    "system.compose",
    "system.compose",
    "cards.createBatch",
  ]);
  const destination = await fixture(),
    before = await destination.state();
  await withActionReplayTransaction(destination.db, async (session) => {
    await session.replay({
      registry: destination.registry(),
      schemaVersion: latestSchema,
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("nested-replay"),
    });
  });
  expect((await destination.state()).rows).toEqual((await f.state()).rows);
  expect((await destination.state()).local).toEqual(before.local);
  expect(destination.allocate).not.toHaveBeenCalled();
  expect(destination.now).not.toHaveBeenCalled();
  await destination.history!.verify();
});
