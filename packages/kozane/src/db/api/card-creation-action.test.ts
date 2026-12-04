import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext } from "@kozane/core/database";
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
import {
  prepareCardCreationAction,
  type CardCreationActionRecording,
} from "../card-creation-actions.js";
import * as service from "../../services/cards.js";

import { completeImageUploadsInTx } from "./image-upload.js";
const value = createServiceContext({ contentMax: 100, canvasWidth: 12000, canvasHeight: 9000 }),
  clock = 1700000000,
  created = "01900000-0000-7000-8000-000000000001",
  filename = created + ".svg",
  image = "kozane-image:/api/images/" + filename,
  input = {
    args: { namespaceId: "n" },
    body: {
      partitionId: "p",
      layerId: "second",
      scopeId: "scope",
      content: " New ",
      posX: 12345.6,
      posY: -30.6,
    },
  };
afterEach(() => vi.restoreAllMocks());
function registry() {
  const recover = async () => {
    throw Error("Unexpected file recovery");
  };
  return createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
}
async function fixture(captured = true, beforeCapture?: (db: SourceDB) => Promise<void>) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1),('target-partition','n','Archive',0),('op','other','Other',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('layer','n','Base',0,1),('second','n','Second',1,0),('target-layer','n','Review',2,0),('foreign-layer','other','Other',0,1)`,
  );
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Global')`);
  await db.run(
    sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame','scope','n',1,2,300,400),('foreign-frame','scope','other',3,4,500,600)`,
  );
  await db.run(
    sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray','n','Tray'),('foreign-tray','other','Foreign')`,
  );
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached','n','scope','Attached',9007199254740993,9223372036854775807),('unplaced',NULL,'scope','Unplaced',9007199254740993,9223372036854775807)`,
  );
  for (const [id, partition, layer, width, z, inventory, slot, taskspace, x, y] of [
    ["member", "p", "layer", 180, 4, null, null, "attached", 50, 60],
    ["new-member", "p", "second", 190, 2, null, null, null, 70, 80],
    ["stored", "p", "layer", null, 3, "tray", 0, null, 90, 100],
    ["destination", "p", "target-layer", null, 10, null, null, null, 110, 120],
    ["base-card", "p", "layer", 200, 8, null, null, null, 130, 140],
    ["second-card", "target-partition", "second", null, 7, null, null, null, 150, 160],
    ["foreign", "op", "foreign-layer", null, 99, "foreign-tray", 0, null, 170, 180],
  ] as const)
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,width,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at) VALUES(${id},${partition},${layer},'Card',${width},${z},${inventory},${slot},${taskspace},${x},${y},9007199254740993,9223372036854775807)`,
    );
  await db.run(
    sql`INSERT INTO scope_rel VALUES('scope','member'),('scope','new-member'),('scope','foreign')`,
  );
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair','member'),('pair','new-member')`);
  await db.run(
    sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES('warp','n',1,2),('foreign-warp','other',3,4)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/retained','absolute',9223372036854775807),('absent','local/absent','workspace_relative',9007199254740993)`,
  );
  await db.run(
    sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at,installed_at) VALUES(${filename},3,${"a".repeat(64)},'installed',9007199254740993,9223372036854775807),('00000000-0000-4000-8000-000000000002.svg',3,${"b".repeat(64)},'pending',9223372036854775807,NULL),('00000000-0000-4000-8000-000000000003.svg',3,${"c".repeat(64)},'installed',9223372036854775807,9007199254740993)`,
  );
  await beforeCapture?.(source);
  const history = captured
      ? await installCapturePrototype(source, {
          version: 1,
          entries: [
            { name: `.kozane/assets/images/${filename}`, byteLength: 3, sha256: "a".repeat(64) },
          ],
        })
      : undefined,
    allocate = vi.fn(() => created),
    now = vi.fn(() => clock);
  const persistence = (run = "creation"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(run);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CardCreationActionRecording => {
    return {
      id: "creation-root",
      bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
      persistence: persistence(),
    };
  };
  const completeLocal = vi.fn(completeImageUploadsInTx);
  const options = (request: unknown = input) => ({
    db,
    context: value,
    kind: "cards.create" as const,
    input: request,
    recording: captured ? recording() : undefined,
    completeLocal,
  });
  const run = (request: unknown = input) => prepareCardCreationAction(options(request))();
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
  return {
    db,
    source,
    history,
    allocate,
    now,
    persistence,
    recording,
    options,
    run,
    local,
    state,
    completeLocal,
  };
}
it("records one creation root with original input, complete reply, bound identity and clock", async () => {
  const f = await fixture(),
    before = await f.state(),
    { group, result } = await f.run(),
    after = await f.state();
  expect(group.invocation).toEqual({
    id: "creation-root",
    kind: "cards.create",
    contractVersion: 3,
    input,
  });
  expect(group.executions).toHaveLength(1);
  expect(group.result).toEqual(result);
  expect(Object.values(group.generated)).toEqual(
    expect.arrayContaining([
      { type: "entity-id", value: created },
      { type: "clock", value: clock },
    ]),
  );
  expect(Object.values(group.generated)).toHaveLength(2);
  expect(f.allocate).toHaveBeenCalledTimes(1);
  expect(f.now).toHaveBeenCalledTimes(1);
  expect(f.completeLocal).toHaveBeenCalledTimes(1);
  expect(result).toEqual({
    id: created,
    partitionId: "p",
    layerId: "second",
    taskspaceId: null,
    content: "New",
    posX: 12000,
    posY: 0,
    zIndex: 8,
    width: null,
    glueId: null,
    inventory: null,
    placements: [],
  });
  expect(
    after.rows.filter(
      (row) =>
        !(row.table === "card" && row.row.id[1] === created) &&
        !(row.table === "scope_rel" && row.row.card_id[1] === created),
    ),
  ).toEqual(before.rows);
  expect(after.rows).toContainEqual({
    table: "card",
    row: {
      id: ["text", created],
      partition_id: ["text", "p"],
      layer_id: ["text", "second"],
      taskspace_id: ["null"],
      content: ["text", "New"],
      pos_x: ["integer", "12000"],
      pos_y: ["integer", "0"],
      z_index: ["integer", "8"],
      width: ["null"],
      inventory_id: ["null"],
      inventory_slot: ["null"],
      created_at: ["integer", String(clock)],
      updated_at: ["integer", String(clock)],
    },
  });
  expect(after.rows).toContainEqual({
    table: "scope_rel",
    row: { scope_id: ["text", "scope"], card_id: ["text", created] },
  });
  expect(after.local).toEqual(before.local);
  await f.history!.verify();
});
it("preserves automatic storage slots and creation replies", async () => {
  const f = await fixture(),
    { result } = await f.run({ ...input, body: { ...input.body, inventoryId: "tray" } });
  expect(result.inventory).toEqual({ id: "tray", slot: 1 });
  expect(result.placements).toEqual([{ cardId: created, inventoryId: "tray", slot: 1 }]);
  expect(
    (await f.db.values(sql`SELECT inventory_id,inventory_slot FROM card WHERE id=${created}`)).map(
      (row) => [row[0], row[1]],
    ),
  ).toEqual([["tray", 1]]);
  await f.history!.verify();
});
it("uses the current default layer and accepts explicit stacking", async () => {
  const f = await fixture(),
    { result } = await f.run({
      args: { namespaceId: "n" },
      body: { partitionId: "p", content: "New", zIndex: -2 },
    });
  expect(result.layerId).toBe("layer");
  expect(result.zIndex).toBe(-2);
  await f.history!.verify();
});
it("replays shared creation without running destination upload completion", async () => {
  const origin = await fixture(),
    request = { ...input, body: { ...input.body, content: image } },
    { group } = await origin.run(request),
    target = await fixture(),
    before = await target.local();
  await target.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: 39,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect((await target.state()).rows).toEqual((await origin.state()).rows);
  expect(await target.local()).toEqual(before);
  expect(target.completeLocal).not.toHaveBeenCalled();
  expect(target.allocate).not.toHaveBeenCalled();
  expect(target.now).not.toHaveBeenCalled();
  expect(
    (
      await target.db.values(sql`SELECT state FROM local_image_upload WHERE filename=${filename}`)
    )[0][0],
  ).toBe("installed");
  await target.history!.verify();
});
it("retains destination canvas limits and current stacking during replay", async () => {
  const origin = await fixture(),
    { group } = await origin.run(),
    target = await fixture(true, async (db) => {
      await db.run(sql`UPDATE card SET z_index=30 WHERE id='second-card'`);
    }),
    context = createServiceContext({ contentMax: 100, canvasWidth: 5600, canvasHeight: 4000 });
  const replay = await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: 39,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value: context }),
      ...target.persistence("replay"),
    }),
  );
  expect(replay.invocation.input).toEqual(input);
  expect(replay.result).toMatchObject({ id: created, posX: 5600, posY: 0, zIndex: 31 });
  await target.history!.verify();
});
it("owns all options and the local callback before execution", async () => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    recording = f.recording(),
    request = structuredClone(input),
    context = { ...value },
    options = { ...f.options(request), recording, context },
    execute = prepareCardCreationAction(options);
  Object.assign(options, {
    db: other.db,
    kind: "cards.remove",
    recording: undefined,
    completeLocal: async () => {
      throw Error("Changed local");
    },
  });
  request.args.namespaceId = "other";
  request.body.partitionId = "op";
  request.body.layerId = "foreign-layer";
  request.body.content = "Changed";
  request.body.posX = 10;
  context.canvasWidth = 5600;
  Object.assign(recording, { id: "changed-root", bindings: undefined });
  Object.assign(recording.persistence, {
    enter: async () => {
      throw Error("Changed enter");
    },
    complete: async () => {
      throw Error("Changed complete");
    },
  });
  const { group, result } = await execute();
  expect(group.invocation).toEqual({
    id: "creation-root",
    kind: "cards.create",
    contractVersion: 3,
    input,
  });
  expect(result.posX).toBe(12000);
  expect(f.completeLocal).toHaveBeenCalledTimes(1);
  expect(await other.state()).toEqual(beforeOther);
  await f.history!.verify();
});
it("reads caller-controlled routing and callbacks once", async () => {
  const f = await fixture(),
    options = f.options(),
    reads = {
      db: vi.fn().mockReturnValueOnce(f.db).mockReturnValue(undefined),
      kind: vi.fn().mockReturnValueOnce("cards.create").mockReturnValue("cards.remove"),
      input: vi.fn().mockReturnValueOnce(input).mockReturnValue({}),
      context: vi.fn().mockReturnValueOnce(value).mockReturnValue(undefined),
      recording: vi.fn().mockReturnValueOnce(options.recording).mockReturnValue(undefined),
      completeLocal: vi.fn().mockReturnValueOnce(f.completeLocal).mockReturnValue(undefined),
    };
  Object.defineProperties(
    options,
    Object.fromEntries(Object.entries(reads).map(([key, get]) => [key, { get }])),
  );
  await prepareCardCreationAction(options)();
  for (const get of Object.values(reads)) expect(get).toHaveBeenCalledTimes(1);
  await f.history!.verify();
});
it("uses distinct UUIDv7 root and entity IDs without installing capture", async () => {
  const f = await fixture(false),
    { group, result } = await f.run();
  expect(group.invocation.id).not.toBe(result.id);
  for (const id of [group.invocation.id, result.id])
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
  expect(f.completeLocal).toHaveBeenCalledTimes(1);
});
it("completes linked image pins before publication while preserving other local authorities", async () => {
  const f = await fixture(),
    before = await f.state(),
    recording = f.recording(),
    complete = recording.persistence.complete;
  Object.assign(recording.persistence, {
    complete: async (...args: Parameters<typeof complete>) => {
      expect(
        (
          await args[0].values(sql`SELECT state FROM local_image_upload WHERE filename=${filename}`)
        )[0][0],
      ).toBe("completed");
      await complete(...args);
    },
  });
  await prepareCardCreationAction({
    ...f.options({ ...input, body: { ...input.body, content: image } }),
    recording,
  })();
  const after = await f.state();
  for (const table of Object.keys(before.local))
    if (table !== "local_image_upload") expect(after.local[table]).toEqual(before.local[table]);
  const unrelated = (rows: unknown[]) =>
    rows.filter((row) => decodeCapturedRow(String(row)).filename[1] !== filename);
  expect(unrelated(after.local.local_image_upload)).toEqual(
    unrelated(before.local.local_image_upload),
  );
  const pin = (
    await f.db.values(
      sql`SELECT state,CAST(created_at AS TEXT),CAST(installed_at AS TEXT),typeof(completed_at) FROM local_image_upload WHERE filename=${filename}`,
    )
  )[0];
  expect([pin[0], pin[1], pin[2], pin[3]]).toEqual([
    "completed",
    "9007199254740993",
    "9223372036854775807",
    "integer",
  ]);
  expect(f.now).toHaveBeenCalledTimes(1);
  await f.history!.verify();
});
it("leaves pins untouched when no host callback is supplied", async () => {
  const f = await fixture(),
    before = await f.local();
  await prepareCardCreationAction({
    ...f.options({ ...input, body: { ...input.body, content: image } }),
    completeLocal: undefined,
  })();
  expect(await f.local()).toEqual(before);
  await f.history!.verify();
});
it.each(["enter", "leave", "complete"] as const)(
  "requires complete recording (%s) before local work",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      options = f.options();
    Object.assign(options.recording!.persistence, { [hook]: undefined });
    expect(() => prepareCardCreationAction(options)).toThrow(
      "Card recording requires enter, leave and complete hooks",
    );
    expect(await f.state()).toEqual(before);
    expect(f.completeLocal).not.toHaveBeenCalled();
  },
);
it("refuses guarded creation without capture hooks before local work", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    prepareCardCreationAction({ ...f.options(), recording: undefined })(),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect(f.completeLocal).not.toHaveBeenCalled();
});
it("refuses malformed local completion before opening a root", async () => {
  const f = await fixture(),
    before = await f.state();
  expect(() => prepareCardCreationAction({ ...f.options(), completeLocal: 42 as never })).toThrow(
    "Invalid local completion hook",
  );
  expect(await f.state()).toEqual(before);
});
it.each(["local", "publication", "commit"])(
  "rolls back %s failure including completed image pins and capture",
  async (stage) => {
    const f = await fixture(),
      recording = f.recording(),
      complete = recording.persistence.complete,
      request = { ...input, body: { ...input.body, content: image } };
    if (stage === "commit") {
      await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    const local = async (tx: Parameters<typeof completeImageUploadsInTx>[0]) => {
      await completeImageUploadsInTx(tx);
      if (stage === "local") throw Error("Local refused");
    };
    Object.assign(recording.persistence, {
      complete: async (...args: Parameters<typeof complete>) => {
        await complete(...args);
        if (stage === "publication") throw Error("Publication refused");
        if (stage === "commit")
          await args[0].run(sql`INSERT INTO deferred_child VALUES('missing')`);
      },
    });
    const before = await f.state();
    await expect(
      prepareCardCreationAction({ ...f.options(request), recording, completeLocal: local })(),
    ).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run(request);
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete", "local"] as const)(
  "preserves SQL-shaped %s callback errors",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      failure = Object.assign(Error("Callback unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    let completeLocal = f.completeLocal as typeof completeImageUploadsInTx;
    if (hook === "local")
      completeLocal = async (tx) => {
        await completeImageUploadsInTx(tx);
        throw failure;
      };
    else {
      const original = recording.persistence[hook];
      Object.assign(recording.persistence, {
        [hook]: async (...args: never[]) => {
          await (original as (...args: never[]) => Promise<void>)(...args);
          throw failure;
        },
      });
    }
    await expect(
      prepareCardCreationAction({ ...f.options(), recording, completeLocal })(),
    ).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each(["card", "scope_rel", "local_image_upload"])(
  "rolls back SQL refusal in %s and retries",
  async (table) => {
    const f = await fixture();
    await f.db.run(
      sql.raw(
        `CREATE TRIGGER refuse_creation BEFORE ${table === "local_image_upload" ? "UPDATE" : "INSERT"} ON ${table} BEGIN SELECT RAISE(ABORT,'Refused creation'); END`,
      ),
    );
    const before = await f.state(),
      request = { ...input, body: { ...input.body, content: image } };
    await expect(f.run(request)).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.db.run(sql`DROP TRIGGER refuse_creation`);
    await f.run(request);
    await f.history!.verify();
  },
);
it.each(["entity", "clock", "zero", "range"])(
  "rolls back %s allocation refusal and retries",
  async (failure) => {
    const f = await fixture(),
      before = await f.state(),
      refused = Error("Allocation refused");
    if (failure === "entity")
      f.allocate.mockImplementationOnce(() => {
        throw refused;
      });
    else if (failure === "clock")
      f.now.mockImplementationOnce(() => {
        throw refused;
      });
    else f.now.mockReturnValueOnce(failure === "zero" ? 0 : Number.MAX_SAFE_INTEGER);
    await expect(f.run()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run();
    await f.history!.verify();
  },
);
it.each([
  { partitionId: "missing", content: "New" },
  { partitionId: "op", content: "New" },
  { partitionId: "p", layerId: "foreign-layer", content: "New" },
  { partitionId: "p", scopeId: "missing", content: "New" },
  { partitionId: "p", inventoryId: "foreign-tray", content: "New" },
  { partitionId: "p", content: " " },
  { partitionId: "p", content: "x".repeat(101) },
  { partitionId: "p", content: 42 },
  { content: "New" },
  { partitionId: "p", content: "New", zIndex: 1.5 },
])("refuses invalid creation %# without local completion", async (body) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run({ args: { namespaceId: "n" }, body })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect(f.completeLocal).not.toHaveBeenCalled();
});
it("rejects accessors and unrelated kinds before entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    get = vi.fn(() => "New"),
    request = { args: { namespaceId: "n" }, body: { partitionId: "p" } };
  Object.defineProperty(request.body, "content", { enumerable: true, get });
  expect(() => prepareCardCreationAction({ ...f.options(), input: request })).toThrow(
    ValidationError,
  );
  expect(get).not.toHaveBeenCalled();
  expect(() =>
    prepareCardCreationAction({ ...f.options(), kind: "cards.update" as never }),
  ).toThrow("Invalid card creation action kind");
  expect(await f.state()).toEqual(before);
});
it("routes application creation through shared capture and real upload completion", async () => {
  const f = await fixture(),
    reply = await service.create(
      f.db,
      value,
      "n",
      { ...input.body, content: image },
      f.recording(),
    );
  expect(reply.id).toBe(created);
  expect(
    (await f.db.values(sql`SELECT state FROM local_image_upload WHERE filename=${filename}`))[0][0],
  ).toBe("completed");
  expect(await f.history!.runs()).toHaveLength(1);
  await f.history!.verify();
});
