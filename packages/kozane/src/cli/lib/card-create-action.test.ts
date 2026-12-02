import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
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
import { captureRowSql, decodeCapturedRow } from "../../../../core/src/actions/sql-codec.js";
import { createCardWithActions } from "./card-create-action.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";
import { completeImageUploadsInTx } from "../../db/api/image-upload.js";
import { editCardWithActions } from "./card-change-action.js";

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
  const history = captured
    ? await installCapturePrototype(source, {
        version: 1,
        entries: uploads
          ? [
              {
                name: `.kozane/assets/images/${created}.svg`,
                byteLength: 3,
                sha256: "a".repeat(64),
              },
            ]
          : [],
      })
    : undefined;
  const allocate = vi.fn((index: number) => (index === 1 ? "creation-child" : created)),
    now = vi.fn(() => stamp);
  const persistence = (runId = "creation"): Required<CompositionPersistence> => {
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
      id: "creation-root",
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(++next), now }),
      persistence: persistence(),
    };
  };
  const run = (options: Partial<Parameters<typeof createCardWithActions>[0]> = {}) =>
    createCardWithActions({
      db,
      context: value,
      content: "  New  ",
      x: 999.7,
      y: -5,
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
  const stored = async (id = created) =>
    (
      await db.values(
        sql`SELECT id,partition_id,layer_id,content,pos_x,pos_y,z_index,CAST(created_at AS TEXT),CAST(updated_at AS TEXT),inventory_id,taskspace_id,width FROM card WHERE id=${id}`,
      )
    ).map((row) => Array.from({ length: 12 }, (_, index) => row[index]));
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
    allocate,
    now,
    recording,
    persistence,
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
      result = await f.run(selected ? explicit : {});
    expect(result.id).toBe(created);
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
              id: "creation-child",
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
    expect(f.allocate).toHaveBeenCalledTimes(2);
    expect(f.now).toHaveBeenCalledOnce();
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
      recording: f.recording(),
      ...references,
    });
    expect(result.partitionId).toBe(basePartition);
    expect(result.layerId).toBe(baseLayer);
    expect((await f.stored())[0].slice(4, 6)).toEqual([0, 0]);
    await f.history!.verify();
  },
);
it("allows a global scope regardless of the selected namespace", async () => {
  const f = await fixture();
  await f.run({ namespace: other, scope });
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
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);
it.each(["partition", "layer"] as const)(
  "preserves the missing default %s error",
  async (missing) => {
    const f = await fixture(true, "normal", missing),
      before = await f.state();
    await expect(f.run()).rejects.toThrow(`Namespace has no default ${missing}: ${namespace}`);
    expect(f.allocate).not.toHaveBeenCalled();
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
  expect(f.now).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});

it("replays full creation targets, identity and clock after defaults, names and prefixes change", async () => {
  const f = await fixture(),
    original = await f.run(explicit),
    originalCard = await f.stored();
  await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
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
  await expect(
    f.run({
      ...explicit,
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
  expect(await f.stored()).toEqual(originalCard);
  expect(
    (await f.db.values(sql`SELECT scope_id FROM scope_rel WHERE card_id=${created}`)).map(
      (row) => row[0],
    ),
  ).toEqual([scope]);
  expect((await f.state()).local).toEqual(before.local);
  expect(f.allocate).toHaveBeenCalledTimes(2);
  expect(f.now).toHaveBeenCalledOnce();
  await f.history!.verify();
});

it("owns all creation references, content, position, context and capture hooks before entry", async () => {
  const f = await fixture(),
    recording = f.recording(),
    context = { ...value };
  const request = {
    db: f.db,
    context,
    content: "  New  ",
    x: 999.7,
    y: -5,
    ...explicit,
    recording,
  };
  const enter = recording.persistence.enter;
  Object.assign(recording.persistence, {
    enter: async (...args: Parameters<typeof enter>) => {
      await enter(...args);
      Object.assign(request, {
        namespace: other,
        partition: "other-p",
        layer: "other-l",
        scope: otherScope,
        content: "Changed",
        x: 4,
        y: 5,
      });
      Object.assign(context, { canvasWidth: 1, canvasHeight: 1, contentMax: 1 });
      Object.assign(recording.persistence, {
        complete: async () => {
          throw Error("Changed hooks");
        },
      });
    },
  });
  const result = await createCardWithActions(request);
  expect(result).toMatchObject({
    namespaceId: namespace,
    partitionId: partition,
    layerId: layer,
    scopeId: scope,
  });
  expect((await f.stored())[0].slice(3, 6)).toEqual(["New", 800, 0]);
  await f.history!.verify();
});
it("uses UUIDv7 allocations and equal timestamps in an ordinary workspace", async () => {
  const f = await fixture(false),
    result = await f.run();
  for (const id of [
    result.id,
    result.group.invocation.id,
    ...Object.values(result.group.generated)
      .filter((binding) => binding.type !== "clock")
      .map((binding) => binding.value),
  ])
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const row = (await f.stored(result.id))[0];
  expect(row[7]).toBe(row[8]);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
it("keeps prepared image references unchanged in the ordinary database step", async () => {
  const f = await fixture(false),
    content = `kozane-image:/api/images/${created}.svg`;
  const result = await f.run({ content });
  expect((await f.stored(result.id))[0][3]).toBe(content);
});
it("refuses guarded creation without complete capture routing", async () => {
  const f = await fixture(),
    before = await f.state();
  const completeLocal = vi.fn(completeImageUploadsInTx);
  await expect(f.run({ recording: undefined, completeLocal })).rejects.toThrow();
  expect(completeLocal).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it.each(["enter", "leave", "complete"] as const)(
  "requires the %s hook before card creation",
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
it.each(["enter", "leave", "complete"] as const)(
  "retains capture %s errors during card creation",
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
    await expect(f.run({ recording })).rejects.toBe(refused);
    expect(await f.state()).toEqual(before);
  },
);
it.each(["card", "scope_rel", "capture", "commit"] as const)(
  "rolls back %s failure and permits a fresh creation retry",
  async (failure) => {
    const f = await fixture();
    if (failure === "commit") {
      await f.db.run(sql`CREATE TABLE creation_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE creation_child(id TEXT REFERENCES creation_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await f.db.run(
        sql`CREATE TRIGGER fail_creation AFTER INSERT ON card BEGIN INSERT INTO creation_child VALUES('missing'); END`,
      );
    } else if (failure !== "capture")
      await f.db.run(
        sql.raw(
          `CREATE TRIGGER fail_creation AFTER INSERT ON ${failure} BEGIN SELECT RAISE(ABORT,'Refused'); END`,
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
    await expect(f.run({ ...explicit, recording })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_creation`);
    await f.run(explicit);
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  },
);
it.each(["child", "entity", "clock", "zero", "range"] as const)(
  "rolls back a refused %s binding and permits fresh creation",
  async (failure) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording();
    let next = 0;
    Object.assign(recording, {
      bindings: createActionBindings({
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
      }),
    });
    await expect(f.run({ ...explicit, recording })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run(explicit);
    await f.history!.verify();
  },
);

it("completes local image uploads atomically before capture publication through the owned host callback", async () => {
  const f = await fixture(true, "normal", undefined, true),
    before = await f.state(),
    recording = f.recording();
  const complete = recording.persistence.complete;
  Object.assign(recording.persistence, {
    complete: async (...args: Parameters<typeof complete>) => {
      expect(
        (
          await args[0].values(
            sql`SELECT state FROM local_image_upload WHERE filename=${created + ".svg"}`,
          )
        )[0][0],
      ).toBe("completed");
      await complete(...args);
    },
  });
  const local = vi.fn(completeImageUploadsInTx);
  const request = {
    db: f.db,
    context: value,
    content: `kozane-image:/api/images/${created}.svg`,
    recording,
    completeLocal: local as typeof completeImageUploadsInTx,
  };
  const enter = recording.persistence.enter;
  Object.assign(recording.persistence, {
    enter: async (...args: Parameters<typeof enter>) => {
      await enter(...args);
      request.completeLocal = async () => {
        throw Error("Changed local completion");
      };
    },
  });
  await createCardWithActions(request);
  expect(local).toHaveBeenCalledOnce();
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
  expect(f.now).toHaveBeenCalledOnce();
  await f.history!.verify();
});

it("leaves upload bookkeeping untouched when no host completion hook is supplied", async () => {
  const f = await fixture(true, "normal", undefined, true),
    before = await f.state();
  await f.run({ content: `kozane-image:/api/images/${created}.svg` });
  expect((await f.state()).local).toEqual(before.local);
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
  await withActionReplayTransaction(destination.db, async (session) => {
    await session.replay({
      registry: destination.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    });
  });
  expect(await destination.stored()).toEqual(await origin.stored());
  expect((await destination.state()).local).toEqual(before.local);
  expect(destination.allocate).not.toHaveBeenCalled();
  expect(destination.now).not.toHaveBeenCalled();
  await destination.history!.verify();
});

it.each(["SQL", "local", "capture", "commit"] as const)(
  "rolls back card, upload completion and capture together after %s failure",
  async (failure) => {
    const f = await fixture(true, "normal", undefined, true);
    if (failure === "SQL")
      await f.db.run(
        sql`CREATE TRIGGER fail_upload_completion AFTER UPDATE ON local_image_upload WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT,'Completion refused'); END`,
      );
    if (failure === "commit") {
      await f.db.run(sql`CREATE TABLE upload_completion_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE upload_completion_child(id TEXT REFERENCES upload_completion_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await f.db.run(
        sql`CREATE TRIGGER fail_upload_completion AFTER UPDATE ON local_image_upload WHEN NEW.state='completed' BEGIN INSERT INTO upload_completion_child VALUES('missing'); END`,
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
      f.run({
        content: `kozane-image:/api/images/${created}.svg`,
        recording,
        completeLocal: async (tx) => {
          await completeImageUploadsInTx(tx);
          if (failure === "local") throw Error("Local completion refused");
        },
      }),
    ).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (failure === "SQL" || failure === "commit")
      await f.db.run(sql`DROP TRIGGER fail_upload_completion`);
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
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  },
);

it("completes local uploads atomically when a text edit receives an image reference", async () => {
  const f = await fixture(true, "normal", undefined, true),
    recording = f.recording();
  const complete = recording.persistence.complete;
  Object.assign(recording.persistence, {
    complete: async (...args: Parameters<typeof complete>) => {
      expect(
        (
          await args[0].values(
            sql`SELECT state FROM local_image_upload WHERE filename=${created + ".svg"}`,
          )
        )[0][0],
      ).toBe("completed");
      await complete(...args);
    },
  });
  const result = await editCardWithActions({
    db: f.db,
    context: value,
    card: "retained",
    content: `kozane-image:/api/images/${created}.svg`,
    recording,
    completeLocal: completeImageUploadsInTx,
  });
  expect(result.cardId).toBe("retained");
  expect(
    Object.values(result.group.generated).filter((binding) => binding.type === "entity-id"),
  ).toEqual([]);
  expect((await f.stored("retained"))[0].slice(7, 9)).toEqual(["9007199254740993", String(stamp)]);
  expect(f.now).toHaveBeenCalledOnce();
  await f.history!.verify();
});
it("replays shared image edits without repeating local upload completion", async () => {
  const origin = await fixture(true, "normal", undefined, true);
  const original = await editCardWithActions({
    db: origin.db,
    context: value,
    card: "retained",
    content: `kozane-image:/api/images/${created}.svg`,
    recording: origin.recording(),
    completeLocal: completeImageUploadsInTx,
  });
  const destination = await fixture(true, "normal", undefined, true),
    before = await destination.state();
  await withActionReplayTransaction(destination.db, async (session) => {
    await session.replay({
      registry: destination.registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    });
  });
  expect(await destination.stored("retained")).toEqual(await origin.stored("retained"));
  expect((await destination.state()).local).toEqual(before.local);
  expect(destination.allocate).not.toHaveBeenCalled();
  expect(destination.now).not.toHaveBeenCalled();
  await destination.history!.verify();
});
it.each(["SQL", "local", "capture", "commit"] as const)(
  "rolls back image edits and upload completion together after %s failure",
  async (failure) => {
    const f = await fixture(true, "normal", undefined, true);
    if (failure === "SQL")
      await f.db.run(
        sql`CREATE TRIGGER fail_edit_completion AFTER UPDATE ON local_image_upload WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT,'Completion refused'); END`,
      );
    if (failure === "commit") {
      await f.db.run(sql`CREATE TABLE edit_completion_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE edit_completion_child(id TEXT REFERENCES edit_completion_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await f.db.run(
        sql`CREATE TRIGGER fail_edit_completion AFTER UPDATE ON local_image_upload WHEN NEW.state='completed' BEGIN INSERT INTO edit_completion_child VALUES('missing'); END`,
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
      editCardWithActions({
        db: f.db,
        context: value,
        card: "retained",
        content: `kozane-image:/api/images/${created}.svg`,
        recording,
        completeLocal: async (tx) => {
          await completeImageUploadsInTx(tx);
          if (failure === "local") throw Error("Local completion refused");
        },
      }),
    ).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (failure === "SQL" || failure === "commit")
      await f.db.run(sql`DROP TRIGGER fail_edit_completion`);
    await editCardWithActions({
      db: f.db,
      context: value,
      card: "retained",
      content: `kozane-image:/api/images/${created}.svg`,
      recording: f.recording(),
      completeLocal: completeImageUploadsInTx,
    });
    expect(
      (
        await f.db.values(
          sql`SELECT state FROM local_image_upload WHERE filename=${created + ".svg"}`,
        )
      )[0][0],
    ).toBe("completed");
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  },
);
