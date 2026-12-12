import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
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
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { NAME_MAX } from "../../lib/constants.js";
import { deleteWarpWithActions } from "./warp-delete-action.js";
import { changeInventoryWithActions } from "./inventory-action.js";
import { prepareCliReferenceAction } from "./reference-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222",
  warpId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  inventoryId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  foreign = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  sibling = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const cards = ["card-a", "card-b"],
  modes = ["warp", "rename", "delete"] as const,
  value = createServiceContext();
type Mode = (typeof modes)[number];

async function fixture(captured = true, collision = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  for (const [id, name, isDefault, suffix] of [
    [namespace, "Main", 1, "a"],
    [other, "Other", 0, "b"],
  ] as const) {
    await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES(${id},${name},${isDefault})`);
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES(${"p-" + suffix},${id},'Inbox',1)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES(${"l-" + suffix},${id},'Base',0,1)`,
    );
  }
  for (const [id, ns] of [
    [warpId, namespace],
    [sibling, namespace],
    [foreign, other],
  ] as const)
    await db.run(sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES(${id},${ns},10,20)`);
  for (const [id, ns] of [
    [inventoryId, namespace],
    [sibling, namespace],
    [foreign, other],
  ] as const)
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name,pos_x,pos_y) VALUES(${id},${ns},'Tray',30,40)`,
    );
  if (collision) {
    await db.run(
      sql`INSERT INTO warp(id,namespace_id) VALUES('aaaaaaaa-0000-4000-8000-aaaaaaafffff',${namespace})`,
    );
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id) VALUES('bbbbbbbb-0000-4000-8000-bbbbbbbfffff',${namespace})`,
    );
  }
  for (const [index, id] of cards.entries())
    await db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,inventory_id,inventory_slot,created_at,updated_at)
      VALUES(${id},'p-a','l-a','Stored',${50 + index},${60 + index},${inventoryId},${index},9007199254740993,9223372036854775807)`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? await installCapturePrototype(source) : undefined;
  const allocate = vi.fn(() => "management-child"),
    now = vi.fn(() => {
      throw Error("Unexpected clock");
    });
  const persistence = (runId = "management"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = () => ({
    id: "management-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (
    mode: Mode,
    options: {
      ref?: string;
      namespace?: string;
      name?: string;
      recording?: ReturnType<typeof recording>;
    } = {},
  ) => {
    const common = { db, context: value, recording: history ? recording() : undefined, ...options };
    return mode === "warp"
      ? deleteWarpWithActions({ ...common, warp: options.ref ?? "aaaaaaa" })
      : changeInventoryWithActions({
          ...common,
          inventory: options.ref ?? "bbbbbbb",
          ...(mode === "rename"
            ? ({ operation: "rename", name: options.name ?? "  Renamed  " } as const)
            : ({ operation: "delete" } as const)),
        });
  };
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
      await db.values(sql`SELECT id, inventory_id, inventory_slot, pos_x, pos_y,
    CAST(created_at AS TEXT), CAST(updated_at AS TEXT) FROM card ORDER BY id`)
    ).map((row) => Array.from({ length: 7 }, (_, index) => row[index]));
  const registry = () => prepareCliReferenceAction(value, recording()).registry;
  return { db, history, allocate, now, recording, persistence, registry, run, state, stored };
}

for (const mode of modes) {
  it.each(["short", "full"])(`records full IDs for ${mode} from %s references`, async (form) => {
    const f = await fixture(),
      before = await f.state(),
      held = await f.stored();
    const target = mode === "warp" ? warpId : inventoryId;
    const result = await f.run(
      mode,
      form === "full" ? { ref: target.toUpperCase(), namespace } : {},
    );
    const kind =
      mode === "warp"
        ? "warps.remove"
        : mode === "rename"
          ? "inventories.update"
          : "inventories.remove";
    expect(result.ids).toEqual([target, sibling]);
    expect(result.group.invocation).toMatchObject({
      kind: "system.compose",
      contractVersion: 3,
      input: {
        body: {
          children: [
            {
              id: "management-child",
              path: [mode === "rename" ? "rename" : "delete"],
              kind,
              input: {
                args: {
                  namespaceId: namespace,
                  [mode === "warp" ? "warpId" : "inventoryId"]: target,
                },
                ...(mode === "rename" ? { body: { name: "Renamed" } } : {}),
              },
            },
          ],
        },
      },
    });
    if ("inventory" in result) {
      expect(result.inventory).toMatchObject({
        id: inventoryId,
        name: mode === "rename" ? "Renamed" : "Tray",
        posX: 30,
        posY: 40,
      });
      expect(result.releasedCardIds).toEqual(mode === "delete" ? cards : []);
    }
    if (mode === "delete")
      expect(await f.stored()).toEqual(held.map((row) => [row[0], null, null, ...row.slice(3)]));
    else expect(await f.stored()).toEqual(held);
    const rows = await f.db.values(
      mode === "warp"
        ? sql`SELECT id FROM warp ORDER BY id`
        : sql`SELECT id FROM inventory ORDER BY id`,
    );
    expect(rows.map((row) => row[0])).toEqual(
      mode === "rename" ? [inventoryId, foreign, sibling] : [foreign, sibling],
    );
    expect((await f.state()).local).toEqual(before.local);
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  });

  it.each(["missing", "namespace", "foreign", "ambiguous"])(
    `refuses %s targets for ${mode} before child allocation`,
    async (failure) => {
      const f = await fixture(true, failure === "ambiguous"),
        before = await f.state();
      await expect(
        f.run(
          mode,
          failure === "namespace"
            ? { namespace: "missing" }
            : failure === "foreign"
              ? { ref: foreign }
              : failure === "missing"
                ? { ref: "missing" }
                : {},
        ),
      ).rejects.toThrow();
      expect(await f.state()).toEqual(before);
      expect(f.allocate).not.toHaveBeenCalled();
      expect(f.now).not.toHaveBeenCalled();
    },
  );

  it(`replays ${mode} after short references become ambiguous and defaults change`, async () => {
    const f = await fixture(),
      { group } = await f.run(mode);
    await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
    const collision =
      mode === "warp"
        ? "aaaaaaaa-0000-4000-8000-aaaaaaafffff"
        : "bbbbbbbb-0000-4000-8000-bbbbbbbfffff";
    for (const [runId, invocation] of [
      [
        "collision",
        {
          id: "collision-root",
          kind: mode === "warp" ? "warps.create" : "inventories.create",
          contractVersion: 3,
          input: { args: { namespaceId: namespace }, body: { posX: 1, posY: 2 } },
        },
      ],
      [
        "default",
        {
          id: "default-root",
          kind: "namespaces.setDefault",
          contractVersion: 3,
          input: { args: { namespaceId: other } },
        },
      ],
    ] as const)
      await runActionGroup({
        db: f.db,
        registry: f.registry(),
        schemaVersion: migrations.at(-1)!.idx,
        invocation,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => collision,
          now: () => {
            throw Error("Unexpected clock");
          },
        }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence(runId),
      });
    await expect(
      f.run(mode, {
        namespace,
        recording: {
          ...f.recording(),
          id: "ambiguity-root",
          persistence: f.persistence("ambiguity"),
        },
      }),
    ).rejects.toThrow("Ambiguous");
    await withActionReplayTransaction(f.db, async (session) => {
      await session.replay({
        registry: f.registry(),
        schemaVersion: migrations.at(-1)!.idx,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence("replay"),
      });
    });
    const target = mode === "warp" ? warpId : inventoryId;
    const rows = await f.db.values(
      mode === "warp"
        ? sql`SELECT id FROM warp WHERE id=${target}`
        : sql`SELECT name FROM inventory WHERE id=${target}`,
    );
    expect(rows.map((row) => row[0])).toEqual(mode === "rename" ? ["Renamed"] : []);
    if (mode === "delete")
      expect((await f.stored()).map((row) => row.slice(1, 3))).toEqual([
        [null, null],
        [null, null],
      ]);
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  });

  it(`rolls back ${mode} after SQL, capture and deferred commit failures with fresh retries`, async () => {
    const f = await fixture(),
      table = mode === "warp" ? "warp" : "inventory",
      event = mode === "rename" ? "UPDATE" : "DELETE";
    for (const failure of ["SQL", "capture", "commit"] as const) {
      if (failure === "SQL")
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_management BEFORE ${event} ON ${table} BEGIN SELECT RAISE(ABORT,'Refused'); END`,
          ),
        );
      if (failure === "commit") {
        await f.db.run(sql`CREATE TABLE management_parent(id TEXT PRIMARY KEY)`);
        await f.db.run(
          sql`CREATE TABLE management_child(id TEXT REFERENCES management_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_management AFTER ${event} ON ${table} BEGIN INSERT INTO management_child VALUES('missing'); END`,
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
      }
      await expect(f.run(mode, { recording })).rejects.toThrow();
      expect(await f.state()).toEqual(before);
      if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_management`);
    }
    await f.run(mode);
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  });

  it(`owns ${mode} requests and hooks before boundary entry`, async () => {
    const f = await fixture(),
      recording = f.recording();
    const common = {
      db: f.db,
      context: value,
      namespace: undefined as string | undefined,
      recording,
    };
    const request =
      mode === "warp"
        ? { ...common, warp: "aaaaaaa" }
        : {
            ...common,
            inventory: "bbbbbbb",
            ...(mode === "rename"
              ? ({ operation: "rename", name: "Original" } as const)
              : ({ operation: "delete" } as const)),
          };
    const enter = recording.persistence.enter;
    Object.assign(recording.persistence, {
      enter: async (...args: Parameters<typeof enter>) => {
        await enter(...args);
        Object.assign(request, {
          warp: foreign,
          inventory: foreign,
          namespace: other,
          name: "Changed",
        });
        Object.assign(recording.persistence, {
          complete: async () => {
            throw Error("Changed hooks");
          },
        });
      },
    });
    const result =
      "warp" in request
        ? await deleteWarpWithActions(request)
        : await changeInventoryWithActions(request);
    expect(result.namespaceId).toBe(namespace);
    if ("inventory" in result)
      expect(result.inventory).toMatchObject({
        id: inventoryId,
        name: mode === "rename" ? "Original" : "Tray",
      });
    else expect(result.warpId).toBe(warpId);
    await f.history!.verify();
  });

  it(`requires capture hooks for ${mode} through installed guards`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(mode, { recording: undefined })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  });

  it(`runs ordinary ${mode} commands as in-memory groups`, async () => {
    const f = await fixture(false);
    const { group } = await f.run(mode, { recording: undefined });
    expect(group.executions).toHaveLength(2);
    expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
      [],
    );
  });
}

it("captures blank names and no-op renames without changing local evidence", async () => {
  for (const name of ["   ", "Tray"]) {
    const f = await fixture(),
      before = await f.state();
    const result = await f.run("rename", { name });
    if (!("inventory" in result)) throw Error("Expected an inventory");
    expect(result.inventory.name).toBe(name.trim());
    expect(result.group.executions).toHaveLength(2);
    expect((await f.state()).local).toEqual(before.local);
    if (name === "Tray") expect((await f.state()).rows).toEqual(before.rows);
    await f.history!.verify();
  }
});

it("checks rename limits after resolving references and before child allocation", async () => {
  const f = await fixture(),
    before = await f.state(),
    name = "x".repeat(NAME_MAX + 1);
  await expect(f.run("rename", { name, ref: "missing" })).rejects.toThrow("Inventory not found");
  await expect(f.run("rename", { name })).rejects.toThrow(
    `Inventory name must be ${NAME_MAX} characters or fewer.`,
  );
  expect(f.allocate).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
