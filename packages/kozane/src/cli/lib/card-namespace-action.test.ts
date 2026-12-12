import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { BATCH_MAX, ValidationError } from "@kozane/core";
import {
  actionBindingPath,
  createActionBindings,
  composeActionsV8,
  createServiceActionRegistryV8 as createPublicServiceActionRegistryV8,
  runActionGroup,
  withActionReplayTransaction,
  type ActionBindingMap,
  type CompositionPersistence,
  type CompositionAccessV8,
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
import {
  createServiceActionRegistryV1,
  createServiceActionRegistryV2,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  createServiceActionRegistryV6,
  createServiceActionRegistryV7,
  createServiceActionRegistryV8,
} from "../../../../core/src/actions/service-registry.js";
import { moveCardsWithActions } from "./card-namespace-action.js";
import { prepareCliReferenceActionV8, type CliActionRecording } from "./reference-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const sourceId = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const cards = [
  "ffffffff-ffff-4fff-8fff-ffffffffffff",
  "99999999-9999-4999-8999-999999999999",
  "88888888-8888-4888-8888-888888888888",
  "77777777-7777-4777-8777-777777777777",
];
const refs = ["fffffff", "9999999", "8888888"];
const value = createServiceContext();
const recover = async () => {
  throw Error("Unexpected local recovery");
};
const localRecovery = {
  "taskspaces.createFile": { recover },
  "taskspaces.saveFile": { recover },
  "taskspaces.createDirectory": { recover },
  "taskspaces.renameEntry": { recover },
  "taskspaces.removeEntry": { recover },
};
function registry(version: number) {
  return version === 1
    ? createServiceActionRegistryV1({
        ...localRecovery,
        "taskspaces.create": { recover },
        "taskspaces.rename": { recover },
        "taskspaces.remove": { recover },
      })
    : version === 2
      ? createServiceActionRegistryV2(localRecovery)
      : version === 3
        ? createServiceActionRegistryV3(localRecovery)
        : version === 4
          ? createServiceActionRegistryV4(localRecovery)
          : version === 5
            ? createServiceActionRegistryV5(localRecovery)
            : version === 6
              ? createServiceActionRegistryV6(localRecovery)
              : version === 7
                ? createServiceActionRegistryV7(localRecovery)
                : createServiceActionRegistryV8(localRecovery);
}
async function fixture(
  captured = true,
  collisions = false,
  matching?: "partition" | "layer" | "both",
  beforeCapture?: (db: SourceDB) => Promise<unknown>,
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
      sql`INSERT INTO taskspace(id,namespace_id,name,created_at,updated_at) VALUES(${id},${ns},${id},1600000000,1600000001)`,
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
  if (collisions) {
    await db.run(sql`UPDATE namespace SET is_default=CASE WHEN id=${targetId} THEN 1 ELSE 0 END`);
    await db.run(
      sql`INSERT INTO namespace(id,name) VALUES('22222222-0000-4000-8000-2222222fffff','Collision')`,
    );
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('ffffffff-0000-4000-8000-fffffffaaaaa','sp','sl','Collision',1600000000,1600000000)`,
    );
  }
  if (matching === "partition" || matching === "both")
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name) VALUES('existing-p',${targetId},'')`,
    );
  if (matching === "layer" || matching === "both")
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position) VALUES('existing-l',${targetId},'',2)`,
    );
  await beforeCapture?.(source);
  const history = captured ? await installCapturePrototype(source) : undefined;
  let next = 0;
  const allocate = vi.fn(() => `namespace-id-${++next}`),
    now = vi.fn(() => {
      throw Error("Unexpected clock");
    });
  const persistence = (runId = "move"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => ({
    id: "move-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (
    options: { cards?: readonly string[]; target?: string; recording?: CliActionRecording } = {},
  ) =>
    moveCardsWithActions({
      db,
      context: value,
      cards: refs,
      target: "2222222",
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
        sql`SELECT c.id,p.namespace_id,p.name,l.name,c.z_index,c.inventory_id,c.inventory_slot,c.taskspace_id,c.pos_x,c.pos_y,CAST(c.created_at AS TEXT),CAST(c.updated_at AS TEXT),p.id,l.id FROM card c JOIN partition p ON c.partition_id=p.id JOIN layer l ON c.layer_id=l.id ORDER BY c.id`,
      )
    ).map((row) => Array.from({ length: 14 }, (_, index) => row[index]));
  const invoke = (
    version: number,
    selection: string[],
    bindings?: ActionBindingMap,
    target = targetId,
  ) =>
    runActionGroup({
      db,
      registry: registry(version),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: "direct-move",
        kind: "cards.move",
        contractVersion: version,
        input: {
          args: { namespaceId: sourceId },
          body: { cardIds: selection, targetNamespaceId: target },
        },
      },
      bindings: bindings
        ? createActionBindings({ mode: "replay", bindings })
        : createActionBindings({ mode: "record", allocateId: allocate, now }),
      createContext: (actions, db) => ({ actions, db: db as unknown as SourceTx, value }),
      ...(captured ? persistence() : {}),
    });
  return {
    db,
    source,
    history,
    recording,
    persistence,
    run,
    state,
    stored,
    local,
    invoke,
    allocate,
    now,
  };
}

it("records a namespace move with full IDs and exact historical names", async () => {
  const f = await fixture(),
    before = await f.state(),
    stored = await f.stored();
  const result = await f.run();
  expect(result.cardIds).toEqual(cards.slice(0, 3));
  expect(result.namespaceId).toBe(sourceId);
  expect(result.targetNamespaceId).toBe(targetId);
  expect(result.group.invocation).toMatchObject({
    kind: "system.compose",
    contractVersion: 8,
    input: {
      body: {
        children: [
          {
            path: ["move"],
            kind: "cards.move",
            input: {
              args: { namespaceId: sourceId },
              body: { cardIds: cards.slice(0, 3), targetNamespaceId: targetId },
            },
          },
        ],
      },
    },
  });
  const moved = await f.stored();
  for (const id of cards.slice(0, 3)) {
    const previous = stored.find((row) => row[0] === id)!,
      row = moved.find((row) => row[0] === id)!;
    expect(row[1]).toBe(targetId);
    expect(row.slice(2, 4)).toEqual(previous.slice(2, 4));
    expect(row.slice(5, 7)).toEqual([null, null]);
    expect(row[7]).toBe(id === cards[0] ? null : previous[7]);
    expect(row.slice(8, 12)).toEqual(previous.slice(8, 12));
  }
  expect(moved.find((row) => row[0] === cards[2])![4]).toBe(8);
  expect(moved.find((row) => row[0] === cards[3])).toEqual(
    stored.find((row) => row[0] === cards[3]),
  );
  expect(await f.db.values(sql`SELECT * FROM glue`)).toEqual([]);
  expect(await f.db.values(sql`SELECT * FROM glue_rel`)).toEqual([]);
  expect(await f.db.values(sql`SELECT * FROM scope_rel`)).toHaveLength(1);
  expect((await f.state()).local).toEqual(before.local);
  expect(f.allocate).toHaveBeenCalledTimes(5);
  expect(f.now).not.toHaveBeenCalled();
  await f.history!.verify();
});

for (const version of [1, 2, 3, 4, 5, 6, 7]) {
  it(`retains literal legacy single-name binding paths in contract ${version}`, async () => {
    const f = await fixture();
    const oldBindings: ActionBindingMap = Object.fromEntries(
      ["partition", "layer"].map((table) => [
        actionBindingPath(
          "cards.move",
          "root",
          "cards.move",
          "allocation",
          actionBindingPath("entity", table),
        ),
        { type: "entity-id", value: `legacy-${table}` },
      ]),
    );
    const result = await f.invoke(version, [cards[0]], oldBindings);
    expect(result.generated).toEqual(oldBindings);
    const moved = (await f.stored()).find((row) => row[0] === cards[0])!;
    expect(moved.slice(12)).toEqual(["legacy-partition", "legacy-layer"]);
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  });
  it(`records distinct multiple-name allocations and replays them in contract ${version}`, async () => {
    const f = await fixture(),
      original = await f.invoke(version, cards.slice(0, 3));
    expect(Object.values(original.generated)).toHaveLength(4);
    expect(new Set(Object.values(original.generated).map((binding) => binding.value)).size).toBe(4);
    const expected = new Set(
      ["partition", "layer"].flatMap((table) =>
        (table === "partition" ? ["  Ideas  ", ""] : ["  Sketch  ", ""]).map((name) =>
          actionBindingPath("entity", table, "move", JSON.stringify(name)),
        ),
      ),
    );
    expect(new Set(Object.keys(original.generated).map((path) => JSON.parse(path).at(-1)))).toEqual(
      expected,
    );
    const replay = await fixture();
    await replay.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
    await replay.invoke(version, [...cards.slice(0, 3)].reverse(), original.generated);
    const identities = (rows: unknown[][]) => rows.map((row) => [row[0], ...row.slice(12)]);
    expect(identities(await replay.stored())).toEqual(identities(await f.stored()));
    expect((await replay.state()).rows).toEqual((await f.state()).rows);
    expect(replay.allocate).not.toHaveBeenCalled();
    expect(replay.now).not.toHaveBeenCalled();
    await replay.history!.verify();
  });
}

it.each(["partition", "layer", "both"] as const)(
  "keeps contract 8 IDs when replay finds matching %s names and reverses query order",
  async (matching) => {
    const f = await fixture(),
      original = await f.invoke(8, cards.slice(0, 3)),
      destination = await fixture(true, false, matching);
    const before = await destination.state();
    await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
    const replay = await destination.invoke(
      8,
      [...cards.slice(0, 3)].reverse(),
      original.generated,
    );
    expect(replay.generated).toEqual(original.generated);
    const expected = (await f.stored()).find((row) => row[0] === cards[0])!;
    const actual = (await destination.stored()).find((row) => row[0] === cards[0])!;
    expect(actual.slice(12)).toEqual(expected.slice(12));
    const other = (await destination.stored()).find((row) => row[0] === cards[1])!;
    if (matching === "partition" || matching === "both") expect(other[12]).toBe("existing-p");
    if (matching === "layer" || matching === "both") expect(other[13]).toBe("existing-l");
    expect(Object.keys(replay.executions[0].generated)).toHaveLength(matching === "both" ? 2 : 3);
    expect((await destination.state()).local).toEqual(before.local);
    expect(destination.allocate).not.toHaveBeenCalled();
    expect(destination.now).not.toHaveBeenCalled();
    await destination.history!.verify();
  },
);

it("keys contract 8 single-name allocations by exact name and destination", async () => {
  const f = await fixture(),
    original = await f.invoke(8, [cards[0]]);
  expect(
    Object.keys(original.generated)
      .map((path) => JSON.parse(JSON.parse(path).at(-1)))
      .sort(),
  ).toEqual([
    ["entity", "layer", "move", targetId, JSON.stringify("  Sketch  ")],
    ["entity", "partition", "move", targetId, JSON.stringify("  Ideas  ")],
  ]);
  const destination = await fixture();
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await destination.invoke(8, [cards[0]], original.generated);
  expect((await destination.stored()).find((row) => row[0] === cards[0])).toEqual(
    (await f.stored()).find((row) => row[0] === cards[0]),
  );
  expect(destination.allocate).not.toHaveBeenCalled();
  await destination.history!.verify();
});

it("retains all original bindings when contract 8 replay skips every allocation", async () => {
  const f = await fixture(),
    original = await f.invoke(8, cards.slice(0, 3)),
    destination = await fixture(true, false, "both", async (db) => {
      await db.run(
        sql`INSERT INTO partition(id,namespace_id,name) VALUES('matching-ideas',${targetId},'  Ideas  ')`,
      );
      await db.run(
        sql`INSERT INTO layer(id,namespace_id,name,position) VALUES('matching-sketch',${targetId},'  Sketch  ',3)`,
      );
    });
  const before = await destination.state();
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  const replay = await destination.invoke(8, cards.slice(0, 3), original.generated);
  expect(replay.generated).toEqual(original.generated);
  expect(replay.executions[0].generated).toEqual({});
  expect(destination.allocate).not.toHaveBeenCalled();
  expect(destination.now).not.toHaveBeenCalled();
  expect((await destination.state()).local).toEqual(before.local);
  expect((await destination.stored()).find((row) => row[0] === cards[0])!.slice(12)).toEqual([
    "matching-ideas",
    "matching-sketch",
  ]);
  await destination.history!.verify();
});

it.each(["new-name", "new-destination", "additional-missing-name"] as const)(
  "refuses unbound contract 8 %s allocations and rolls back the full move",
  async (change) => {
    const f = await fixture(true, false, change === "additional-missing-name" ? "both" : undefined),
      original = await f.invoke(
        8,
        change === "additional-missing-name" ? cards.slice(0, 3) : [cards[0]],
      ),
      destination = await fixture(true, false, undefined, async (db) => {
        if (change === "new-name")
          await db.run(sql`UPDATE layer SET name='Unrecorded' WHERE id='l1'`);
        if (change === "new-destination")
          await db.run(sql`INSERT INTO namespace(id,name) VALUES('other-destination','Other')`);
      });
    const before = await destination.state(),
      saved = JSON.stringify(original.generated);
    await expect(
      destination.invoke(
        8,
        change === "additional-missing-name" ? cards.slice(0, 3) : [cards[0]],
        original.generated,
        change === "new-destination" ? "other-destination" : targetId,
      ),
    ).rejects.toThrow("Unbound replay allocation");
    expect(await destination.state()).toEqual(before);
    expect(JSON.stringify(original.generated)).toBe(saved);
    expect(destination.allocate).not.toHaveBeenCalled();
    expect(destination.now).not.toHaveBeenCalled();
    await destination.history!.verify();
  },
);

it("replays a serialized contract 8 composition when matching names skip earlier allocations", async () => {
  const f = await fixture(),
    callback = vi.fn(async (actions: CompositionAccessV8<{}>) => {
      await actions.dispatch(["move"], "cards.move", {
        args: { namespaceId: sourceId },
        body: { cardIds: cards.slice(0, 3), targetNamespaceId: targetId },
      });
    });
  const original = await composeActionsV8({
    db: f.db,
    ...f.recording(),
    ...f.persistence(),
    registry: createPublicServiceActionRegistryV8(localRecovery),
    schemaVersion: migrations.at(-1)!.idx,
    value,
    readers: {},
    operation: callback,
  });
  const destination = await fixture(true, false, "both"),
    before = await destination.state();
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await withActionReplayTransaction(destination.db, async (session) => {
    const replay = await session.replay({
      registry: createPublicServiceActionRegistryV8(localRecovery),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: JSON.parse(JSON.stringify(original.invocation)),
      bindings: createActionBindings({
        mode: "replay",
        bindings: JSON.parse(JSON.stringify(original.generated)),
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    });
    expect(replay.generated).toEqual(original.generated);
    expect(replay.executions.map((entry) => [entry.kind, entry.id])).toEqual(
      original.executions.map((entry) => [entry.kind, entry.id]),
    );
  });
  expect(callback).toHaveBeenCalledOnce();
  expect(destination.allocate).not.toHaveBeenCalled();
  expect(destination.now).not.toHaveBeenCalled();
  expect((await destination.state()).local).toEqual(before.local);
  await destination.history!.verify();
});

it.each(["partition", "layer"] as const)(
  "chooses allocation paths independently when only %s has one missing name",
  async (matching) => {
    const f = await fixture(true, false, matching),
      result = await f.run();
    const paths = Object.entries(result.group.generated)
      .filter(([, binding]) => binding.type === "entity-id")
      .map(([path]) => JSON.parse(JSON.parse(path).at(-1)) as string[]);
    expect(paths.filter((path) => path[1] === matching)).toEqual([
      [
        "entity",
        matching,
        "move",
        targetId,
        JSON.stringify(matching === "partition" ? "  Ideas  " : "  Sketch  "),
      ],
    ]);
    const other = matching === "partition" ? "layer" : "partition";
    expect(paths.filter((path) => path[1] === other)).toHaveLength(2);
    expect(paths.filter((path) => path[1] === other).every((path) => path[2] === "move")).toBe(
      true,
    );
    expect(f.allocate).toHaveBeenCalledTimes(4);
    await f.history!.verify();
  },
);

it("reuses matching destination names without allocating new entities", async () => {
  const f = await fixture(),
    before = await f.state(),
    result = await f.run({ cards: [refs[2]] });
  expect(
    Object.values(result.group.generated).filter((binding) => binding.type === "entity-id"),
  ).toEqual([]);
  expect(f.allocate).toHaveBeenCalledTimes(1);
  const row = (await f.stored()).find((row) => row[0] === cards[2])!;
  expect(row.slice(12)).toEqual(["tp", "tl"]);
  expect(row[4]).toBe(8);
  expect((await f.state()).local).toEqual(before.local);
  await f.history!.verify();
});

it("replays recorded full IDs after defaults and printed prefixes become ambiguous", async () => {
  const f = await fixture(),
    original = await f.run(),
    destination = await fixture(true, true);
  const before = await destination.state();
  await expect(destination.run()).rejects.toThrow("Ambiguous card ID");
  await expect(destination.run({ cards: [cards[0]] })).rejects.toThrow("Ambiguous namespace ID");
  expect(await destination.state()).toEqual(before);
  expect(destination.allocate).not.toHaveBeenCalled();
  const selected = prepareCliReferenceActionV8(value, destination.recording()).registry;
  await withActionReplayTransaction(destination.db, async (session) => {
    await session.replay({
      registry: selected,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    });
  });
  expect(
    (await destination.stored()).filter((row) => cards.slice(0, 3).includes(String(row[0]))),
  ).toEqual((await f.stored()).filter((row) => cards.slice(0, 3).includes(String(row[0]))));
  expect(destination.allocate).not.toHaveBeenCalled();
  expect((await destination.state()).local).toEqual(before.local);
  await destination.history!.verify();
});

it("rolls back rather than substitute legacy IDs when replay needs a different allocation layout", async () => {
  const f = await fixture(),
    original = await f.invoke(3, cards.slice(0, 3)),
    destination = await fixture(true, false, "both");
  const before = await destination.state();
  await expect(
    runActionGroup({
      db: destination.db,
      registry: registry(3),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.generated }),
      createContext: (actions, db) => ({ actions, db: db as unknown as SourceTx, value }),
      ...destination.persistence("replay"),
    }),
  ).rejects.toThrow("Unbound replay allocation");
  expect(await destination.state()).toEqual(before);
});

it.each([
  { cards: ["missing"], target: targetId, message: "Card not found" },
  { cards: refs, target: "missing", message: "Namespace not found" },
])("refuses unresolved references before allocation: $message", async (request) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run(request)).rejects.toThrow(request.message);
  expect(f.allocate).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
it.each([
  {
    cards: [refs[0], cards[3]],
    target: targetId,
    message: "Cards must belong to the same source namespace.",
  },
  { cards: refs, target: sourceId, message: "Target namespace must differ from source" },
  {
    cards: [refs[0], refs[0]],
    target: targetId,
    message: "Cards must belong to the same source namespace.",
  },
  {
    cards: Array.from({ length: BATCH_MAX + 1 }, () => refs[0]),
    target: targetId,
    message: "Cards must belong to the same source namespace.",
  },
])("preserves service refusals: $message", async (request) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run(request)).rejects.toThrow(request.message);
  expect(await f.state()).toEqual(before);
});

it("uses an in-memory group in an ordinary workspace", async () => {
  const f = await fixture(false),
    result = await f.run();
  expect(result.group.executions).toHaveLength(2);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
it("refuses guarded moves without complete capture routing", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ recording: undefined })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("owns the request, card array, context and persistence hooks before entry", async () => {
  const f = await fixture(),
    recording = f.recording(),
    selected = [...refs];
  const context = { ...value },
    request = { db: f.db, context, cards: selected, target: "2222222", recording };
  const enter = recording.persistence.enter;
  Object.assign(recording.persistence, {
    enter: async (...args: Parameters<typeof enter>) => {
      await enter(...args);
      selected.splice(0, selected.length, cards[3]);
      request.target = sourceId;
      Object.assign(context, { contentMax: 0 });
      Object.assign(recording.persistence, {
        complete: async () => {
          throw Error("Changed hooks");
        },
      });
    },
  });
  expect((await moveCardsWithActions(request)).cardIds).toEqual(cards.slice(0, 3));
  await f.history!.verify();
});

it.each(["enter", "leave", "complete"] as const)(
  "retains capture validation errors during %s",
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

it.each(["partition", "layer", "card", "capture", "commit", "allocation"] as const)(
  "rolls back %s failure and permits a fresh retry",
  async (failure) => {
    const f = await fixture();
    if (failure === "commit") {
      await f.db.run(sql`CREATE TABLE move_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE move_child(id TEXT REFERENCES move_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await f.db.run(
        sql`CREATE TRIGGER fail_move AFTER UPDATE ON card BEGIN INSERT INTO move_child VALUES('missing'); END`,
      );
    } else if (["partition", "layer", "card"].includes(failure)) {
      await f.db.run(
        sql.raw(
          `CREATE TRIGGER fail_move AFTER ${failure === "card" ? "UPDATE" : "INSERT"} ON ${failure} BEGIN SELECT RAISE(ABORT,'Refused'); END`,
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
    } else if (failure === "allocation") {
      let calls = 0;
      Object.assign(recording, {
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => {
            if (++calls === 4) throw Error("Allocation refused");
            return `refused-${calls}`;
          },
          now: f.now,
        }),
      });
    }
    await expect(f.run({ recording })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (["partition", "layer", "card", "commit"].includes(failure))
      await f.db.run(sql`DROP TRIGGER fail_move`);
    await f.run();
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  },
);
