import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  createActionBindings,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext, records } from "@kozane/core/database";
import { inventories } from "@kozane/core/services";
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
import { repairInventoriesWithActions } from "./inventory-repair-action.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

const value = createServiceContext();
afterEach(() => vi.restoreAllMocks());
async function fixture(captured = true, mode: "dirty" | "consistent" | "empty" | "half" = "dirty") {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  if (mode !== "empty") {
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
    );
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','General',1),('op','other','General',1)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1),('ol','other','Base',1)`,
    );
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name,pos_x,pos_y) VALUES('i','n','Box',10,20),('oi','other','Other box',30,40)`,
    );
    await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Scope')`);
    await db.run(
      sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('frame','scope','n',0,0,100,100)`,
    );
    await db.run(
      sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached','n','scope','Attached',9007199254740993,9223372036854775807)`,
    );
    for (const [id, content, slot, foreign] of [
      ["a", "word ".repeat(40), 0, false],
      ["b", "Below", 6, false],
      ["c", "Glued", 1, false],
      ["e", "word ".repeat(40), 0, true],
      ["f", "Below", 6, true],
    ] as const) {
      await db.run(
        sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,z_index,inventory_id,inventory_slot,created_at,updated_at) VALUES(${id},${foreign ? "op" : "p"},${foreign ? "ol" : "l"},${content},10,20,7,${foreign ? "oi" : "i"},${slot},9007199254740993,9223372036854775807)`,
      );
    }
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,taskspace_id,created_at,updated_at) VALUES('d','p','l','Partner',NULL,9007199254740993,9223372036854775807),('retained','p','l','Retained','attached',9007199254740993,9223372036854775807),('other-canvas','op','ol','Other canvas',NULL,9007199254740993,9223372036854775807),('h1','p','l','Half one',NULL,9007199254740993,9223372036854775807),('h2','p','l','Half two',NULL,9007199254740993,9223372036854775807)`,
    );
    await db.run(sql`INSERT INTO scope_rel VALUES('scope','a'),('scope','b'),('scope','retained')`);
    await db.run(sql`INSERT INTO glue VALUES('broken'),('keep')`);
    await db.run(
      sql`INSERT INTO glue_rel VALUES('broken','c'),('broken','d'),('keep','retained'),('keep','other-canvas')`,
    );
    if (mode === "half") {
      const definition = (
        await db.values(sql`SELECT sql FROM sqlite_schema WHERE name='card_inventory_pair_update'`)
      )[0][0];
      await db.run(sql`DROP TRIGGER card_inventory_pair_update`);
      await db.run(sql`UPDATE card SET inventory_id='i' WHERE id='h1'`);
      await db.run(sql`UPDATE card SET inventory_slot=4 WHERE id='h2'`);
      await db.run(sql.raw(String(definition)));
    }
    if (mode === "consistent") await inventories.repair(db, value);
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/attached','workspace_relative',9007199254740993),('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => {
      throw Error("Repair must not allocate IDs");
    }),
    now = vi.fn(() => {
      throw Error("Repair must not allocate clocks");
    });
  const persistence = (id = "repair"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(id);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => ({
    id: "repair-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (options: Partial<Parameters<typeof repairInventoriesWithActions>[0]> = {}) =>
    repairInventoriesWithActions({
      db,
      context: value,
      recording: captured ? recording() : undefined,
      ...options,
    });
  const local = async () => {
    const output: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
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
    runs: history ? await history.runs() : [],
    marker: history ? await history.marker() : [],
  });
  const registry = () => prepareCliReferenceAction(value).registry;
  const conflicts = () => records.inventory.findInventoryConflicts({ db });
  return {
    db,
    source,
    history,
    allocate,
    now,
    persistence,
    recording,
    run,
    state,
    registry,
    conflicts,
  };
}
it("records one repair root and repairs all namespaces while preserving exact timestamps and local authorities", async () => {
  const f = await fixture(),
    before = await f.state(),
    result = await f.run();
  expect(result.group.invocation).toEqual({
    id: "repair-root",
    kind: "system.repair",
    contractVersion: 3,
    input: { args: {}, body: { target: "inventories" } },
  });
  expect(result.group.executions).toHaveLength(1);
  expect(result.group.executions[0]).toMatchObject({
    id: "repair-root",
    kind: "system.repair",
    parentId: null,
    executionOrd: 0,
    generated: {},
  });
  expect(result.group.generated).toEqual({});
  expect(result.group.result).toBe(result.repair);
  expect(result.repair.moved.map((row) => row.cardId).sort()).toEqual(["b", "f"]);
  expect(result.repair.unglued).toEqual(["c"]);
  expect(result.repair.cleared).toEqual([]);
  expect(await f.conflicts()).toEqual({ overlapping: [], glued: [], halfPlaced: [] });
  const after = await f.state();
  expect(after.local).toEqual(before.local);
  expect(after.rows.filter((row) => !["card", "glue", "glue_rel"].includes(row.table))).toEqual(
    before.rows.filter((row) => !["card", "glue", "glue_rel"].includes(row.table)),
  );
  const withoutPlacement = (rows: typeof after.rows) =>
    rows
      .filter((row) => row.table === "card")
      .map((entry) => {
        const row = { ...entry.row };
        delete row.inventory_id;
        delete row.inventory_slot;
        return { ...entry, row };
      });
  expect(withoutPlacement(after.rows)).toEqual(withoutPlacement(before.rows));
  expect(after.rows.filter((row) => row.table === "glue" || row.table === "glue_rel")).toEqual(
    before.rows.filter(
      (row) =>
        (row.table === "glue" && row.row.id[1] === "keep") ||
        (row.table === "glue_rel" && row.row.glue_id[1] === "keep"),
    ),
  );
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
  await f.history!.verify();
});
it.each(["consistent", "empty"] as const)(
  "records a no-op repair for a %s workspace",
  async (mode) => {
    const f = await fixture(true, mode),
      before = await f.state(),
      result = await f.run();
    expect(result.repair).toEqual({ moved: [], unglued: [], cleared: [] });
    expect(result.group.executions).toHaveLength(1);
    expect(result.group.generated).toEqual({});
    expect(await f.history!.effects("repair")).toEqual([]);
    const after = await f.state();
    expect(after.rows).toEqual(before.rows);
    expect(after.local).toEqual(before.local);
    expect(after.runs).toHaveLength(1);
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  },
);
it("clears legacy half placements without changing historical timestamps", async () => {
  const f = await fixture(true, "half"),
    before = await f.state(),
    result = await f.run();
  expect(result.repair.cleared.sort()).toEqual(["h1", "h2"]);
  expect(await f.conflicts()).toEqual({ overlapping: [], glued: [], halfPlaced: [] });
  const after = await f.state();
  expect(after.local).toEqual(before.local);
  for (const row of after.rows.filter((row) => row.table === "card")) {
    expect(row.row.created_at).toEqual(["integer", "9007199254740993"]);
    expect(row.row.updated_at).toEqual(["integer", "9223372036854775807"]);
  }
  await f.history!.verify();
});
it("replays exact repair state under reversed reads without allocations", async () => {
  const origin = await fixture(),
    original = await origin.run(),
    destination = await fixture();
  await destination.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: 39,
      registry: destination.registry(),
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  const after = await destination.state(),
    expected = await origin.state();
  expect(after.rows).toEqual(expected.rows);
  expect(after.local).toEqual(expected.local);
  expect(destination.allocate).not.toHaveBeenCalled();
  expect(destination.now).not.toHaveBeenCalled();
  await destination.history!.verify();
});
it("replays the explicit repair intent against current rows even when the original was a no-op", async () => {
  const origin = await fixture(true, "consistent"),
    original = await origin.run(),
    destination = await fixture();
  const replay = await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: 39,
      registry: destination.registry(),
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...destination.persistence("replay"),
    }),
  );
  expect(replay.result).toMatchObject({
    moved: expect.arrayContaining([
      expect.objectContaining({ cardId: "b" }),
      expect.objectContaining({ cardId: "f" }),
    ]),
  });
  expect(replay.invocation).toEqual(original.group.invocation);
  expect(await destination.conflicts()).toEqual({ overlapping: [], glued: [], halfPlaced: [] });
  await destination.history!.verify();
});
it("owns database routing and capture callbacks before root entry", async () => {
  const f = await fixture(),
    other = await fixture(false, "consistent"),
    otherBefore = await other.state(),
    recording = f.recording();
  const options = { db: f.db, context: { ...value }, recording };
  const enter = recording.persistence.enter;
  Object.assign(recording.persistence, {
    enter: async (...args: Parameters<typeof enter>) => {
      await enter(...args);
      Object.assign(options, {
        db: other.db,
        context: { ...value, contentMax: 0 },
        recording: undefined,
      });
      Object.assign(recording.persistence, {
        enter: async () => {
          throw Error("Changed enter");
        },
        leave: async () => {
          throw Error("Changed leave");
        },
        complete: async () => {
          throw Error("Changed complete");
        },
      });
    },
  });
  const result = await repairInventoriesWithActions(options);
  expect(result.repair.moved).toHaveLength(2);
  expect(await other.state()).toEqual(otherBefore);
  expect(await f.conflicts()).toEqual({ overlapping: [], glued: [], halfPlaced: [] });
  await f.history!.verify();
});
it("uses a UUIDv7 root without binding allocations or capture tables in ordinary workspaces", async () => {
  const f = await fixture(false),
    result = await f.run();
  expect(result.group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(result.group.generated).toEqual({});
  expect(result.group.executions).toHaveLength(1);
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
it("refuses repair through installed guards without capture hooks", async () => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run({ recording: undefined })).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(["enter", "leave", "complete"] as const)(
  "requires the capture %s hook before repair",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording();
    Object.assign(recording.persistence, { [hook]: undefined });
    await expect(f.run({ recording })).rejects.toThrow(
      "CLI recording requires enter, leave and complete hooks",
    );
    expect(await f.state()).toEqual(before);
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
  },
);
it.each(["card", "glue", "publication", "commit"])(
  "rolls back %s failure and retries in a fresh root",
  async (stage) => {
    const f = await fixture(),
      recording = f.recording();
    if (stage === "card")
      await f.db.run(
        sql`CREATE TRIGGER refuse_repair BEFORE UPDATE ON card BEGIN SELECT RAISE(ABORT,'refused repair'); END`,
      );
    if (stage === "glue")
      await f.db.run(
        sql`CREATE TRIGGER refuse_repair BEFORE DELETE ON glue BEGIN SELECT RAISE(ABORT,'refused glue cleanup'); END`,
      );
    if (stage === "publication" || stage === "commit") {
      if (stage === "commit") {
        await f.db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
        await f.db.run(
          sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
      }
      const complete = recording.persistence.complete;
      Object.assign(recording.persistence, {
        complete: async (...args: Parameters<typeof complete>) => {
          await complete(...args);
          await args[0].run(
            sql`UPDATE taskspace_local SET path='changed' WHERE taskspace_id='attached'`,
          );
          if (stage === "publication") throw Error("Publication refused");
          await args[0].run(sql`INSERT INTO deferred_child VALUES('missing')`);
        },
      });
    }
    const before = await f.state();
    await expect(f.run({ recording })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    if (stage === "card" || stage === "glue") await f.db.run(sql`DROP TRIGGER refuse_repair`);
    await f.run();
    expect(await f.conflicts()).toEqual({ overlapping: [], glued: [], halfPlaced: [] });
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves capture %s ValidationError identity and rolls back",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      recording = f.recording(),
      failure = new ValidationError("Capture refused");
    const original = recording.persistence[hook];
    Object.assign(recording.persistence, {
      [hook]: async (...args: never[]) => {
        await (original as (...args: never[]) => Promise<void>)(...args);
        throw failure;
      },
    });
    await expect(f.run({ recording })).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
  },
);
it("rolls back a failed no-op publication rather than recording a completed empty run", async () => {
  const f = await fixture(true, "consistent"),
    before = await f.state(),
    recording = f.recording(),
    complete = recording.persistence.complete;
  Object.assign(recording.persistence, {
    complete: async (...args: Parameters<typeof complete>) => {
      await complete(...args);
      throw Error("No-op publication refused");
    },
  });
  await expect(f.run({ recording })).rejects.toThrow("No-op publication refused");
  expect(await f.state()).toEqual(before);
  await f.run();
  expect((await f.state()).runs).toHaveLength(1);
  await f.history!.verify();
});
