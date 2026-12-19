import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { BATCH_MAX, ValidationError } from "@kozane/core";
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
  prepareCardPlacementAction,
  type CardPlacementActionRecording,
} from "../card-placement-actions.js";
import * as service from "../../services/cards.js";

const value = createServiceContext({ canvasWidth: 12000, canvasHeight: 9000 });
const cases = [
  {
    kind: "cards.updatePositions",
    input: {
      args: { namespaceId: "n" },
      body: {
        positions: [
          { cardId: "new-member", posX: 12345.6, posY: -20.6 },
          { cardId: "member", posX: 400.6, posY: 9500.2 },
          { cardId: "stored", posX: 100.4, posY: 200.6 },
        ],
      },
    },
  },
  {
    kind: "cards.setLayer",
    input: {
      args: { namespaceId: "n" },
      body: { cardIds: ["member", "new-member", "stored", "destination"], layerId: "target-layer" },
    },
  },
  {
    kind: "cards.setPartition",
    input: {
      args: { namespaceId: "n" },
      body: { cardIds: ["new-member", "stored", "member"], partitionId: "target-partition" },
    },
  },
  {
    kind: "cards.setStacking",
    input: {
      args: { namespaceId: "n" },
      body: { cardIds: ["member", "new-member", "stored"], direction: "front" },
    },
  },
] as const;
type Case = { kind: (typeof cases)[number]["kind"]; input: unknown };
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
  await beforeCapture?.(source);
  const history = captured ? await installCapturePrototype(source) : undefined,
    allocate = vi.fn(() => {
      throw Error("Unexpected entity allocation");
    }),
    now = vi.fn(() => {
      throw Error("Card placement writes must not allocate clocks");
    });
  const persistence = (run = "card-placement"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(run);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CardPlacementActionRecording => ({
    id: "card-placement-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const options = (test: Case) => ({
    db,
    context: value,
    ...test,
    recording: captured ? recording() : undefined,
  });
  const run = (test: Case) => prepareCardPlacementAction(options(test))();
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
  return { db, source, history, allocate, now, persistence, recording, options, run, local, state };
}
it.each(cases)(
  "records one $kind root with exact retained card fields and local authorities",
  async (test) => {
    const f = await fixture(),
      before = await f.state(),
      { group, result } = await f.run(test),
      after = await f.state();
    expect(group.invocation).toEqual({
      id: "card-placement-root",
      kind: test.kind,
      contractVersion: 3,
      input: test.input,
    });
    expect(group.executions).toHaveLength(1);
    expect(group.result).toEqual(result);
    expect(group.generated).toEqual({});
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    expect(after.local).toEqual(before.local);
    const selected = ["member", "new-member", "stored"];
    expect(after.rows).toEqual(
      before.rows.map((row) => {
        if (row.table !== "card" || !selected.includes(String(row.row.id[1]))) return row;
        const id = String(row.row.id[1]);
        if (test.kind === "cards.updatePositions") {
          const positions = { member: [401, 9000], "new-member": [12000, 0], stored: [100, 201] };
          const [x, y] = positions[id as keyof typeof positions];
          return {
            ...row,
            row: { ...row.row, pos_x: ["integer", String(x)], pos_y: ["integer", String(y)] },
          };
        }
        if (test.kind === "cards.setPartition")
          return { ...row, row: { ...row.row, partition_id: ["text", "target-partition"] } };
        const z =
          test.kind === "cards.setLayer"
            ? { member: 13, "new-member": 11, stored: 12 }
            : { member: 10, "new-member": 8, stored: 9 };
        return {
          ...row,
          row: {
            ...row.row,
            z_index: ["integer", String(z[id as keyof typeof z])],
            ...(test.kind === "cards.setLayer" ? { layer_id: ["text", "target-layer"] } : {}),
          },
        };
      }),
    );
    if (test.kind === "cards.setLayer" || test.kind === "cards.setStacking") {
      const stacking =
        test.kind === "cards.setLayer"
          ? [
              { cardId: "new-member", zIndex: 11 },
              { cardId: "stored", zIndex: 12 },
              { cardId: "member", zIndex: 13 },
            ]
          : [
              { cardId: "stored", zIndex: 9 },
              { cardId: "member", zIndex: 10 },
              { cardId: "new-member", zIndex: 8 },
            ];
      expect(result).toEqual({ ok: true, stacking: expect.arrayContaining(stacking) });
      expect((result as { stacking: unknown[] }).stacking).toHaveLength(stacking.length);
    } else expect(result).toEqual({ ok: true });
    await f.history!.verify();
  },
);
it.each(cases)(
  "replays $kind by full IDs without changing destination local metadata",
  async (test) => {
    const origin = await fixture(),
      { group } = await origin.run(test),
      target = await fixture(),
      local = await target.local();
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
    expect(await target.local()).toEqual(local);
    expect(target.allocate).not.toHaveBeenCalled();
    expect(target.now).not.toHaveBeenCalled();
    await target.history!.verify();
  },
);
it("replays original positions with destination canvas limits", async () => {
  const origin = await fixture(),
    { group } = await origin.run(cases[0]),
    target = await fixture(),
    context = createServiceContext({ canvasWidth: 5600, canvasHeight: 4000 });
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
  expect(replay.invocation.input).toEqual(cases[0].input);
  expect(
    (await target.db.values(sql`SELECT pos_x,pos_y FROM card WHERE id='new-member'`)).map((row) => [
      row[0],
      row[1],
    ]),
  ).toEqual([[5600, 0]]);
  expect(
    (await target.db.values(sql`SELECT pos_x,pos_y FROM card WHERE id='member'`)).map((row) => [
      row[0],
      row[1],
    ]),
  ).toEqual([[401, 4000]]);
  await target.history!.verify();
});
it("preserves relative stacking within each layer when sending cards to the back", async () => {
  const f = await fixture(true, async (db) => {
      await db.run(sql`UPDATE card SET z_index=1 WHERE id IN ('base-card','second-card')`);
    }),
    before = await f.state();
  const { result } = await f.run({
    kind: "cards.setStacking",
    input: {
      args: { namespaceId: "n" },
      body: { cardIds: ["member", "new-member", "stored"], direction: "back" },
    },
  });
  expect(result).toEqual({
    ok: true,
    stacking: expect.arrayContaining([
      { cardId: "stored", zIndex: -2 },
      { cardId: "member", zIndex: -1 },
      { cardId: "new-member", zIndex: -1 },
    ]),
  });
  expect((await f.state()).rows).toEqual(
    before.rows.map((row) =>
      row.table === "card" && ["member", "new-member", "stored"].includes(String(row.row.id[1]))
        ? {
            ...row,
            row: { ...row.row, z_index: ["integer", row.row.id[1] === "stored" ? "-2" : "-1"] },
          }
        : row,
    ),
  );
  await f.history!.verify();
});
it("uses stable card IDs to break stacking ties when assigning a layer", async () => {
  const f = await fixture(true, async (db) => {
    await db.run(sql`UPDATE card SET z_index=4 WHERE id='new-member'`);
  });
  const { result } = await f.run({
    kind: "cards.setLayer",
    input: {
      args: { namespaceId: "n" },
      body: { cardIds: ["new-member", "member"], layerId: "target-layer" },
    },
  });
  expect(result).toEqual({
    ok: true,
    stacking: [
      { cardId: "member", zIndex: 11 },
      { cardId: "new-member", zIndex: 12 },
    ],
  });
  await f.history!.verify();
});
it.each(cases)(
  "owns $kind routing, nested inputs, limits and hooks before execution",
  async (test) => {
    const f = await fixture(),
      other = await fixture(false),
      beforeOther = await other.state(),
      recording = f.recording(),
      input = structuredClone(test.input) as unknown as {
        args: { namespaceId: string };
        body: {
          cardIds?: string[];
          positions?: { cardId: string; posX: number; posY: number }[];
          layerId?: string;
          partitionId?: string;
          direction?: string;
        };
      },
      context = { ...value },
      options = { ...f.options(test), input, context, recording },
      execute = prepareCardPlacementAction(options);
    Object.assign(options, { db: other.db, kind: "cards.updatePositions", recording: undefined });
    input.args.namespaceId = "other";
    if (input.body.cardIds) {
      input.body.cardIds.reverse();
      input.body.cardIds[0] = "foreign";
    }
    if (input.body.positions) {
      input.body.positions.reverse();
      input.body.positions[0].cardId = "foreign";
      input.body.positions[0].posX = 20;
    }
    input.body.layerId = "foreign-layer";
    input.body.partitionId = "op";
    input.body.direction = "back";
    context.canvasWidth = 5600;
    context.canvasHeight = 4000;
    Object.assign(recording.persistence, {
      enter: async () => {
        throw Error("Changed enter");
      },
      complete: async () => {
        throw Error("Changed complete");
      },
    });
    const { group } = await execute();
    expect(group.invocation.input).toEqual(test.input);
    if (test.kind === "cards.updatePositions")
      expect((await f.db.values(sql`SELECT pos_x FROM card WHERE id='new-member'`))[0][0]).toBe(
        12000,
      );
    expect(await other.state()).toEqual(beforeOther);
    await f.history!.verify();
  },
);
it("reads caller-controlled kind, routing, input and context once", async () => {
  const f = await fixture(),
    options = f.options(cases[0]),
    reads = {
      db: vi.fn().mockReturnValueOnce(f.db).mockReturnValue(undefined),
      kind: vi.fn().mockReturnValueOnce("cards.updatePositions").mockReturnValue("cards.remove"),
      input: vi.fn().mockReturnValueOnce(cases[0].input).mockReturnValue({}),
      context: vi.fn().mockReturnValueOnce(value).mockReturnValue(undefined),
      recording: vi.fn().mockReturnValueOnce(options.recording).mockReturnValue(undefined),
    };
  Object.defineProperties(
    options,
    Object.fromEntries(Object.entries(reads).map(([key, get]) => [key, { get }])),
  );
  expect((await prepareCardPlacementAction(options)()).group.invocation.kind).toBe(
    "cards.updatePositions",
  );
  for (const get of Object.values(reads)) expect(get).toHaveBeenCalledTimes(1);
  await f.history!.verify();
});
it.each(cases)("uses a UUIDv7 root without installing history for ordinary $kind", async (test) => {
  const f = await fixture(false),
    { group } = await f.run(test);
  expect(group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(group.generated).toEqual({});
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
it.each(["enter", "leave", "complete"] as const)(
  "requires complete recording (%s)",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      options = f.options(cases[0]);
    Object.assign(options.recording!.persistence, { [hook]: undefined });
    expect(() => prepareCardPlacementAction(options)).toThrow(
      "Card recording requires enter, leave and complete hooks",
    );
    expect(await f.state()).toEqual(before);
  },
);
it.each(cases)("refuses guarded $kind without capture hooks", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    prepareCardPlacementAction({ ...f.options(test), recording: undefined })(),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(cases)("rolls back SQL failure in $kind and retries with fresh bindings", async (test) => {
  const f = await fixture();
  await f.db.run(
    sql`CREATE TRIGGER refuse_card BEFORE UPDATE ON card WHEN OLD.id='member' BEGIN SELECT RAISE(ABORT,'Refused card'); END`,
  );
  const before = await f.state();
  await expect(f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  await f.db.run(sql`DROP TRIGGER refuse_card`);
  await f.run(test);
  await f.history!.verify();
});
it.each(cases.flatMap((test) => ["publication", "commit"].map((stage) => ({ test, stage }))))(
  "rolls back $stage failure in $test.kind including local work",
  async ({ test, stage }) => {
    const f = await fixture(),
      recording = f.recording(),
      complete = recording.persistence.complete;
    if (stage === "commit") {
      await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    Object.assign(recording.persistence, {
      complete: async (...args: Parameters<typeof complete>) => {
        await complete(...args);
        await args[0].run(sql`UPDATE taskspace_local SET path='changed'`);
        if (stage === "publication") throw Error("Publication refused");
        await args[0].run(sql`INSERT INTO deferred_child VALUES('missing')`);
      },
    });
    const before = await f.state();
    await expect(prepareCardPlacementAction({ ...f.options(test), recording })()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.run(test);
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture error identity",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      original = recording.persistence[hook],
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    Object.assign(recording.persistence, {
      [hook]: async (...args: never[]) => {
        await (original as (...args: never[]) => Promise<void>)(...args);
        throw failure;
      },
    });
    await expect(prepareCardPlacementAction({ ...f.options(cases[0]), recording })()).rejects.toBe(
      failure,
    );
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  {
    kind: "cards.setLayer",
    input: {
      args: { namespaceId: "n" },
      body: { cardIds: ["destination"], layerId: "target-layer" },
    },
  },
  {
    kind: "cards.setStacking",
    input: { args: { namespaceId: "n" }, body: { cardIds: ["destination"], direction: "front" } },
  },
] as const)("records a no-effect $kind execution", async (test) => {
  const f = await fixture(),
    before = await f.state(),
    { group, result } = await f.run(test);
  expect(group.executions).toHaveLength(1);
  expect(result).toEqual({ ok: true, stacking: [] });
  expect((await f.state()).rows).toEqual(before.rows);
  expect(await f.history!.effects("card-placement")).toEqual([]);
  await f.history!.verify();
});
it.each([
  {
    kind: "cards.updatePositions",
    input: {
      args: { namespaceId: "n" },
      body: { positions: [{ cardId: "member", posX: 50, posY: 60 }] },
    },
  },
  {
    kind: "cards.setPartition",
    input: { args: { namespaceId: "n" }, body: { cardIds: ["member"], partitionId: "p" } },
  },
] as const)("retains no-change SQL effects for $kind", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await f.run(test);
  expect((await f.state()).rows).toEqual(before.rows);
  const effects = await f.history!.effects("card-placement");
  expect(effects.length).toBeGreaterThan(0);
  expect(
    effects.every((effect) => JSON.stringify(effect.before) === JSON.stringify(effect.after)),
  ).toBe(true);
  await f.history!.verify();
});
const invalid = cases.flatMap((test) => {
  const body = structuredClone(test.input.body) as Record<string, unknown>,
    positions = test.kind === "cards.updatePositions";
  return [
    { kind: test.kind, input: { args: { namespaceId: "other" }, body } },
    {
      kind: test.kind,
      input: {
        args: { namespaceId: "n" },
        body: {
          ...body,
          ...(positions
            ? { positions: [{ cardId: "foreign", posX: 1, posY: 2 }] }
            : { cardIds: ["member", "foreign"] }),
        },
      },
    },
    {
      kind: test.kind,
      input: {
        args: { namespaceId: "n" },
        body: {
          ...body,
          ...(positions
            ? {
                positions: [
                  { cardId: "member", posX: 1, posY: 2 },
                  { cardId: "member", posX: 3, posY: 4 },
                ],
              }
            : { cardIds: ["member", "member"] }),
        },
      },
    },
    {
      kind: test.kind,
      input: {
        args: { namespaceId: "n" },
        body: { ...body, ...(positions ? { positions: [] } : { cardIds: [] }) },
      },
    },
    {
      kind: test.kind,
      input: {
        args: { namespaceId: "n" },
        body: {
          ...body,
          ...(positions
            ? {
                positions: Array.from({ length: BATCH_MAX + 1 }, (_, i) => ({
                  cardId: `card-${i}`,
                  posX: 1,
                  posY: 2,
                })),
              }
            : { cardIds: Array.from({ length: BATCH_MAX + 1 }, (_, i) => `card-${i}`) }),
        },
      },
    },
  ];
});
it.each(invalid)("refuses invalid $kind input %# without publishing changes", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each([
  {
    kind: "cards.setLayer",
    input: { args: { namespaceId: "n" }, body: { cardIds: ["member"], layerId: "foreign-layer" } },
  },
  {
    kind: "cards.setPartition",
    input: { args: { namespaceId: "n" }, body: { cardIds: ["member"], partitionId: "op" } },
  },
  {
    kind: "cards.setStacking",
    input: { args: { namespaceId: "n" }, body: { cardIds: ["member"], direction: "sideways" } },
  },
  {
    kind: "cards.updatePositions",
    input: {
      args: { namespaceId: "n" },
      body: { positions: [{ cardId: "member", posX: "12", posY: 2 }] },
    },
  },
  {
    kind: "cards.updatePositions",
    input: { args: { namespaceId: "n" }, body: { positions: [{ cardId: "member", posX: 1 }] } },
  },
] as const)("retains $kind validation %#", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("rejects getters and undeclared card methods before entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    get = vi.fn(() => []),
    input = { args: { namespaceId: "n" }, body: {} };
  Object.defineProperty(input.body, "positions", { enumerable: true, get });
  expect(() => prepareCardPlacementAction({ ...f.options(cases[0]), input })).toThrow(
    ValidationError,
  );
  expect(get).not.toHaveBeenCalled();
  expect(() =>
    prepareCardPlacementAction({ ...f.options(cases[0]), kind: "cards.remove" as never }),
  ).toThrow("Invalid card placement action kind");
  expect(await f.state()).toEqual(before);
});
it.each(cases)("routes application $kind through captured execution", async (test) => {
  const f = await fixture(),
    recording = f.recording();
  switch (test.kind) {
    case "cards.updatePositions":
      await service.updatePositions(f.db, value, "n", test.input.body, recording);
      break;
    case "cards.setLayer":
      await service.setLayer(f.db, value, "n", test.input.body, recording);
      break;
    case "cards.setPartition":
      await service.setPartition(f.db, value, "n", test.input.body, recording);
      break;
    case "cards.setStacking":
      await service.setStacking(f.db, value, "n", test.input.body, recording);
      break;
  }
  expect(await f.history!.runs()).toHaveLength(1);
  await f.history!.verify();
});
it("resolves layer replay stacking against the current destination rows", async () => {
  const origin = await fixture(),
    { group } = await origin.run(cases[1]),
    target = await fixture(true, async (db) => {
      await db.run(sql`UPDATE card SET z_index=30 WHERE id='destination'`);
    });
  const replay = await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: 39,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect(replay.result).toEqual({
    ok: true,
    stacking: [
      { cardId: "new-member", zIndex: 31 },
      { cardId: "stored", zIndex: 32 },
      { cardId: "member", zIndex: 33 },
    ],
  });
  expect(replay.invocation.input).toEqual(cases[1].input);
  await target.history!.verify();
});
it.each(["cards.updatePositions", "cards.setLayer", "cards.setStacking"] as const)(
  "rolls back earlier SQL batches in %s and retries",
  async (kind) => {
    const ids = Array.from({ length: 700 }, (_, i) => `bulk-${String(i).padStart(4, "0")}`);
    const f = await fixture(true, async (db) => {
      for (let start = 0; start < ids.length; start += 100) {
        const rows = ids
          .slice(start, start + 100)
          .map((id) => sql`(${id},'p','layer','Bulk',1,9007199254740993,9223372036854775807)`);
        await db.run(
          sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,created_at,updated_at) VALUES ${sql.join(rows, sql`,`)}`,
        );
      }
    });
    const input = {
      args: { namespaceId: "n" },
      body:
        kind === "cards.updatePositions"
          ? { positions: ids.map((cardId) => ({ cardId, posX: 10, posY: 20 })) }
          : kind === "cards.setLayer"
            ? { cardIds: ids, layerId: "target-layer" }
            : { cardIds: ids, direction: "front" },
    };
    await f.db.run(
      sql`CREATE TRIGGER refuse_later_batch BEFORE UPDATE ON card WHEN OLD.id='bulk-0699' BEGIN SELECT RAISE(ABORT,'Refused later batch'); END`,
    );
    const before = await f.state();
    await expect(f.run({ kind, input })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    await f.db.run(sql`DROP TRIGGER refuse_later_batch`);
    await f.run({ kind, input });
    expect(
      (await f.history!.effects("card-placement")).filter((effect) => effect.after !== null),
    ).toHaveLength(ids.length);
    await f.history!.verify();
  },
  30_000,
);
