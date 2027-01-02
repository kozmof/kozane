import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  runActionGroup,
  withActionReplayTransaction,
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
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { prepareCliReferenceAction } from "./reference-action.js";
import { assignCardsWithActions } from "./card-assignment-action.js";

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
  layer = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const cards = [
  "ffffffff-ffff-4fff-8fff-ffffffffffff",
  "99999999-9999-4999-8999-999999999999",
  "88888888-8888-4888-8888-888888888888",
  "77777777-7777-4777-8777-777777777777",
];
const value = createServiceContext();
type Operation = "layer" | "partition";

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
async function fixture(captured = true, collision?: "card" | "target" | "case") {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespace},'Main',0),(${other},'Other',1)`,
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
    [layer, namespace, "Review", 1, 0],
    [foreign, other, "Foreign", 0, 1],
  ] as const)
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES(${id},${ns},${name},${position},${isDefault})`,
    );
  if (collision === "target" || collision === "case") {
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('eeeeeeee-0000-4000-8000-eeeeeeefffff',${namespace},${collision === "case" ? "REVIEW" : "Extra"},2,0)`,
    );
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name) VALUES('bbbbbbbb-0000-4000-8000-bbbbbbbfffff',${namespace},'Extra')`,
    );
  }
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray',${namespace},'Tray')`);
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,name,scope_id,created_at,updated_at) VALUES('attached',${namespace},'Attached',NULL,1600000000,1600000001)`,
  );
  for (const [index, id] of cards.entries())
    await db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at)
      VALUES(${id},${index === 2 ? foreign : basePartition},${index === 2 ? foreign : index === 3 ? layer : baseLayer},'Card',${index === 0 ? 4 : index === 1 ? 2 : 7},${index === 1 ? "tray" : null},${index === 1 ? 0 : null},${index === 0 ? "attached" : null},${50 + index},${60 + index},9007199254740993,9223372036854775807)`);
  if (collision === "card")
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('ffffffff-0000-4000-8000-fffffffaaaaa',${basePartition},${baseLayer},'Collision',1600000000,1600000000)`,
    );
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair',${cards[0]}),('pair',${cards[3]})`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "assignment-portable") => history!.persistence(id);
  const run = (
    operation: Operation,
    options: { cards?: readonly string[]; target?: string; db?: DB } = {},
  ) =>
    assignCardsWithActions({
      db,
      context: value,
      operation,
      cards: operation === "layer" ? ["fffffff"] : ["fffffff", "9999999"],
      target: operation === "layer" ? "Review" : "bbbbbbb",
      ...options,
    });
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
  const stored = async () =>
    (
      await db.values(
        sql`SELECT id,partition_id,layer_id,z_index,inventory_id,inventory_slot,pos_x,pos_y,CAST(created_at AS TEXT),CAST(updated_at AS TEXT),taskspace_id FROM card ORDER BY id`,
      )
    ).map((row) => Array.from({ length: 11 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceAction(value).registry;
  return { db, history, persistence, registry, run, state, stored };
}

it.each(["Review", "review", "eeeeeee", layer.toUpperCase()])(
  "records resolved layer and card IDs for %s",
  async (target) => {
    const f = await fixture(),
      before = await f.state(),
      stored = await f.stored();
    const result = await f.run("layer", { target });
    expect(result).toMatchObject({
      cardIds: [cards[0]],
      namespaceId: namespace,
      targetId: layer,
      targetName: "Review",
      targetIds: [baseLayer, layer],
    });
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 1,
      input: {
        body: {
          children: [
            {
              id: result.group.executions[1].id,
              path: ["assign"],
              kind: "cards.setLayer",
              input: {
                args: { namespaceId: namespace },
                body: { cardIds: [cards[0]], layerId: layer },
              },
            },
          ],
        },
      },
    });
    expect(await f.stored()).toEqual(
      stored.map((row) =>
        row[0] !== cards[0] ? row : [row[0], row[1], layer, 8, ...row.slice(4)],
      ),
    );
    expect((await f.state()).local).toEqual(before.local);
    expect(await f.db.values(sql`SELECT card_id FROM glue_rel ORDER BY card_id`)).toHaveLength(2);
    expect(Object.values(result.group.generated)).toEqual([
      { type: "child-id", value: result.group.executions[1].id },
    ]);
    expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  },
);
it.each(["bbbbbbb", partition.toUpperCase()])(
  "records batch partition assignment for %s",
  async (target) => {
    const f = await fixture(),
      before = await f.state(),
      stored = await f.stored();
    const result = await f.run("partition", { target });
    expect(result).toMatchObject({
      cardIds: [cards[0], cards[1]],
      namespaceId: namespace,
      targetId: partition,
      targetIds: [basePartition, partition],
    });
    expect(result.group.invocation.input).toMatchObject({
      body: {
        children: [
          {
            path: ["assign"],
            kind: "cards.setPartition",
            input: {
              args: { namespaceId: namespace },
              body: { cardIds: [cards[0], cards[1]], partitionId: partition },
            },
          },
        ],
      },
    });
    expect(await f.stored()).toEqual(
      stored.map((row) =>
        !result.cardIds.includes(row[0] as string) ? row : [row[0], partition, ...row.slice(2)],
      ),
    );
    expect((await f.state()).local).toEqual(before.local);
    expect(Object.values(result.group.generated)).toEqual([
      { type: "child-id", value: result.group.executions[1].id },
    ]);
    expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  },
);
it("preserves relative stacking for batch layer assignment and retained storage", async () => {
  const f = await fixture(),
    stored = await f.stored();
  await f.run("layer", { cards: [cards[0], cards[1]] });
  expect(await f.stored()).toEqual(
    stored.map((row) =>
      row[0] === cards[0] || row[0] === cards[1]
        ? [row[0], row[1], layer, row[0] === cards[0] ? 9 : 8, ...row.slice(4)]
        : row,
    ),
  );
  await f.history!.verify();
});
it("uses an exact layer name before refusing ambiguous case-folded names", async () => {
  const f = await fixture(true, "case"),
    before = await f.state();
  await expect(f.run("layer", { target: "review" })).rejects.toThrow("Ambiguous layer name");
  expect(await f.state()).toEqual(before);
  expect((await f.run("layer", { target: "Review" })).targetId).toBe(layer);
  await f.history!.verify();
});

for (const operation of ["layer", "partition"] as const) {
  it.each(["card", "target", "foreign", "ambiguous-card", "ambiguous-target"])(
    `refuses %s for ${operation} before child allocation`,
    async (failure) => {
      const f = await fixture(
          true,
          failure === "ambiguous-card"
            ? "card"
            : failure === "ambiguous-target"
              ? "target"
              : undefined,
        ),
        before = await f.state();
      await expect(
        f.run(
          operation,
          failure === "card"
            ? { cards: ["missing"] }
            : failure === "target"
              ? { target: "missing" }
              : failure === "foreign"
                ? { target: foreign }
                : failure === "ambiguous-target"
                  ? { target: operation === "layer" ? "eeeeeee" : "bbbbbbb" }
                  : {},
        ),
      ).rejects.toThrow();
      expect(await f.state()).toEqual(before);
    },
  );
  it(`retains the CLI namespace refusal for ${operation}`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(operation, { cards: [cards[0], cards[2]] })).rejects.toThrow(
      operation === "layer"
        ? "Card and layer do not belong to the same namespace."
        : "Cards must belong to the same namespace.",
    );
    expect(await f.state()).toEqual(before);
  });
  it(`captures a no-op ${operation} assignment without changing shared or local rows`, async () => {
    const f = await fixture(),
      before = await f.state();
    const { group } = await f.run(operation, {
      target: operation === "layer" ? "Base" : basePartition,
    });
    expect(group.executions).toHaveLength(2);
    expect((await f.state()).rows).toEqual(before.rows);
    expect((await f.state()).local).toEqual(before.local);
    await f.history!.verify();
  });
  it.each(["enter", "leave", "complete"] as const)(
    `preserves capture %s validation errors for ${operation}`,
    async (hook) => {
      const f = await fixture(),
        before = await f.state(),
        refused = new ValidationError("Capture refused");
      if (hook === "enter")
        f.history!.after.enter = async (_tx, entry) => {
          if (entry.parentId !== null) throw refused;
        };
      else if (hook === "leave")
        f.history!.after.leave = async (_tx, _id, parent) => {
          if (parent !== null) throw refused;
        };
      else
        f.history!.after.complete = async () => {
          throw refused;
        };
      await expect(f.run(operation)).rejects.toBe(refused);
      expect(await f.state()).toEqual(before);
    },
  );
  it.each(["enter", "leave", "complete"] as const)(
    `preserves SQL-shaped %s capture errors for ${operation}`,
    async (hook) => {
      const f = await fixture(),
        before = await f.state(),
        failure = Object.assign(Error("Capture unique refusal"), {
          code: "SQLITE_CONSTRAINT_UNIQUE",
        });
      if (hook === "enter")
        f.history!.after.enter = async (_tx, entry) => {
          if (entry.parentId !== null) throw failure;
        };
      else if (hook === "leave")
        f.history!.after.leave = async (_tx, _id, parent) => {
          if (parent !== null) throw failure;
        };
      else
        f.history!.after.complete = async () => {
          throw failure;
        };
      await expect(f.run(operation)).rejects.toBe(failure);
      expect(await f.state()).toEqual(before);
    },
  );
  it(`requires a host for ${operation} assignment before reference reads`, async () => {
    const f = await fixture(false),
      before = await f.state();
    await expect(f.run(operation)).rejects.toThrow(
      "Managed CLI writes require an enrolled action host",
    );
    expect(await f.state()).toEqual(before);
  });
  it(`captures ordinary ${operation} assignments with UUIDv7 identities`, async () => {
    const f = await fixture(),
      { group } = await f.run(operation),
      ids = [group.invocation.id, group.executions[1].id];
    expect(new Set(ids).size).toBe(2);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Object.values(group.generated)).toEqual([{ type: "child-id", value: ids[1] }]);
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    await f.history!.verify();
  });
  it(`ignores the removed recording option for ${operation} assignment`, async () => {
    const f = await fixture(),
      getter = vi.fn(() => {
        throw Error("Removed recording option was read");
      });
    const options = {
      db: f.db,
      context: value,
      operation,
      cards: ["fffffff"],
      target: operation === "layer" ? "Review" : "bbbbbbb",
    };
    Object.defineProperty(options, "recording", { get: getter });
    await assignCardsWithActions(options);
    expect(getter).not.toHaveBeenCalled();
    await f.history!.verify();
  });
}

it.each(["accessor", "sparse", "extra"])(
  "refuses %s card arrays without invoking getters",
  async (kind) => {
    const f = await fixture(),
      before = await f.state(),
      getter = vi.fn(() => cards[0]);
    const refs: string[] = kind === "sparse" ? new Array(2) : [cards[0]];
    if (kind === "accessor") Object.defineProperty(refs, "0", { get: getter });
    if (kind === "extra") Object.defineProperty(refs, "extra", { get: getter });
    await expect(f.run("partition", { cards: refs })).rejects.toThrow("Invalid card references");
    expect(getter).not.toHaveBeenCalled();
    expect(await f.state()).toEqual(before);
  },
);

for (const operation of ["layer", "partition"] as const) {
  it(`replays ${operation} against recorded targets after names, defaults and prefixes change`, async () => {
    const f = await fixture(),
      { group } = await f.run(operation);
    const destination = await fixture();
    const targetId = operation === "layer" ? layer : partition;
    const collision =
      operation === "layer"
        ? "eeeeeeee-0000-4000-8000-eeeeeeefffff"
        : "bbbbbbbb-0000-4000-8000-bbbbbbbfffff";
    const registry = destination.registry();
    for (const [runId, invocation] of [
      [
        "rename",
        {
          id: "rename-root",
          kind: operation === "layer" ? "layers.rename" : "partitions.rename",
          contractVersion: 1,
          input: {
            args: {
              namespaceId: namespace,
              ...(operation === "layer" ? { layerId: targetId } : { partitionId: targetId }),
            },
            body: { name: "Renamed" },
          },
        },
      ],
      [
        "collision",
        {
          id: "collision-root",
          kind: operation === "layer" ? "layers.create" : "partitions.create",
          contractVersion: 1,
          input: {
            args: { namespaceId: namespace },
            body: { name: operation === "layer" ? "Review" : "Archive" },
          },
        },
      ],
      [
        "card-collision",
        {
          id: "card-collision-root",
          kind: "cards.create",
          contractVersion: 1,
          input: {
            args: { namespaceId: namespace },
            body: { partitionId: basePartition, layerId: baseLayer, content: "Collision" },
          },
        },
      ],
      [
        "default",
        {
          id: "default-root",
          kind: "namespaces.setDefault",
          contractVersion: 1,
          input: { args: { namespaceId: namespace } },
        },
      ],
    ] as const)
      await runActionGroup({
        db: destination.db,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () =>
            runId === "card-collision" ? "ffffffff-0000-4000-8000-fffffffaaaaa" : collision,
          now: () => 1600000000,
        }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...destination.persistence(runId),
      });
    const before = await destination.state();
    await expect(destination.run(operation)).rejects.toThrow("Ambiguous card ID");
    expect(await destination.state()).toEqual(before);
    await withActionReplayTransaction(destination.db, async (session) => {
      await session.replay({
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...destination.persistence("replay"),
      });
    });
    const stored = await destination.stored();
    expect(stored.find((row) => row[0] === cards[0])![operation === "layer" ? 2 : 1]).toBe(
      targetId,
    );
    if (operation === "partition")
      expect(stored.find((row) => row[0] === cards[1])![1]).toBe(partition);
    expect(stored.some((row) => row[operation === "layer" ? 2 : 1] === collision)).toBe(false);
    expect(Object.values(group.generated)).toEqual([
      { type: "child-id", value: group.executions[1].id },
    ]);
    expect(await readActionHistoryRoot(destination.db, group.invocation.id)).not.toBeNull();
    await destination.history!.verify();
  });

  it(`rolls back ${operation} on SQL, publication and commit failure with fresh retries`, async () => {
    const f = await fixture();
    for (const failure of ["SQL", "capture", "commit"] as const) {
      let connection: DB = f.db;
      if (failure === "SQL")
        f.history!.after.enter = async (tx, entry) => {
          if (entry.parentId !== null)
            await tx.run(
              sql`CREATE TRIGGER fail_assignment AFTER UPDATE ON card BEGIN SELECT RAISE(ABORT,'Refused assignment'); END`,
            );
        };
      if (failure === "capture")
        f.history!.publication.run = async () => {
          throw Error("Capture refused");
        };
      if (failure === "commit") {
        connection = commitRefusal(f.db);
        bindCapturedServiceFixture(connection);
      }
      const before = await f.state(),
        attempt = f.run(operation, { db: connection });
      if (failure === "SQL") await expectSqlRefusal(attempt, "Refused assignment");
      else
        await expect(attempt).rejects.toThrow(
          failure === "capture" ? "Capture refused" : "Commit refused",
        );
      expect(await f.state()).toEqual(before);
      f.history!.after.enter = undefined;
      f.history!.publication.run = undefined;
    }
    await f.run(operation);
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  });

  it(`owns ${operation} arrays and target before boundary entry`, async () => {
    const f = await fixture(),
      refs = ["fffffff"],
      request = {
        db: f.db,
        context: value,
        operation,
        target: operation === "layer" ? "Review" : "bbbbbbb",
        cards: refs,
      };
    f.history!.after.enter = async (_tx, entry) => {
      if (entry.parentId === null) {
        refs[0] = cards[2];
        refs.push(cards[3]);
        request.target = foreign;
      }
    };
    const result = await assignCardsWithActions(request);
    expect(result.cardIds).toEqual([cards[0]]);
    expect(result.targetId).toBe(operation === "layer" ? layer : partition);
    await f.history!.verify();
  });
}
