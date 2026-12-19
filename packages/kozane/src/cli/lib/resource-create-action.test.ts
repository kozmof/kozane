import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  runActionGroup,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext, records } from "@kozane/core/database";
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
import { createWarpWithActions, createInventoryWithActions } from "./resource-create-action.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const namespace = "11111111-1111-4111-8111-111111111111",
  other = "22222222-2222-4222-8222-222222222222";
const createdId = "01900000-0000-7000-8000-000000000001",
  oldId = "00000000-0000-7000-8000-000000000001";
const value = createServiceContext({ canvasWidth: 800, canvasHeight: 600 });
type Kind = "warp" | "inventory";

async function fixture(
  captured = true,
  selection: "default" | "none" | "single" | "ambiguous" = "default",
) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  if (selection !== "none") {
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespace},'Main',${selection === "default" ? 1 : 0})`,
    );
    if (selection !== "single")
      await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES(${other},'Other',0)`);
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p',${namespace},'Inbox',1)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('l',${namespace},'Base',0,1)`,
    );
    await db.run(
      sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES(${oldId},${namespace},10,20)`,
    );
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name,pos_x,pos_y) VALUES(${oldId},${namespace},'Existing',10,20)`,
    );
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('retained','p','l','Retained',9007199254740993,9223372036854775807)`,
    );
  }
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/keep','workspace_relative',9223372036854775807)`,
  );
  const history = captured ? await installCapturePrototype(source) : undefined;
  let nextAllocation = 0;
  const allocate = vi.fn(() => (nextAllocation++ % 2 === 0 ? "resource-child" : createdId)),
    now = vi.fn(() => {
      throw Error("Creation must not allocate clocks");
    });
  const persistence = (runId = "resource"): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const recording = (): CliActionRecording => ({
    id: "resource-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: persistence(),
  });
  const run = (
    kind: Kind,
    options: {
      namespace?: string;
      x?: number;
      y?: number;
      name?: string;
      recording?: CliActionRecording;
    } = {},
  ) => {
    const common = {
      db,
      context: value,
      x: 999.5,
      y: -10,
      recording: captured ? recording() : undefined,
      ...options,
    };
    return kind === "warp"
      ? createWarpWithActions(common)
      : createInventoryWithActions({ name: "  New  ", ...common });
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
  const registry = () => prepareCliReferenceAction(value, recording()).registry;
  return { db, history, recording, persistence, registry, run, state, allocate, now };
}

for (const kind of ["warp", "inventory"] as const) {
  it.each(["default", "short", "full", "single"])(
    `records ${kind} creation using %s namespace selection`,
    async (form) => {
      const f = await fixture(true, form === "single" ? "single" : "default"),
        before = await f.state();
      const result = await f.run(
        kind,
        form === "short"
          ? { namespace: "1111111" }
          : form === "full"
            ? { namespace: namespace.toUpperCase() }
            : {},
      );
      const row = "warp" in result ? result.warp : result.inventory;
      expect(row).toMatchObject({ id: createdId, namespaceId: namespace, posX: 800, posY: 0 });
      if ("name" in row) expect(row.name).toBe("New");
      expect(result.group.invocation).toMatchObject({
        kind: "system.compose",
        contractVersion: 3,
        input: {
          body: {
            children: [
              {
                id: "resource-child",
                path: ["create"],
                kind: kind === "warp" ? "warps.create" : "inventories.create",
                input: {
                  args: { namespaceId: namespace },
                  body: {
                    posX: 999.5,
                    posY: -10,
                    ...(kind === "inventory" ? { name: "New" } : {}),
                  },
                },
              },
            ],
          },
        },
      });
      expect(
        Object.values(result.group.generated).filter((binding) => binding.type === "entity-id"),
      ).toEqual([{ type: "entity-id", value: createdId }]);
      expect(
        Object.values(result.group.generated).filter((binding) => binding.type === "child-id"),
      ).toEqual([{ type: "child-id", value: "resource-child" }]);
      expect(f.allocate).toHaveBeenCalledTimes(2);
      expect(f.now).not.toHaveBeenCalled();
      const after = await f.state();
      expect(after.local).toEqual(before.local);
      expect(
        after.rows.filter((row) => row.table !== (kind === "warp" ? "warp" : "inventory")),
      ).toEqual(
        before.rows.filter((row) => row.table !== (kind === "warp" ? "warp" : "inventory")),
      );
      await f.history!.verify();
    },
  );
  it.each(["none", "ambiguous", "missing"])(
    `refuses %s namespaces for ${kind} without child or entity allocation`,
    async (failure) => {
      const f = await fixture(
          true,
          failure === "none" ? "none" : failure === "ambiguous" ? "ambiguous" : "default",
        ),
        before = await f.state();
      await expect(
        f.run(kind, failure === "missing" ? { namespace: "missing" } : {}),
      ).rejects.toThrow();
      expect(f.allocate).not.toHaveBeenCalled();
      expect(f.now).not.toHaveBeenCalled();
      expect(await f.state()).toEqual(before);
    },
  );
  it(`replays ${kind} creation with its recorded entity ID after the default namespace changes`, async () => {
    const f = await fixture(),
      { group } = await f.run(kind);
    await f.history!.restore(async () => (await createTestDB()) as unknown as SourceDB, []);
    const registry = f.registry();
    await runActionGroup({
      db: f.db,
      registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: "default-root",
        kind: "namespaces.setDefault",
        contractVersion: 3,
        input: { args: { namespaceId: other } },
      },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected ID");
        },
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence("default"),
    });
    await withActionReplayTransaction(f.db, async (session) => {
      await session.replay({
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...f.persistence("replay"),
      });
    });
    const rows = await f.db.values(
      sql`SELECT id,namespace_id,pos_x,pos_y FROM ${sql.identifier(kind)} WHERE id=${createdId}`,
    );
    expect(rows.map((row) => Array.from({ length: 4 }, (_, index) => row[index]))).toEqual([
      [createdId, namespace, 800, 0],
    ]);
    expect(f.allocate).toHaveBeenCalledTimes(2);
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  });
  it(`rolls back ${kind} rows and history after SQL, capture and deferred commit failures`, async () => {
    const f = await fixture();
    for (const failure of ["SQL", "capture", "commit"] as const) {
      if (failure === "SQL")
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_resource BEFORE INSERT ON ${kind} BEGIN SELECT RAISE(ABORT,'Refused'); END`,
          ),
        );
      if (failure === "commit") {
        await f.db.run(sql`CREATE TABLE resource_parent(id TEXT PRIMARY KEY)`);
        await f.db.run(
          sql`CREATE TABLE resource_child(id TEXT REFERENCES resource_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER fail_resource AFTER INSERT ON ${kind} BEGIN INSERT INTO resource_child VALUES('missing'); END`,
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
      await expect(f.run(kind, { recording })).rejects.toThrow();
      expect(await f.state()).toEqual(before);
      if (failure !== "capture") await f.db.run(sql`DROP TRIGGER fail_resource`);
    }
    await f.run(kind);
    expect(await f.history!.runs()).toHaveLength(1);
    await f.history!.verify();
  });
  it.each(["child", "entity"])(
    `rolls back ${kind} after %s allocation fails and permits fresh bindings`,
    async (stage) => {
      const f = await fixture(),
        before = await f.state();
      if (stage === "entity") f.allocate.mockReturnValueOnce("resource-child");
      f.allocate.mockImplementationOnce(() => {
        throw Error("Allocation refused");
      });
      await expect(f.run(kind)).rejects.toThrow("Allocation refused");
      expect(await f.state()).toEqual(before);
      await f.run(kind);
      expect(await f.history!.runs()).toHaveLength(1);
      await f.history!.verify();
    },
  );
  it(`owns ${kind} position, namespace, name, context and hooks before entry`, async () => {
    const f = await fixture(),
      recording = f.recording(),
      limits = { ...value };
    const request = {
      db: f.db,
      context: limits,
      x: 999.5,
      y: -10,
      namespace: undefined as string | undefined,
      name: "Original",
      recording,
    };
    const enter = recording.persistence.enter;
    Object.assign(recording.persistence, {
      enter: async (...args: Parameters<typeof enter>) => {
        await enter(...args);
        request.namespace = other;
        request.x = 1;
        request.y = 2;
        request.name = "Changed";
        limits.canvasWidth = 400;
        Object.assign(recording.persistence, {
          complete: async () => {
            throw Error("Changed hooks");
          },
        });
      },
    });
    const result =
      kind === "warp"
        ? await createWarpWithActions(request)
        : await createInventoryWithActions(request);
    const row = "warp" in result ? result.warp : result.inventory;
    expect(row).toMatchObject({ id: createdId, namespaceId: namespace, posX: 800, posY: 0 });
    if ("name" in row) expect(row.name).toBe("Original");
    await f.history!.verify();
  });
  it(`requires persistence hooks for guarded ${kind} creation`, async () => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(kind, { recording: undefined })).rejects.toThrow();
    expect(await f.state()).toEqual(before);
  });
  it(`preserves UUIDv7 creation order when ${kind} actions and legacy record writes share a clock`, async () => {
    const f = await fixture(false),
      frozenNow = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(frozenNow);
    const expected: string[] = [oldId];
    for (let index = 0; index < 4; index++) {
      const result = await f.run(kind),
        row = "warp" in result ? result.warp : result.inventory;
      const legacy =
        kind === "warp"
          ? await records.warp.addWarp({
              db: f.db,
              namespaceId: namespace,
              posX: index,
              posY: index,
            })
          : await records.inventory.addInventory({
              db: f.db,
              namespaceId: namespace,
              posX: index,
              posY: index,
            });
      expected.push(row.id, legacy.id);
      for (const id of [
        result.group.invocation.id,
        ...Object.values(result.group.generated)
          .filter((binding) => binding.type !== "clock")
          .map((binding) => binding.value),
        legacy.id,
      ])
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    const rows =
      kind === "warp"
        ? await records.warp.getAllWarps({ db: f.db, namespaceId: namespace })
        : await records.inventory.getAllInventories({ db: f.db, namespaceId: namespace });
    expect(rows.map((row) => row.id)).toEqual(expected);
    expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
      [],
    );
  });
}

it.each([undefined, "   ", "  New  "])(
  "preserves optional and blank inventory names for %j",
  async (name) => {
    const f = await fixture(),
      result = await f.run("inventory", { name });
    if (!("inventory" in result)) throw Error("Expected inventory");
    expect(result.inventory.name).toBe(name?.trim() ?? "");
    await f.history!.verify();
  },
);
it("preserves namespace validation before inventory name limits and refuses before allocation", async () => {
  const f = await fixture(),
    before = await f.state(),
    name = "x".repeat(NAME_MAX + 1);
  await expect(f.run("inventory", { namespace: "missing", name })).rejects.toThrow(
    "Namespace not found",
  );
  await expect(f.run("inventory", { name })).rejects.toThrow(
    `Inventory name must be ${NAME_MAX} characters or fewer.`,
  );
  expect(f.allocate).not.toHaveBeenCalled();
  expect(await f.state()).toEqual(before);
});
