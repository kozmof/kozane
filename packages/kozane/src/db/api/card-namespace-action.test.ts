import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { BATCH_MAX, ValidationError } from "@kozane/core";
import {
  actionBindingPath,
  createActionBindings,
  createServiceActionRegistryV8,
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
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { prepareCardPlacementAction } from "../card-placement-actions.js";
import * as service from "../../services/cards.js";

const sourceId = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const cards = [
  "ffffffff-ffff-4fff-8fff-ffffffffffff",
  "99999999-9999-4999-8999-999999999999",
  "88888888-8888-4888-8888-888888888888",
  "77777777-7777-4777-8777-777777777777",
];
const value = createServiceContext(),
  input = {
    args: { namespaceId: sourceId },
    body: { cardIds: cards.slice(0, 3), targetNamespaceId: targetId },
  };
afterEach(() => vi.restoreAllMocks());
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
function registry() {
  const recover = async () => {
    throw Error("Unexpected file recovery");
  };
  return createServiceActionRegistryV8({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
}
async function fixture(
  captured = true,
  matching?: "partition" | "layer" | "both",
  beforeCapture?: (db: SourceDB) => Promise<void>,
) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES(${sourceId},'Source',1),(${targetId},'Target',0)`,
  );
  for (const [id, ns, name, def] of [
    ["sp", sourceId, "Inbox", 1],
    ["p1", sourceId, "  Ideas  ", 0],
    ["p2", sourceId, "", 0],
    ["tp", targetId, "Inbox", 1],
  ] as const)
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES(${id},${ns},${name},${def})`,
    );
  for (const [id, ns, name, pos, def] of [
    ["sl", sourceId, "Base", 0, 1],
    ["l1", sourceId, "  Sketch  ", 1, 0],
    ["l2", sourceId, "", 2, 0],
    ["tl", targetId, "Base", 0, 1],
  ] as const)
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES(${id},${ns},${name},${pos},${def})`,
    );
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray',${sourceId},'Tray')`);
  for (const [id, ns] of [
    ["attached", sourceId],
    ["unplaced", null],
    ["destination", targetId],
  ] as const)
    await db.run(
      sql`INSERT INTO taskspace(id,namespace_id,name,created_at,updated_at) VALUES(${id},${ns},${id},9007199254740993,9223372036854775807)`,
    );
  for (const [index, id] of cards.entries())
    await db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at)
      VALUES(${id},${index === 0 ? "p1" : index === 1 ? "p2" : index === 2 ? "sp" : "tp"},${index === 0 ? "l1" : index === 1 ? "l2" : index === 2 ? "sl" : "tl"},'Card',${index === 3 ? 7 : 4 - index},${index === 0 ? "tray" : null},${index === 0 ? 0 : null},${index === 0 ? "attached" : index === 1 ? "unplaced" : index === 2 ? "destination" : null},${50 + index},${60 + index},9007199254740993,9223372036854775807)`);
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair',${cards[0]}),('pair',${cards[1]})`);
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Scope')`);
  await db.run(sql`INSERT INTO scope_rel VALUES('scope',${cards[0]})`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  if (matching === "partition" || matching === "both")
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name) VALUES('existing-p',${targetId},'')`,
    );
  if (matching === "layer" || matching === "both")
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position) VALUES('existing-l',${targetId},'',2)`,
    );
  await db.run(sql`UPDATE card SET width=220 WHERE id=${cards[1]}`);
  await db.run(
    sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame','scope',${sourceId},1,2,300,400),('target-frame','scope',${targetId},3,4,500,600)`,
  );
  await db.run(
    sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES('warp',${sourceId},1,2),('target-warp',${targetId},3,4)`,
  );
  await beforeCapture?.(source);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const allocate = vi.fn((index: number) => `move-entity-${index}`),
    now = vi.fn(() => {
      throw Error("Namespace moves must not allocate clocks");
    });
  const persistence = (id = "move-replay") => history!.persistence(id);
  const portable = () => {
    let next = 0;
    return runActionGroup({
      db,
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: { id: "portable-move-root", kind: "cards.move", contractVersion: 8, input },
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(next++), now }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence("portable-move-set"),
    });
  };
  const options = (request: unknown = input) => ({
    db,
    context: value,
    kind: "cards.move" as const,
    input: request,
  });
  const run = (request: unknown = input) => prepareCardPlacementAction(options(request))();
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
  return { db, source, history, allocate, now, persistence, portable, options, run, local, state };
}
it.each([undefined, "partition", "layer", "both"] as const)(
  "records exact name remapping, storage release and retained rows with matching %s",
  async (matching) => {
    const f = await fixture(true, matching),
      before = await f.state(),
      { group, result } = await f.run(),
      after = await f.state();
    expect(group.invocation).toEqual({
      id: expect.any(String),
      kind: "cards.move",
      contractVersion: 8,
      input,
    });
    expect(group.executions).toHaveLength(1);
    expect(result).toEqual({ ok: true });
    const existingP = matching === "partition" || matching === "both",
      existingL = matching === "layer" || matching === "both",
      pCount = existingP ? 1 : 2,
      lCount = existingL ? 1 : 2,
      created = Object.values(group.generated).map((binding) => {
        expect(binding.type).toBe("entity-id");
        return String(binding.value);
      });
    expect(created).toHaveLength(pCount + lCount);
    expect(new Set(created).size).toBe(created.length);
    expect(Object.values(group.generated)).toEqual(
      created.map((value) => ({ type: "entity-id", value })),
    );
    expect(f.allocate).not.toHaveBeenCalled();
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    expect(f.now).not.toHaveBeenCalled();
    const partitionIds = [
        existingP ? created[0] : created[1],
        existingP ? "existing-p" : created[0],
        "tp",
      ],
      layerIds = [created[pCount + lCount - 1], existingL ? "existing-l" : created[pCount], "tl"];
    expect(after.rows.filter((row) => !created.includes(String(row.row.id?.[1])))).toEqual(
      before.rows
        .filter((row) => !["glue", "glue_rel"].includes(row.table))
        .map((row) => {
          const index =
            row.table === "card" ? cards.slice(0, 3).indexOf(String(row.row.id[1])) : -1;
          return index === -1
            ? row
            : {
                ...row,
                row: {
                  ...row.row,
                  partition_id: ["text", partitionIds[index]],
                  layer_id: ["text", layerIds[index]],
                  z_index: ["integer", index === 2 ? "8" : "1"],
                  inventory_id: ["null"],
                  inventory_slot: ["null"],
                  ...(index === 0 ? { taskspace_id: ["null"] } : {}),
                },
              };
        }),
    );
    expect(after.rows.length).toBe(before.rows.length - 3 + created.length);
    for (const [index, id] of partitionIds.slice(0, 2).entries())
      expect(
        (
          await f.db.values(sql`SELECT namespace_id,name,is_default FROM partition WHERE id=${id}`)
        ).map((row) => [row[0], row[1], row[2]]),
      ).toEqual([[targetId, index === 0 ? "  Ideas  " : "", 0]]);
    for (const [index, id] of layerIds.slice(0, 2).entries())
      expect(
        (
          await f.db.values(
            sql`SELECT namespace_id,name,is_default,position FROM layer WHERE id=${id}`,
          )
        ).map((row) => [row[0], row[1], row[2], row[3]]),
      ).toEqual([
        [
          targetId,
          index === 0 ? "  Sketch  " : "",
          0,
          existingL ? (index === 0 ? 3 : 2) : index === 0 ? 2 : 1,
        ],
      ]);
    const paths = Object.keys(group.generated).map(
      (path) => JSON.parse(JSON.parse(path).at(-1)) as string[],
    );
    for (const [table, exists, names] of [
      ["partition", existingP, ["  Ideas  ", ""]],
      ["layer", existingL, ["  Sketch  ", ""]],
    ] as const)
      expect(
        paths
          .filter((path) => path[1] === table)
          .map((path) => JSON.stringify(path))
          .sort(),
      ).toEqual(
        (exists ? names.slice(0, 1) : names)
          .map((name) => ["entity", table, "move", targetId, JSON.stringify(name)])
          .map((path) => JSON.stringify(path))
          .sort(),
      );
    expect(after.local).toEqual(before.local);
    await f.history!.verify();
  },
);
it.each([undefined, "partition", "layer", "both"] as const)(
  "replays matching %s with stable IDs after reversed reads",
  async (matching) => {
    const origin = await fixture(true, matching),
      { group } = await origin.run(),
      target = await fixture(true, matching),
      local = await target.local();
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
    expect(await target.local()).toEqual(local);
    expect(target.allocate).not.toHaveBeenCalled();
    expect(target.now).not.toHaveBeenCalled();
    await target.history!.verify();
  },
);
it("records destination and name bindings even when only one name is missing", async () => {
  const f = await fixture(),
    { group } = await f.run({
      args: { namespaceId: sourceId },
      body: { cardIds: [cards[0]], targetNamespaceId: targetId },
    });
  expect(Object.keys(group.generated).map((path) => JSON.parse(path).at(-1))).toEqual([
    actionBindingPath("entity", "partition", "move", targetId, JSON.stringify("  Ideas  ")),
    actionBindingPath("entity", "layer", "move", targetId, JSON.stringify("  Sketch  ")),
  ]);
  expect(Object.values(group.generated)).toHaveLength(2);
  expect(Object.values(group.generated).every((binding) => binding.type === "entity-id")).toBe(
    true,
  );
  await f.history!.verify();
});
it("reuses matching default names without allocating entities", async () => {
  const f = await fixture(),
    { group } = await f.run({
      args: { namespaceId: sourceId },
      body: { cardIds: [cards[2]], targetNamespaceId: targetId },
    });
  expect(group.generated).toEqual({});
  expect(f.allocate).not.toHaveBeenCalled();
  expect(
    (
      await f.db.values(
        sql`SELECT partition_id,layer_id,z_index,taskspace_id FROM card WHERE id=${cards[2]}`,
      )
    ).map((row) => [row[0], row[1], row[2], row[3]]),
  ).toEqual([["tp", "tl", 8, "destination"]]);
  await f.history!.verify();
});
it("refuses replay when a changed source name requires an unrecorded allocation path", async () => {
  const origin = await fixture(),
    { group } = await origin.run(),
    target = await fixture(true, "both", (db) =>
      db.run(sql`UPDATE layer SET name='Unrecorded' WHERE id='l1'`).then(() => {}),
    ),
    before = await target.state();
  await expect(
    withActionReplayTransaction(target.db, (session) =>
      session.replay({
        schemaVersion: migrations.at(-1)!.idx,
        registry: registry(),
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...target.persistence("replay"),
      }),
    ),
  ).rejects.toThrow("Unbound replay allocation");
  expect(await target.state()).toEqual(before);
  await target.run();
  await target.history!.verify();
});
it("restacks replay against current destination bounds", async () => {
  const origin = await fixture(),
    { group } = await origin.run(),
    target = await fixture(true, undefined, async (db) => {
      await db.run(sql`UPDATE card SET z_index=30 WHERE id=${cards[3]}`);
    });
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
  expect((await target.db.values(sql`SELECT z_index FROM card WHERE id=${cards[2]}`))[0][0]).toBe(
    31,
  );
  await target.history!.verify();
});
it("keeps surviving groups and dissolves orphan memberships after the move", async () => {
  const f = await fixture(true, undefined, async (db) => {
      await db.run(sql`DELETE FROM glue_rel`);
      await db.run(sql`DELETE FROM glue`);
      await db.run(
        sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('stay-a','sp','sl','A',9007199254740993,9223372036854775807),('stay-b','sp','sl','B',9007199254740993,9223372036854775807)`,
      );
      await db.run(sql`INSERT INTO glue VALUES('orphan'),('surviving')`);
      await db.run(
        sql`INSERT INTO glue_rel VALUES('orphan',${cards[0]}),('orphan','stay-a'),('surviving',${cards[1]}),('surviving','stay-b'),('surviving',${cards[3]})`,
      );
    }),
    before = await f.state();
  await f.run();
  expect((await f.db.values(sql`SELECT id FROM glue`)).map((row) => row[0])).toEqual(["surviving"]);
  expect(
    (await f.db.values(sql`SELECT card_id FROM glue_rel ORDER BY card_id`)).map((row) => row[0]),
  ).toEqual([cards[3], "stay-b"]);
  expect(
    (await f.state()).rows.filter(
      (row) =>
        row.table === "card" && ["stay-a", "stay-b", cards[3]].includes(String(row.row.id[1])),
    ),
  ).toEqual(
    before.rows.filter(
      (row) =>
        row.table === "card" && ["stay-a", "stay-b", cards[3]].includes(String(row.row.id[1])),
    ),
  );
  await f.history!.verify();
});
it("owns database routing, original arrays and context before execution", async () => {
  const f = await fixture(),
    other = await fixture(false),
    otherBefore = await other.state(),
    request = structuredClone(input),
    context = { ...value },
    options = { ...f.options(request), context },
    execute = prepareCardPlacementAction(options);
  Object.assign(options, { db: other.db, kind: "cards.remove" });
  request.args.namespaceId = targetId;
  request.body.targetNamespaceId = sourceId;
  request.body.cardIds.reverse();
  request.body.cardIds[0] = cards[3];
  context.contentMax = 0;
  expect((await execute()).group.invocation).toEqual({
    id: expect.any(String),
    kind: "cards.move",
    contractVersion: 8,
    input,
  });
  expect(await other.state()).toEqual(otherBefore);
  await f.history!.verify();
});
it("reads caller-controlled options once", async () => {
  const f = await fixture(),
    options = f.options(),
    reads = {
      db: vi.fn().mockReturnValueOnce(f.db).mockReturnValue(undefined),
      kind: vi.fn().mockReturnValueOnce("cards.move").mockReturnValue("cards.remove"),
      input: vi.fn().mockReturnValueOnce(input).mockReturnValue({}),
      context: vi.fn().mockReturnValueOnce(value).mockReturnValue(undefined),
    };
  Object.defineProperties(
    options,
    Object.fromEntries(Object.entries(reads).map(([key, get]) => [key, { get }])),
  );
  await prepareCardPlacementAction(options)();
  for (const get of Object.values(reads)) expect(get).toHaveBeenCalledTimes(1);
  await f.history!.verify();
});
it("uses distinct UUIDv7 root and entity identities with mandatory capture", async () => {
  const f = await fixture(),
    { group } = await f.run(),
    ids = [group.invocation.id, ...Object.values(group.generated).map((binding) => binding.value)];
  expect(ids).toHaveLength(5);
  expect(new Set(ids).size).toBe(5);
  for (const id of ids)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it("refuses moves without a host before changing rows", async () => {
  const f = await fixture(false),
    before = await f.state();
  await expect(f.run()).rejects.toThrow("Managed service writes require an enrolled action host");
  expect(await f.state()).toEqual(before);
});
it("ignores the removed recording option and uses host capture", async () => {
  const f = await fixture(),
    options = f.options(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  Object.defineProperty(options, "recording", { get: getter });
  const { group } = await prepareCardPlacementAction(options)();
  expect(getter).not.toHaveBeenCalled();
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it.each([0, 1, 2, 3])(
  "rolls back allocation failure %s and retries with a fresh provider",
  async (index) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Error("Allocation refused");
    f.allocate.mockImplementation((i) => {
      if (i === index) throw failure;
      return `move-entity-${i}`;
    });
    await expect(f.portable()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
    f.allocate.mockImplementation((i) => `move-entity-${i}`);
    await f.run();
    await f.history!.verify();
  },
);
it.each([
  "CREATE TRIGGER fail_move BEFORE INSERT ON partition BEGIN SELECT RAISE(ABORT,'Refused partition'); END",
  "CREATE TRIGGER fail_move BEFORE INSERT ON layer BEGIN SELECT RAISE(ABORT,'Refused layer'); END",
  "CREATE TRIGGER fail_move BEFORE UPDATE ON card BEGIN SELECT RAISE(ABORT,'Refused card'); END",
  "CREATE TRIGGER fail_move BEFORE DELETE ON glue_rel BEGIN SELECT RAISE(ABORT,'Refused unglue'); END",
  "CREATE TRIGGER fail_move BEFORE UPDATE ON card WHEN NEW.inventory_id IS NULL AND OLD.inventory_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'Refused release'); END",
])("rolls back SQL stage %# including earlier remapping and retries", async (trigger) => {
  const f = await fixture();
  f.history!.after.enter = async (tx) => {
    await tx.run(sql.raw(trigger));
  };
  const before = await f.state();
  await expectSqlRefusal(f.run(), trigger.match(/RAISE\(ABORT,'([^']+)'/)![1]);
  expect(await f.state()).toEqual(before);
  f.history!.after.enter = undefined;
  await f.run();
  await f.history!.verify();
});
it.each(["publication", "commit"])(
  "rolls back %s failure including local work and retries",
  async (stage) => {
    const f = await fixture(),
      options = f.options();
    if (stage === "publication")
      f.history!.publication.run = async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed'`);
        throw Error("Publication refused");
      };
    else {
      options.db = createDatabaseAdapter(Object.create(f.db), {
        read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
        write: (operation) =>
          withTx(f.db, async (tx) => {
            await operation(tx);
            await tx.run(sql`UPDATE taskspace_local SET path='changed'`);
            throw Error("Commit refused");
          }),
      });
      bindCapturedServiceFixture(options.db);
    }
    const before = await f.state();
    await expect(prepareCardPlacementAction(options)()).rejects.toThrow(
      stage === "publication" ? "Publication refused" : "Commit refused",
    );
    expect(await f.state()).toEqual(before);
    f.history!.publication.run = undefined;
    await f.run();
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(prepareCardPlacementAction(f.options())()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  {
    args: { namespaceId: sourceId },
    body: { cardIds: cards.slice(0, 3), targetNamespaceId: "missing" },
  },
  {
    args: { namespaceId: sourceId },
    body: { cardIds: cards.slice(0, 3), targetNamespaceId: sourceId },
  },
  {
    args: { namespaceId: targetId },
    body: { cardIds: cards.slice(0, 3), targetNamespaceId: sourceId },
  },
  {
    args: { namespaceId: sourceId },
    body: { cardIds: [cards[0], cards[3]], targetNamespaceId: targetId },
  },
  {
    args: { namespaceId: sourceId },
    body: { cardIds: [cards[0], cards[0]], targetNamespaceId: targetId },
  },
  { args: { namespaceId: sourceId }, body: { cardIds: [], targetNamespaceId: targetId } },
  {
    args: { namespaceId: sourceId },
    body: {
      cardIds: Array.from({ length: BATCH_MAX + 1 }, (_, i) => `card-${i}`),
      targetNamespaceId: targetId,
    },
  },
  { args: { namespaceId: sourceId }, body: { cardIds: ["missing"], targetNamespaceId: targetId } },
  { args: { namespaceId: sourceId }, body: { cardIds: [cards[0]] } },
  { args: { namespaceId: sourceId }, body: { targetNamespaceId: targetId } },
])("refuses invalid move %# without publishing changes", async (request) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run(request)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("rejects getter-bearing selections before action entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    get = vi.fn(() => cards.slice(0, 3)),
    request = { args: { namespaceId: sourceId }, body: { targetNamespaceId: targetId } };
  Object.defineProperty(request.body, "cardIds", { enumerable: true, get });
  expect(() => prepareCardPlacementAction({ ...f.options(), input: request })).toThrow(
    ValidationError,
  );
  expect(get).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it("routes the application adapter through one captured root", async () => {
  const f = await fixture();
  expect(await service.move(f.db, value, sourceId, input.body)).toEqual({
    ok: true,
  });
  expect(f.history!.groups).toHaveLength(1);
  await f.history!.verify();
});
it("rolls back remapping and earlier layer batches after a later batch refusal", async () => {
  const ids = Array.from({ length: 700 }, (_, i) => `bulk-${String(i).padStart(4, "0")}`),
    f = await fixture(true, undefined, async (db) => {
      for (let start = 0; start < ids.length; start += 100) {
        const rows = ids
          .slice(start, start + 100)
          .map((id) => sql`(${id},'sp','sl','Bulk',1,9007199254740993,9223372036854775807)`);
        await db.run(
          sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,created_at,updated_at) VALUES ${sql.join(rows, sql`,`)}`,
        );
      }
    });
  f.history!.after.enter = async (tx) => {
    await tx.run(
      sql`CREATE TRIGGER refuse_batch BEFORE UPDATE ON card WHEN OLD.id='bulk-0699' AND NEW.layer_id='tl' BEGIN SELECT RAISE(ABORT,'Refused later batch'); END`,
    );
  };
  const before = await f.state(),
    request = {
      args: { namespaceId: sourceId },
      body: { cardIds: ids, targetNamespaceId: targetId },
    };
  await expectSqlRefusal(f.run(request), "Refused later batch");
  expect(await f.state()).toEqual(before);
  f.history!.after.enter = undefined;
  expect((await f.run(request)).group.generated).toEqual({});
  await f.history!.verify();
}, 30_000);
