import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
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
import { captureRowSql, decodeCapturedRow } from "../../../../core/src/actions/sql-codec.js";
import { createCardWithActions, cardCreationReaders } from "./card-create-action.js";
import { prepareCliReferenceAction } from "./reference-action.js";
import { completeImageUploadsInTx } from "../../db/api/image-upload.js";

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
  otherScope = "99999999-9999-4999-8999-999999999999";
const created = "01900000-0000-7000-8000-000000000001",
  stamp = 1700000000;
const value = createServiceContext({ contentMax: 100, canvasWidth: 800, canvasHeight: 600 });
const explicit = { namespace: "1111111", partition: "bbbbbbb", layer: "Review", scope: "ccccccc" };
const clockOf = (group: Awaited<ReturnType<typeof createCardWithActions>>["group"]) =>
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
type Mode = "normal" | "none" | "single" | "no-default" | "collisions";
async function fixture(
  captured = true,
  mode: Mode = "normal",
  missing?: "partition" | "layer",
  uploads = false,
) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  if (mode !== "none") {
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespace},'Main',${mode === "single" || mode === "no-default" ? 0 : 1})`,
    );
    if (mode !== "single")
      await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES(${other},'Other',0)`);
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES(${basePartition},${namespace},'General',${missing === "partition" ? 0 : 1}),(${partition},${namespace},'Archive',0)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES(${baseLayer},${namespace},'Base',0,${missing === "layer" ? 0 : 1}),(${layer},${namespace},'Review',2,0)`,
    );
    if (mode !== "single") {
      await db.run(
        sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('other-p',${other},'General',1)`,
      );
      await db.run(
        sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('other-l',${other},'Base',0,1)`,
      );
    }
    await db.run(sql`INSERT INTO scope(id,name) VALUES(${scope},'Alpha'),(${otherScope},'Beta')`);
    await db.run(
      sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame',${scope},${namespace},0,0,100,100)`,
    );
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray',${namespace},'Tray')`,
    );
    await db.run(
      sql`INSERT INTO taskspace(id,namespace_id,name,scope_id,created_at,updated_at) VALUES('attached',${namespace},'Attached',${scope},1600000000,1600000001)`,
    );
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,taskspace_id,created_at,updated_at) VALUES('retained',${basePartition},${baseLayer},'Retained',9,'attached',9007199254740993,9223372036854775807)`,
    );
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,inventory_id,inventory_slot,created_at,updated_at) VALUES('stored',${partition},${layer},'Stored',7,'tray',0,9007199254740993,9223372036854775807)`,
    );
    await db.run(sql`INSERT INTO scope_rel VALUES(${scope},'retained')`);
    await db.run(sql`INSERT INTO glue VALUES('pair')`);
    await db.run(sql`INSERT INTO glue_rel VALUES('pair','retained'),('pair','stored')`);
    if (mode === "collisions") {
      await db.run(
        sql`INSERT INTO namespace(id,name) VALUES('11111111-0000-4000-8000-1111111fffff','Collision')`,
      );
      await db.run(
        sql`INSERT INTO partition(id,namespace_id,name) VALUES('bbbbbbbb-0000-4000-8000-bbbbbbbfffff',${namespace},'Collision')`,
      );
      await db.run(
        sql`INSERT INTO layer(id,namespace_id,name,position) VALUES('eeeeeeee-0000-4000-8000-eeeeeeefffff',${namespace},'REVIEW',3)`,
      );
      await db.run(
        sql`INSERT INTO scope(id,name) VALUES('cccccccc-0000-4000-8000-cccccccfffff','Collision')`,
      );
    }
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  if (uploads) {
    await db.run(sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at,installed_at)
      VALUES(${created + ".svg"},3,${"a".repeat(64)},'installed',9007199254740993,9223372036854775807),
      ('00000000-0000-4000-8000-000000000002.svg',3,${"b".repeat(64)},'pending',9223372036854775807,NULL)`);
  }
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id: string) => history!.persistence(id);
  let lastCreated = created;
  const run = async (options: Partial<Parameters<typeof createCardWithActions>[0]> = {}) => {
    const result = await createCardWithActions({
      db,
      context: value,
      content: "  New  ",
      x: 999.7,
      y: -5,
      ...options,
    });
    lastCreated = result.id;
    return result;
  };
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
  const stored = async (id = lastCreated) =>
    (
      await db.values(
        sql`SELECT id,partition_id,layer_id,content,pos_x,pos_y,z_index,CAST(created_at AS TEXT),CAST(updated_at AS TEXT),inventory_id,taskspace_id,width FROM card WHERE id=${id}`,
      )
    ).map((row) => Array.from({ length: 12 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceAction(value).registry;
  const portableCreate = (bindings: ReturnType<typeof createActionBindings>) =>
    composeActionsV3({
      db,
      ...prepareCliReferenceAction(value),
      bindings,
      ...persistence("portable"),
      readers: cardCreationReaders,
      operation: async (actions) => {
        const targets = await actions.read("creationTargets", explicit);
        await actions.dispatch(["create"], "cards.create", {
          args: { namespaceId: targets.namespaceId },
          body: {
            partitionId: targets.partitionId,
            layerId: targets.layerId,
            scopeId: targets.scopeId,
            content: "New",
          },
        });
      },
    });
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
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence(runId),
    });
  };
  return {
    db,
    history,
    persistence,
    portableCreate,
    run,
    state,
    stored,
    registry,
    invoke,
  };
}

it.each([false, true])(
  "records card creation with explicit references=%s and preserves unrelated data",
  async (selected) => {
    const f = await fixture(),
      before = await f.state(),
      result = await f.run(selected ? explicit : {}),
      created = result.id,
      stamp = clockOf(result.group);
    expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
    expect(result.namespaceId).toBe(namespace);
    expect(result.partitionId).toBe(selected ? partition : basePartition);
    expect(result.layerId).toBe(selected ? layer : baseLayer);
    expect(result.scopeId).toBe(selected ? scope : undefined);
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        body: {
          children: [
            {
              id: result.group.executions[1].id,
              path: ["create"],
              kind: "cards.create",
              input: {
                args: { namespaceId: namespace },
                body: {
                  partitionId: result.partitionId,
                  layerId: result.layerId,
                  ...(selected ? { scopeId: scope } : {}),
                  content: "  New  ",
                  posX: 999.7,
                  posY: -5,
                },
              },
            },
          ],
        },
      },
    });
    expect(await f.stored()).toEqual([
      [
        created,
        result.partitionId,
        result.layerId,
        "New",
        800,
        0,
        selected ? 8 : 10,
        String(stamp),
        String(stamp),
        null,
        null,
        null,
      ],
    ]);
    expect(
      Object.values(result.group.generated).filter((binding) => binding.type === "entity-id"),
    ).toEqual([{ type: "entity-id", value: created }]);
    expect(
      Object.values(result.group.generated).filter((binding) => binding.type === "clock"),
    ).toEqual([{ type: "clock", value: stamp }]);
    expect(Object.values(result.group.generated)).toHaveLength(3);
    const after = await f.state();
    expect(
      after.rows.filter(
        (row) =>
          !(row.table === "card" && row.row.id[1] === created) &&
          !(row.table === "scope_rel" && row.row.card_id[1] === created),
      ),
    ).toEqual(before.rows);
    expect(after.local).toEqual(before.local);
    expect(
      (await f.db.values(sql`SELECT scope_id FROM scope_rel WHERE card_id=${created}`)).map(
        (row) => row[0],
      ),
    ).toEqual(selected ? [scope] : []);
    await f.history!.verify();
  },
);
it.each(["Review", "review", "eeeeeee", layer.toUpperCase()])(
  "retains layer reference resolution for %s",
  async (selected) => {
    const f = await fixture();
    expect((await f.run({ layer: selected })).layerId).toBe(layer);
    await f.history!.verify();
  },
);
it.each([{}, { namespace: "", partition: "", layer: "", scope: "" }])(
  "retains default positions and empty optional references: %j",
  async (references) => {
    const f = await fixture();
    const result = await createCardWithActions({
      db: f.db,
      context: value,
      content: "New",
      ...references,
    });
    expect(result.partitionId).toBe(basePartition);
    expect(result.layerId).toBe(baseLayer);
    expect((await f.stored(result.id))[0].slice(4, 6)).toEqual([0, 0]);
    await f.history!.verify();
  },
);
it("allows a global scope regardless of the selected namespace", async () => {
  const f = await fixture();
  const { id: created } = await f.run({ namespace: other, scope });
  expect((await f.stored())[0].slice(1, 3)).toEqual(["other-p", "other-l"]);
  expect(
    (await f.db.values(sql`SELECT scope_id FROM scope_rel WHERE card_id=${created}`)).map(
      (row) => row[0],
    ),
  ).toEqual([scope]);
  await f.history!.verify();
});
it("uses the only namespace when it has no explicit default", async () => {
  const f = await fixture(true, "single");
  expect((await f.run()).namespaceId).toBe(namespace);
  await f.history!.verify();
});

it.each([
  { mode: "none", options: {}, message: "No namespaces found" },
  { mode: "no-default", options: {}, message: "Workspace has multiple namespaces but no default" },
  { mode: "normal", options: { namespace: "missing" }, message: "Namespace not found" },
  { mode: "normal", options: { partition: "missing" }, message: "Partition not found" },
  { mode: "normal", options: { layer: "missing" }, message: "Layer not found" },
  { mode: "normal", options: { scope: "missing" }, message: "Scope not found" },
  { mode: "normal", options: { partition: "other-p" }, message: "Partition not found" },
  { mode: "normal", options: { layer: "other-l" }, message: "Layer not found" },
  { mode: "collisions", options: { namespace: "1111111" }, message: "Ambiguous namespace ID" },
  {
    mode: "collisions",
    options: { namespace, partition: "bbbbbbb" },
    message: "Ambiguous partition ID",
  },
  { mode: "collisions", options: { namespace, layer: "eeeeeee" }, message: "Ambiguous layer ID" },
  { mode: "collisions", options: { namespace, layer: "review" }, message: "Ambiguous layer name" },
  { mode: "collisions", options: { namespace, scope: "ccccccc" }, message: "Ambiguous scope ID" },
] as const)(
  "refuses references before allocating cards: $message",
  async ({ mode, options, message }) => {
    const f = await fixture(true, mode),
      before = await f.state();
    await expect(f.run({ content: "  ", ...options })).rejects.toThrow(message);
    expect(f.history!.groups).toEqual([]);
    expect(await f.state()).toEqual(before);
  },
);
it.each(["partition", "layer"] as const)(
  "preserves the missing default %s error",
  async (missing) => {
    const f = await fixture(true, "normal", missing),
      before = await f.state();
    await expect(f.run()).rejects.toThrow(`Namespace has no default ${missing}: ${namespace}`);
    expect(f.history!.groups).toEqual([]);
    expect(await f.state()).toEqual(before);
  },
);
it("retains exact layer-name priority despite ambiguous case-insensitive matches", async () => {
  const f = await fixture(true, "collisions");
  expect((await f.run({ namespace, layer: "Review" })).layerId).toBe(layer);
  await f.history!.verify();
});
it.each([
  { content: "", message: "content is required" },
  { content: "  ", message: "content must not be empty" },
  { content: "x".repeat(101), message: "content must be a string under 100 characters" },
])("preserves content validation without partial rows: $message", async ({ content, message }) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ content })).rejects.toThrow(message);
  expect(f.history!.groups).toEqual([]);
  expect(await f.state()).toEqual(before);
});

it("replays full creation targets, identity and clock after defaults, names and prefixes change", async () => {
  const origin = await fixture(),
    original = await origin.run(explicit),
    originalCard = await origin.stored(),
    f = await fixture();
  const collisionNamespace = "11111111-0000-4000-8000-1111111fffff";
  const collisionPartition = "bbbbbbbb-0000-4000-8000-bbbbbbbfffff";
  const collisionLayer = "eeeeeeee-0000-4000-8000-eeeeeeefffff";
  const collisionScope = "cccccccc-0000-4000-8000-cccccccfffff";
  await f.invoke("default", {
    id: "default-root",
    kind: "namespaces.setDefault",
    contractVersion: 3,
    input: { args: { namespaceId: other } },
  });
  await f.invoke("rename", {
    id: "rename-root",
    kind: "layers.rename",
    contractVersion: 3,
    input: { args: { namespaceId: namespace, layerId: layer }, body: { name: "Changed" } },
  });
  await f.invoke(
    "new-namespace",
    {
      id: "namespace-root",
      kind: "namespaces.create",
      contractVersion: 3,
      input: { args: {}, body: { name: "Collision" } },
    },
    [collisionNamespace, "collision-p", "collision-l"],
  );
  await f.invoke(
    "new-partition",
    {
      id: "partition-root",
      kind: "partitions.create",
      contractVersion: 3,
      input: { args: { namespaceId: namespace }, body: { name: "Collision" } },
    },
    [collisionPartition],
  );
  await f.invoke(
    "new-layer",
    {
      id: "layer-root",
      kind: "layers.create",
      contractVersion: 3,
      input: { args: { namespaceId: namespace }, body: { name: "Review" } },
    },
    [collisionLayer],
  );
  await f.invoke(
    "new-scope",
    {
      id: "scope-root",
      kind: "scopes.create",
      contractVersion: 3,
      input: { args: { namespaceId: "" }, body: { name: "Collision" } },
    },
    [collisionScope],
  );
  const before = await f.state();
  await expect(f.run(explicit)).rejects.toThrow("Ambiguous namespace ID");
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
  expect(await f.stored(original.id)).toEqual(originalCard);
  expect(
    (await f.db.values(sql`SELECT scope_id FROM scope_rel WHERE card_id=${original.id}`)).map(
      (row) => row[0],
    ),
  ).toEqual([scope]);
  expect((await f.state()).local).toEqual(before.local);
  expect(f.history!.groups).toEqual([]);
  await f.history!.verify();
}, 30_000);

it("owns creation references, content, positions, context and local completion before entry", async () => {
  const f = await fixture(),
    context = { ...value },
    completeLocal = vi.fn(async () => {});
  const request = {
    db: f.db,
    context,
    content: "  New  ",
    x: 999.7,
    y: -5,
    ...explicit,
    completeLocal,
  };
  f.history!.after.enter = async (_tx, entry) => {
    if (entry.parentId !== null) return;
    Object.assign(request, {
      namespace: other,
      partition: "other-p",
      layer: "other-l",
      scope: otherScope,
      content: "Changed",
      x: 4,
      y: 5,
      completeLocal: async () => {
        throw Error("Changed local callback");
      },
    });
    Object.assign(context, { canvasWidth: 1, canvasHeight: 1, contentMax: 1 });
  };
  const result = await createCardWithActions(request);
  expect(result).toMatchObject({
    namespaceId: namespace,
    partitionId: partition,
    layerId: layer,
    scopeId: scope,
  });
  expect((await f.stored(result.id))[0].slice(3, 6)).toEqual(["New", 800, 0]);
  expect(completeLocal).toHaveBeenCalledOnce();
  await f.history!.verify();
});
it("uses UUIDv7 identities and a bound clock in a captured workspace", async () => {
  const f = await fixture(),
    result = await f.run();
  for (const id of [
    result.id,
    result.group.invocation.id,
    ...Object.values(result.group.generated)
      .filter((binding) => binding.type !== "clock")
      .map((binding) => binding.value),
  ])
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const row = (await f.stored())[0];
  expect(row.slice(7, 9)).toEqual([String(clockOf(result.group)), String(clockOf(result.group))]);
  expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
  expect(new Set([result.group.invocation.id, result.group.executions[1].id, result.id]).size).toBe(
    3,
  );
  await f.history!.verify();
});
it("keeps prepared image references unchanged in the captured database step", async () => {
  const f = await fixture(),
    content = `kozane-image:/api/images/${created}.svg`;
  const result = await f.run({ content });
  expect((await f.stored(result.id))[0][3]).toBe(content);
  await f.history!.verify();
});
it("requires a host before reference reads or local completion", async () => {
  const f = await fixture(false),
    before = await f.state(),
    completeLocal = vi.fn(completeImageUploadsInTx);
  await expect(f.run({ namespace: "missing", completeLocal })).rejects.toThrow(
    "Managed CLI writes require an enrolled action host",
  );
  expect(completeLocal).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("ignores the removed recording option", async () => {
  const f = await fixture(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  const options = { db: f.db, context: value, content: "New" };
  Object.defineProperty(options, "recording", { get: getter });
  await createCardWithActions(options);
  expect(getter).not.toHaveBeenCalled();
  await f.history!.verify();
});
for (const shape of ["validation", "SQL-shaped"] as const) {
  it.each(["enter", "leave", "complete"] as const)(
    `retains ${shape} capture %s errors during creation`,
    async (phase) => {
      const f = await fixture(),
        before = await f.state(),
        refused =
          shape === "validation"
            ? new ValidationError("Capture refused")
            : Object.assign(Error("Capture unique refusal"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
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
      await expect(f.run()).rejects.toBe(refused);
      expect(await f.state()).toEqual(before);
    },
  );
}
it.each(["card", "scope_rel", "capture", "commit"] as const)(
  "rolls back %s failure and permits a fresh creation retry",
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
              `CREATE TRIGGER fail_creation AFTER INSERT ON ${failure} BEGIN SELECT RAISE(ABORT,'Creation SQL refused'); END`,
            ),
          );
      };
    const before = await f.state(),
      attempt = f.run({ ...explicit, db: connection });
    if (failure === "card" || failure === "scope_rel")
      await expectSqlRefusal(attempt, "Creation SQL refused");
    else
      await expect(attempt).rejects.toThrow(
        failure === "capture" ? "Capture refused" : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    f.history!.publication.run = undefined;
    await f.run(explicit);
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
it.each(["child", "entity", "clock", "zero", "range"] as const)(
  "rolls back a refused %s binding at the explicit portable boundary",
  async (failure) => {
    const f = await fixture(),
      before = await f.state();
    let next = 0;
    const bindings = createActionBindings({
      mode: "record",
      allocateId: () => {
        if (++next === (failure === "child" ? 1 : failure === "entity" ? 2 : -1))
          throw Error("Allocation refused");
        return next === 1 ? "refused-child" : created;
      },
      now: () => {
        if (failure === "clock") throw Error("Clock refused");
        return failure === "zero" ? 0 : failure === "range" ? Number.MAX_SAFE_INTEGER : stamp;
      },
    });
    await expect(f.portableCreate(bindings)).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run(explicit);
    await f.history!.verify();
  },
);
it("completes local image uploads before capture publication through the owned callback", async () => {
  const f = await fixture(true, "normal", undefined, true),
    before = await f.state(),
    order: string[] = [];
  f.history!.publication.run = async (tx) => {
    order.push("capture");
    expect(
      (
        await tx.values(
          sql`SELECT state FROM local_image_upload WHERE filename=${created + ".svg"}`,
        )
      )[0][0],
    ).toBe("completed");
  };
  const local = vi.fn(async (tx: Parameters<typeof completeImageUploadsInTx>[0]) => {
    order.push("local");
    await completeImageUploadsInTx(tx);
  });
  const request = {
    db: f.db,
    context: value,
    content: `kozane-image:/api/images/${created}.svg`,
    completeLocal: local as typeof completeImageUploadsInTx,
  };
  f.history!.after.enter = async () => {
    request.completeLocal = async () => {
      throw Error("Changed local completion");
    };
  };
  await createCardWithActions(request);
  expect(local).toHaveBeenCalledOnce();
  expect(order).toEqual(["local", "capture"]);
  const pin = (
    await f.db.values(
      sql`SELECT state,CAST(created_at AS TEXT),CAST(installed_at AS TEXT),typeof(completed_at) FROM local_image_upload WHERE filename=${created + ".svg"}`,
    )
  )[0];
  expect([pin[0], pin[1], pin[2], pin[3]]).toEqual([
    "completed",
    "9007199254740993",
    "9223372036854775807",
    "integer",
  ]);
  const after = await f.state();
  for (const table of Object.keys(before.local))
    if (table !== "local_image_upload") expect(after.local[table]).toEqual(before.local[table]);
  const unrelated = (rows: unknown[]) =>
    rows.filter((row) => decodeCapturedRow(String(row)).filename[1] !== created + ".svg");
  expect(unrelated(after.local.local_image_upload)).toEqual(
    unrelated(before.local.local_image_upload),
  );
  await f.history!.verify();
});
it("automatically completes referenced image uploads through the bound host", async () => {
  const f = await fixture(true, "normal", undefined, true);
  await f.run({ content: `kozane-image:/api/images/${created}.svg` });
  expect(
    (
      await f.db.values(
        sql`SELECT state FROM local_image_upload WHERE filename=${created + ".svg"}`,
      )
    )[0][0],
  ).toBe("completed");
  await f.history!.verify();
});
it("replays shared image creation without repeating local upload completion", async () => {
  const origin = await fixture(true, "normal", undefined, true),
    original = await origin.run({
      content: `kozane-image:/api/images/${created}.svg`,
      completeLocal: completeImageUploadsInTx,
    });
  const destination = await fixture(true, "normal", undefined, true),
    before = await destination.state();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      registry: destination.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  expect(await destination.stored(original.id)).toEqual(await origin.stored());
  expect((await destination.state()).local).toEqual(before.local);
  expect(destination.history!.groups).toEqual([]);
  await destination.history!.verify();
});
it.each(["SQL", "local", "capture", "commit"] as const)(
  "rolls back card, upload completion and capture together after %s failure",
  async (failure) => {
    const f = await fixture(true, "normal", undefined, true);
    let connection: DB = f.db;
    if (failure === "commit") {
      connection = commitRefusal(f.db);
      bindCapturedServiceFixture(connection);
    }
    if (failure === "capture")
      f.history!.publication.run = async () => {
        throw Error("Capture refused");
      };
    const before = await f.state(),
      attempt = f.run({
        db: connection,
        content: `kozane-image:/api/images/${created}.svg`,
        completeLocal: async (tx) => {
          if (failure === "SQL")
            await tx.run(
              sql`CREATE TRIGGER fail_upload_completion AFTER UPDATE ON local_image_upload WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT,'Completion refused'); END`,
            );
          await completeImageUploadsInTx(tx);
          if (failure === "local") throw Error("Local completion refused");
        },
      });
    if (failure === "SQL") await expectSqlRefusal(attempt, "Completion refused");
    else
      await expect(attempt).rejects.toThrow(
        failure === "local"
          ? "Local completion refused"
          : failure === "capture"
            ? "Capture refused"
            : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    f.history!.publication.run = undefined;
    await f.run({
      content: `kozane-image:/api/images/${created}.svg`,
      completeLocal: completeImageUploadsInTx,
    });
    expect(
      (
        await f.db.values(
          sql`SELECT state FROM local_image_upload WHERE filename=${created + ".svg"}`,
        )
      )[0][0],
    ).toBe("completed");
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
