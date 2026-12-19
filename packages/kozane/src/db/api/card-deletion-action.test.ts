import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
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
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import {
  prepareCardDeletionAction,
  type CardDeletionActionRecording,
  type CardDeletionLocalWork,
} from "../card-deletion-actions.js";
import * as service from "../../services/cards.js";

const value = createServiceContext({ contentMax: 100, canvasWidth: 12000, canvasHeight: 9000 }),
  clock = 1700000000,
  filename = "01900000-0000-7000-8000-000000000001.svg",
  input = { args: { namespaceId: "n" }, body: { cardIds: ["member"] } };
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
  const history = captured
      ? await installCapturePrototype(source, {
          version: 1,
          entries: [
            { name: `.kozane/assets/images/${filename}`, byteLength: 3, sha256: "a".repeat(64) },
          ],
        })
      : undefined,
    allocate = vi.fn(() => {
      throw Error("Deletes must not allocate entities");
    }),
    now = vi.fn(() => clock);
  const persistence = (run = "update"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(run);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CardDeletionActionRecording => {
    return {
      id: "delete-root",
      bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
      persistence: persistence(),
    };
  };
  const completeLocal = vi.fn(async (_tx: unknown) => {});
  const options = (request: unknown = input) => ({
    db,
    context: value,
    kind: "cards.remove" as const,
    input: request,
    recording: captured ? recording() : undefined,
    local: { before: async () => {}, complete: completeLocal } as CardDeletionLocalWork,
  });
  const run = (request: unknown = input) => prepareCardDeletionAction(options(request))();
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
const selections = [
  ["member"],
  ["member", "new-member"],
  ["stored"],
  ["member", "stored", "new-member"],
];
it.each(selections.map((cardIds) => ({ cardIds })))(
  "deletes $cardIds and replays full IDs with exact retained state",
  async ({ cardIds }) => {
    const f = await fixture(),
      target = await fixture(),
      before = await f.state();
    const { result, group } = await f.run({ args: { namespaceId: "n" }, body: { cardIds } });
    expect(result).toEqual({ ok: true });
    expect(f.now).not.toHaveBeenCalled();
    expect(f.allocate).not.toHaveBeenCalled();
    expect((await f.state()).local).toEqual(before.local);
    const rows = (await f.state()).rows;
    for (const table of [
      "namespace",
      "partition",
      "layer",
      "inventory",
      "taskspace",
      "scope",
      "scope_area",
      "warp",
    ])
      expect(rows.filter((row) => row.table === table)).toEqual(
        before.rows.filter((row) => row.table === table),
      );
    expect(rows.filter((row) => row.table === "card")).toEqual(
      before.rows.filter((row) => row.table === "card" && !cardIds.includes(String(row.row.id[1]))),
    );
    expect(rows.filter((row) => row.table === "scope_rel")).toEqual(
      before.rows.filter(
        (row) => row.table === "scope_rel" && !cardIds.includes(String(row.row.card_id[1])),
      ),
    );
    const dissolves = cardIds.includes("member") || cardIds.includes("new-member");
    for (const table of ["glue", "glue_rel"])
      expect(rows.filter((row) => row.table === table)).toEqual(
        dissolves ? [] : before.rows.filter((row) => row.table === table),
      );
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
    expect((await target.state()).rows).toEqual(rows);
    expect(await target.local()).toEqual(before.local);
    expect(target.completeLocal).not.toHaveBeenCalled();
    await f.history!.verify();
    await target.history!.verify();
  },
);
it("records a single-card root and keeps its reply", async () => {
  const f = await fixture();
  expect(await service.removeOne(f.db, value, "n", "member", f.recording())).toEqual({ ok: true });
  const runs = await f.history!.runs();
  expect(JSON.parse(runs[0].invocation!)).toMatchObject({
    kind: "cards.removeOne",
    input: { args: { namespaceId: "n", cardId: "member" } },
  });
  await f.history!.verify();
});
it("owns input, local hooks and the deletion scope before entry", async () => {
  const f = await fixture(),
    request = structuredClone(input),
    events: string[] = [];
  const before = vi.fn(async (_tx: unknown, scope: unknown) => {
    events.push("before");
    expect(scope).toEqual({ namespaceId: "n", cardIds: ["member"] });
    expect(Object.isFrozen(scope)).toBe(true);
  });
  const local = {
    before,
    complete: vi.fn(async () => {
      events.push("complete");
    }),
  };
  const operation = prepareCardDeletionAction({ ...f.options(request), local });
  request.body.cardIds[0] = "foreign";
  request.args.namespaceId = "other";
  local.before = vi.fn();
  local.complete = vi.fn();
  await operation();
  expect(events).toEqual(["before", "complete"]);
  expect(local.before).not.toHaveBeenCalled();
  expect(await f.db.values(sql`SELECT id FROM card WHERE id='foreign'`)).toHaveLength(1);
});
it.each(["before", "complete", "publication", "commit", "sql"])(
  "rolls back %s failure and permits a fresh attempt",
  async (stage) => {
    const f = await fixture(),
      before = await f.state(),
      options = f.options(),
      failure = Error("SQLITE_CONSTRAINT: local refusal");
    if (stage === "sql")
      await f.db.run(
        sql`CREATE TRIGGER refuse_delete BEFORE DELETE ON card WHEN OLD.id='new-member' BEGIN SELECT RAISE(ABORT,'refused'); END`,
      );
    if (stage === "commit") {
      await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    options.input = { args: { namespaceId: "n" }, body: { cardIds: ["member", "new-member"] } };
    options.local = {
      before: async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed' WHERE taskspace_id='attached'`);
        if (stage === "before") throw failure;
      },
      complete: async () => {
        if (stage === "complete") throw failure;
      },
    };
    const complete = options.recording!.persistence.complete;
    Object.assign(options.recording!.persistence, {
      complete: async (...args: Parameters<typeof complete>) => {
        await complete(...args);
        if (stage === "publication") throw failure;
        if (stage === "commit") await args[0].run(sql`INSERT INTO deferred_child VALUES('absent')`);
      },
    });
    const operation = prepareCardDeletionAction(options);
    if (["before", "complete", "publication"].includes(stage))
      await expect(operation()).rejects.toBe(failure);
    else await expect(operation()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (stage === "sql") await f.db.run(sql`DROP TRIGGER refuse_delete`);
    await f.run();
    await f.history!.verify();
  },
);
it.each([
  { args: { namespaceId: "n" }, body: { cardIds: ["foreign"] } },
  { args: { namespaceId: "n" }, body: { cardIds: ["member", "missing"] } },
  { args: { namespaceId: "absent" }, body: { cardIds: ["member"] } },
  { args: { namespaceId: "n" }, body: { cardIds: 7 } },
])("rejects invalid deletion $body atomically", async (request) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run(request)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("rejects accessors without running them", async () => {
  const f = await fixture(),
    getter = vi.fn(() => ["member"]);
  expect(() =>
    prepareCardDeletionAction(
      f.options({
        args: { namespaceId: "n" },
        body: Object.defineProperty({}, "cardIds", { enumerable: true, get: getter }),
      }),
    ),
  ).toThrow();
  expect(getter).not.toHaveBeenCalled();
});
it("refuses incomplete trusted hooks before SQL", async () => {
  const f = await fixture();
  expect(() =>
    prepareCardDeletionAction({ ...f.options(), local: { before: async () => {} } as never }),
  ).toThrow("before and complete");
  expect(() =>
    prepareCardDeletionAction({
      ...f.options(),
      recording: { ...f.recording(), persistence: {} } as never,
    }),
  ).toThrow("enter, leave and complete");
});

it("rejects an empty batch without effects or providers", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ args: { namespaceId: "n" }, body: { cardIds: [] } })).rejects.toThrow(
    "at least 1",
  );
  expect(await f.state()).toEqual(before);
  expect(f.now).not.toHaveBeenCalled();
  expect(f.allocate).not.toHaveBeenCalled();
});
it.each(["missing", "foreign"])("keeps single-card not-found behavior for %s", async (cardId) => {
  const f = await fixture(),
    before = await f.state();
  await expect(service.removeOne(f.db, value, "n", cardId, f.recording())).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
