import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  withActionReplayTransaction,
  runActionGroup,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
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
import { prepareCardUpdateAction } from "../card-update-actions.js";
import * as service from "../../services/cards.js";

import { completeImageUploadsInTx } from "./image-upload.js";
const value = createServiceContext({ contentMax: 100, canvasWidth: 12000, canvasHeight: 9000 }),
  clock = 1700000000,
  filename = "01900000-0000-7000-8000-000000000001.svg",
  image = "kozane-image:/api/images/" + filename,
  input = { args: { namespaceId: "n", cardId: "member" }, body: { content: " Updated " } },
  long = "Line\n".repeat(10).trim();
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
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,inventory_id,inventory_slot,pos_x,pos_y,created_at,updated_at) VALUES('neighbor','p','layer','Neighbor',6,'tray',6,10,20,9007199254740993,9223372036854775807)`,
  );
  await beforeCapture?.(source);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const wallTime = vi.isMockFunction(Date.now) ? vi.mocked(Date.now) : vi.spyOn(Date, "now");
  wallTime.mockReturnValue(clock * 1000);
  const allocate = vi.fn(() => {
      throw Error("Updates must not allocate entities");
    }),
    now = vi.fn(() => clock);
  const persistence = (id = "update-replay") => history!.persistence(id);
  const portable = () =>
    runActionGroup({
      db,
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: { id: "portable-update-root", kind: "cards.update", contractVersion: 3, input },
      bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence("portable-update-set"),
    });
  const completeLocal = vi.fn(completeImageUploadsInTx);
  const options = (request: unknown = input) => ({
    db,
    context: value,
    kind: "cards.update" as const,
    input: request,
    completeLocal,
  });
  const run = (request: unknown = input) => prepareCardUpdateAction(options(request))();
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
  return {
    db,
    source,
    history,
    allocate,
    now,
    persistence,
    portable,
    options,
    run,
    local,
    state,
    completeLocal,
  };
}
const cases = [
  {
    name: "text",
    request: input,
    changes: { content: ["text", "Updated"], updated_at: ["integer", String(clock)] },
    reply: { ok: true, stacking: [], content: "Updated" },
    clock: true,
  },
  {
    name: "fields",
    request: {
      args: input.args,
      body: {
        partitionId: "target-partition",
        layerId: "second",
        posX: 12345.6,
        posY: -30.6,
        width: null,
        zIndex: 2,
      },
    },
    changes: {
      partition_id: ["text", "target-partition"],
      layer_id: ["text", "second"],
      pos_x: ["integer", "12000"],
      pos_y: ["integer", "0"],
      width: ["null"],
      z_index: ["integer", "2"],
    },
    reply: { ok: true, stacking: [{ cardId: "member", zIndex: 2 }] },
    clock: false,
  },
  {
    name: "mixed",
    request: {
      args: input.args,
      body: {
        content: " Updated ",
        partitionId: "target-partition",
        layerId: "second",
        posX: 12345.6,
        posY: -30.6,
        width: null,
        zIndex: 2,
      },
    },
    changes: {
      content: ["text", "Updated"],
      updated_at: ["integer", String(clock)],
      partition_id: ["text", "target-partition"],
      layer_id: ["text", "second"],
      pos_x: ["integer", "12000"],
      pos_y: ["integer", "0"],
      width: ["null"],
      z_index: ["integer", "2"],
    },
    reply: { ok: true, stacking: [{ cardId: "member", zIndex: 2 }], content: "Updated" },
    clock: true,
  },
  {
    name: "layer",
    request: { args: input.args, body: { layerId: "second" } },
    changes: { layer_id: ["text", "second"], z_index: ["integer", "8"] },
    reply: { ok: true, stacking: [{ cardId: "member", zIndex: 8 }] },
    clock: false,
  },
  {
    name: "position",
    request: { args: input.args, body: { posX: 12345.6, posY: -30.6, width: 360 } },
    changes: { pos_x: ["integer", "12000"], pos_y: ["integer", "0"], width: ["integer", "360"] },
    reply: { ok: true, stacking: [] },
    clock: false,
  },
  {
    name: "refit",
    request: { args: { namespaceId: "n", cardId: "stored" }, body: { content: long } },
    changes: {
      content: ["text", long],
      updated_at: ["integer", String(clock)],
      inventory_slot: ["integer", "1"],
    },
    reply: {
      ok: true,
      stacking: [],
      content: long,
      inventory: { id: "tray", slot: 1 },
      placements: [{ cardId: "stored", inventoryId: "tray", slot: 1 }],
    },
    clock: true,
  },
] as const;
it.each(cases)(
  "records one $name root with exact retained rows and complete replies",
  async (test) => {
    const f = await fixture(),
      before = await f.state(),
      { group, result } = await f.run(test.request),
      after = await f.state();
    expect(group.invocation).toEqual({
      id: expect.any(String),
      kind: "cards.update",
      contractVersion: 3,
      input: test.request,
    });
    expect(group.executions).toHaveLength(1);
    expect(result).toEqual(test.reply);
    expect(group.result).toEqual(result);
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    expect(Object.values(group.generated)).toEqual(
      test.clock ? [{ type: "clock", value: clock }] : [],
    );
    expect(f.completeLocal).toHaveBeenCalledTimes(1);
    expect(after.rows).toEqual(
      before.rows.map((row) =>
        row.table === "card" && row.row.id[1] === test.request.args.cardId
          ? { ...row, row: { ...row.row, ...test.changes } }
          : row,
      ),
    );
    expect(after.local).toEqual(before.local);
    await f.history!.verify();
  },
);
it.each(cases)("replays $name by full IDs without destination local completion", async (test) => {
  const origin = await fixture(),
    { group } = await origin.run(test.request),
    target = await fixture(),
    before = await target.local();
  await target.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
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
  expect(target.now).not.toHaveBeenCalled();
  expect(target.allocate).not.toHaveBeenCalled();
  await target.history!.verify();
});
it("retains historical timestamps for normalized unchanged text while binding its request clock", async () => {
  const f = await fixture(),
    before = await f.state(),
    { group, result } = await f.run({ args: input.args, body: { content: " Card " } });
  expect(result).toEqual({ ok: true, stacking: [], content: "Card" });
  expect(Object.values(group.generated)).toEqual([{ type: "clock", value: clock }]);
  expect((await f.state()).rows).toEqual(before.rows);
  const history = await readActionHistoryRoot(f.db, group.invocation.id),
    effects = history!.effectSets.flatMap((set) => set.effects);
  expect(effects.length).toBeGreaterThan(0);
  expect(
    effects.every((effect) => JSON.stringify(effect.before) === JSON.stringify(effect.after)),
  ).toBe(true);
  await f.history!.verify();
});
it("records an already assigned layer without row effects or a clock", async () => {
  const f = await fixture(),
    before = await f.state(),
    { group, result } = await f.run({ args: input.args, body: { layerId: "layer" } });
  expect(result).toEqual({ ok: true, stacking: [] });
  expect(group.executions).toHaveLength(1);
  expect(group.generated).toEqual({});
  expect(f.now).not.toHaveBeenCalled();
  expect((await f.state()).rows).toEqual(before.rows);
  const history = await readActionHistoryRoot(f.db, group.invocation.id);
  expect(history!.effectSets.flatMap((set) => set.effects)).toEqual([]);
  await f.history!.verify();
});
it("retains destination limits and stack bounds during replay", async () => {
  const origin = await fixture(),
    { group } = await origin.run({
      args: input.args,
      body: { layerId: "second", posX: 12345.6, posY: -30.6 },
    }),
    target = await fixture(true, async (db) => {
      await db.run(sql`UPDATE card SET z_index=30 WHERE id='second-card'`);
    }),
    context = createServiceContext({ canvasWidth: 5600, canvasHeight: 4000, contentMax: 100 });
  const replay = await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value: context }),
      ...target.persistence("replay"),
    }),
  );
  expect(replay.result).toEqual({ ok: true, stacking: [{ cardId: "member", zIndex: 31 }] });
  expect(
    (await target.db.values(sql`SELECT pos_x,pos_y,z_index FROM card WHERE id='member'`)).map(
      (row) => [row[0], row[1], row[2]],
    ),
  ).toEqual([[5600, 0, 31]]);
  await target.history!.verify();
});
it("owns routing, raw body, context and local callbacks before execution", async () => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    request = structuredClone(cases[2].request) as unknown as {
      args: Record<string, string>;
      body: Record<string, unknown>;
    },
    context = { ...value },
    options = { ...f.options(request), context },
    execute = prepareCardUpdateAction(options);
  Object.assign(options, {
    db: other.db,
    kind: "cards.remove",
    completeLocal: async () => {
      throw Error("Changed local");
    },
  });
  request.args.namespaceId = "other";
  request.args.cardId = "foreign";
  request.body.content = "Changed";
  request.body.layerId = "foreign-layer";
  context.canvasWidth = 5600;
  const { group, result } = await execute();
  expect(group.invocation).toEqual({
    id: expect.any(String),
    kind: "cards.update",
    contractVersion: 3,
    input: cases[2].request,
  });
  expect(result).toEqual(cases[2].reply);
  expect(await other.state()).toEqual(beforeOther);
  expect(f.completeLocal).toHaveBeenCalledTimes(1);
  await f.history!.verify();
});
it("reads caller-controlled options once", async () => {
  const f = await fixture(),
    options = f.options(),
    reads = {
      db: vi.fn().mockReturnValueOnce(f.db).mockReturnValue(undefined),
      kind: vi.fn().mockReturnValueOnce("cards.update").mockReturnValue("cards.remove"),
      input: vi.fn().mockReturnValueOnce(input).mockReturnValue({}),
      context: vi.fn().mockReturnValueOnce(value).mockReturnValue(undefined),
      completeLocal: vi.fn().mockReturnValueOnce(f.completeLocal).mockReturnValue(undefined),
    };
  Object.defineProperties(
    options,
    Object.fromEntries(Object.entries(reads).map(([key, get]) => [key, { get }])),
  );
  await prepareCardUpdateAction(options)();
  for (const get of Object.values(reads)) expect(get).toHaveBeenCalledTimes(1);
  await f.history!.verify();
});
it("uses a UUIDv7 root with mandatory host capture for ordinary updates", async () => {
  const f = await fixture(),
    { group } = await f.run();
  expect(group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(Object.values(group.generated).every((binding) => binding.type === "clock")).toBe(true);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
  expect(f.completeLocal).toHaveBeenCalledTimes(1);
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it("completes image pins before publication and preserves opaque timestamps and other authorities", async () => {
  const f = await fixture(),
    before = await f.state(),
    publication = vi.fn(async (tx: Parameters<typeof completeImageUploadsInTx>[0]) => {
      expect(
        (
          await tx.values(sql`SELECT state FROM local_image_upload WHERE filename=${filename}`)
        )[0][0],
      ).toBe("completed");
    });
  f.history!.publication.run = publication;
  await f.run({ args: input.args, body: { content: image } });
  expect(publication).toHaveBeenCalledTimes(1);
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
  await f.history!.verify();
});
it("keeps image upload bookkeeping outside shared replay", async () => {
  const origin = await fixture(),
    { group } = await origin.run({ args: input.args, body: { content: image } }),
    target = await fixture(),
    before = await target.local();
  await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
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
  await target.history!.verify();
});
it("refuses updates without a host before local work", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(f.run()).rejects.toThrow("Managed service writes require an enrolled action host");
  expect(await f.state()).toEqual(before);
  expect(f.completeLocal).not.toHaveBeenCalled();
});
it("ignores the removed recording option and uses host capture", async () => {
  const f = await fixture(),
    options = f.options(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  Object.defineProperty(options, "recording", { get: getter });
  const { group } = await prepareCardUpdateAction(options)();
  expect(getter).not.toHaveBeenCalled();
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it("refuses malformed local completion before opening a root", async () => {
  const f = await fixture(),
    before = await f.state();
  expect(() => prepareCardUpdateAction({ ...f.options(), completeLocal: 42 as never })).toThrow(
    "Invalid local completion hook",
  );
  expect(await f.state()).toEqual(before);
});
it.each(["local", "publication", "commit"])(
  "rolls back %s failure including upload completion and retries",
  async (stage) => {
    const f = await fixture(),
      request = { args: input.args, body: { content: image } },
      options = f.options(request);
    options.completeLocal = vi.fn(async (tx) => {
      await completeImageUploadsInTx(tx);
      if (stage === "local") throw Error("Local refused");
    });
    if (stage === "publication")
      f.history!.publication.run = async () => {
        throw Error("Publication refused");
      };
    if (stage === "commit") {
      options.db = createDatabaseAdapter(Object.create(f.db), {
        read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
        write: (operation) =>
          withTx(f.db, async (tx) => {
            await operation(tx);
            throw Error("Commit refused");
          }),
      });
      bindCapturedServiceFixture(options.db);
    }
    const before = await f.state();
    await expect(prepareCardUpdateAction(options)()).rejects.toThrow(
      `${stage === "local" ? "Local" : stage === "publication" ? "Publication" : "Commit"} refused`,
    );
    expect(await f.state()).toEqual(before);
    f.history!.publication.run = undefined;
    await f.run(request);
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete", "local"] as const)(
  "preserves SQL-shaped %s callback errors",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Callback unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    let completeLocal = f.completeLocal as typeof completeImageUploadsInTx;
    if (hook === "local")
      completeLocal = async (tx) => {
        await completeImageUploadsInTx(tx);
        throw failure;
      };
    else
      f.history!.after[hook] = async () => {
        throw failure;
      };
    await expect(prepareCardUpdateAction({ ...f.options(), completeLocal })()).rejects.toBe(
      failure,
    );
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  {
    request: input,
    trigger:
      "CREATE TRIGGER refuse_update BEFORE UPDATE ON card BEGIN SELECT RAISE(ABORT,'Refused card'); END",
  },
  {
    request: cases[2].request,
    trigger:
      "CREATE TRIGGER refuse_update BEFORE UPDATE ON card WHEN OLD.id='member' AND NEW.content<>OLD.content BEGIN SELECT RAISE(ABORT,'Refused text after restacking'); END",
  },
  {
    request: cases[5].request,
    trigger:
      "CREATE TRIGGER refuse_update BEFORE UPDATE ON card WHEN OLD.id='stored' AND NEW.inventory_slot=1 BEGIN SELECT RAISE(ABORT,'Refused refit'); END",
  },
  {
    request: { args: input.args, body: { content: image } },
    trigger:
      "CREATE TRIGGER refuse_update BEFORE UPDATE ON local_image_upload BEGIN SELECT RAISE(ABORT,'Refused local completion'); END",
  },
])("rolls back SQL failure %# and permits a fresh retry", async (test) => {
  const f = await fixture();
  const before = await f.state(),
    options = f.options(test.request);
  const fault = async (tx: Parameters<typeof completeImageUploadsInTx>[0]) => {
    await tx.run(sql.raw(test.trigger));
  };
  if (test.trigger.includes("ON local_image_upload"))
    options.completeLocal = vi.fn(async (tx) => {
      await fault(tx);
      await completeImageUploadsInTx(tx);
    });
  else f.history!.after.enter = fault;
  const failure = await prepareCardUpdateAction(options)().then(
    () => undefined,
    (cause: unknown) => cause,
  );
  const messages: string[] = [],
    seen = new Set<unknown>();
  for (let cause = failure; cause instanceof Error && !seen.has(cause); ) {
    seen.add(cause);
    messages.push(cause.message);
    cause = "cause" in cause ? cause.cause : undefined;
  }
  expect(messages.join("\n")).toContain(test.trigger.match(/RAISE\(ABORT,'([^']+)'/)![1]);
  expect(await f.state()).toEqual(before);
  f.history!.after.enter = undefined;
  await f.run(test.request);
  await f.history!.verify();
});
it.each(["throw", "zero", "range"])("rolls back %s clock refusal and retries", async (failure) => {
  const f = await fixture(),
    before = await f.state();
  if (failure === "throw")
    f.now.mockImplementationOnce(() => {
      throw Error("Clock refused");
    });
  else f.now.mockReturnValueOnce(failure === "zero" ? 0 : Number.MAX_SAFE_INTEGER);
  await expect(f.portable()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.run();
  await f.history!.verify();
});
it.each([
  {},
  { content: " " },
  { content: "x".repeat(101) },
  { content: 42 },
  { layerId: "foreign-layer" },
  { partitionId: "op" },
  { zIndex: 1.5 },
  { width: 39 },
  { width: 1201 },
  { width: 200.5 },
])("refuses invalid body %# before local completion", async (body) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run({ args: input.args, body })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect(f.completeLocal).not.toHaveBeenCalled();
});
it.each(["missing", "foreign"])("refuses a %s card without changing rows", async (cardId) => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    f.run({ args: { namespaceId: "n", cardId }, body: { content: "Updated" } }),
  ).rejects.toMatchObject({ name: "NotFoundError" });
  expect(await f.state()).toEqual(before);
});
it("rejects getters and other methods before entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    get = vi.fn(() => "Updated"),
    request = { args: input.args, body: {} };
  Object.defineProperty(request.body, "content", { enumerable: true, get });
  expect(() => prepareCardUpdateAction({ ...f.options(), input: request })).toThrow(
    ValidationError,
  );
  expect(get).not.toHaveBeenCalled();
  expect(() => prepareCardUpdateAction({ ...f.options(), kind: "cards.remove" as never })).toThrow(
    "Invalid card update action kind",
  );
  expect(await f.state()).toEqual(before);
});
it("routes application updates through shared capture and real upload completion", async () => {
  const f = await fixture();
  expect(await service.update(f.db, value, "n", "member", { content: image })).toEqual({
    ok: true,
    stacking: [],
    content: image,
  });
  expect(
    (await f.db.values(sql`SELECT state FROM local_image_upload WHERE filename=${filename}`))[0][0],
  ).toBe("completed");
  expect(f.history!.groups).toHaveLength(1);
  await f.history!.verify();
});
