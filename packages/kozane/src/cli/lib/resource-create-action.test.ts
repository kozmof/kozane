import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import {
  createActionBindings,
  runActionGroup,
  withActionReplayTransaction,
  composeActionsV3,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  records,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
  type DB,
  type Tx,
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
import { NAME_MAX } from "../../lib/constants.js";
import { createWarpWithActions, createInventoryWithActions } from "./resource-create-action.js";
import { prepareCliReferenceAction } from "./reference-action.js";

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
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  let nextAllocation = 0;
  const allocate = vi.fn((): string => (nextAllocation++ % 2 === 0 ? "resource-child" : createdId)),
    now = vi.fn(() => {
      throw Error("Creation must not allocate clocks");
    });
  const persistence = (id = "resource-replay") => history!.persistence(id);
  const run = (
    kind: Kind,
    options: {
      namespace?: string;
      x?: number;
      y?: number;
      name?: string;
      db?: DB;
    } = {},
  ) => {
    const common = {
      db,
      context: value,
      x: 999.5,
      y: -10,
      ...options,
    };
    return kind === "warp"
      ? createWarpWithActions(common)
      : createInventoryWithActions({ name: "  New  ", ...common });
  };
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
  const registry = () => prepareCliReferenceAction(value).registry;
  const portable = (kind: Kind) =>
    composeActionsV3({
      db,
      registry: registry(),
      value,
      schemaVersion: migrations.at(-1)!.idx,
      id: "portable-resource-root",
      bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
      ...persistence("portable-resource-set"),
      readers: {},
      operation: async (actions) =>
        actions.dispatch(["create"], kind === "warp" ? "warps.create" : "inventories.create", {
          args: { namespaceId: namespace },
          body: { posX: 999.5, posY: -10, ...(kind === "inventory" ? { name: "New" } : {}) },
        }),
    });
  return { db, history, persistence, registry, run, state, allocate, now, portable };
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
      const createdId = row.id;
      expect(row).toMatchObject({ id: createdId, namespaceId: namespace, posX: 800, posY: 0 });
      if ("name" in row) expect(row.name).toBe("New");
      expect(result.group.invocation).toMatchObject({
        kind: "system.compose",
        contractVersion: 3,
        input: {
          body: {
            children: [
              {
                id: expect.any(String),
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
      ).toEqual([{ type: "child-id", value: result.group.executions[1].id }]);
      expect(Object.values(result.group.generated)).toHaveLength(2);
      expect(await readActionHistoryRoot(f.db, result.group.invocation.id)).not.toBeNull();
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
      expect(f.now).not.toHaveBeenCalled();
      expect(await f.state()).toEqual(before);
    },
  );
  it(`replays ${kind} creation with its recorded entity ID after the default namespace changes`, async () => {
    const f = await fixture(),
      { group } = await f.run(kind);
    const target = await fixture();
    const createdId = String(
      Object.values(group.generated).find((binding) => binding.type === "entity-id")!.value,
    );
    const registry = target.registry();
    await runActionGroup({
      db: target.db,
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
      ...target.persistence("default"),
    });
    await withActionReplayTransaction(target.db, async (session) => {
      await session.replay({
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...target.persistence("replay"),
      });
    });
    const rows = await target.db.values(
      sql`SELECT id,namespace_id,pos_x,pos_y FROM ${sql.identifier(kind)} WHERE id=${createdId}`,
    );
    expect(rows.map((row) => Array.from({ length: 4 }, (_, index) => row[index]))).toEqual([
      [createdId, namespace, 800, 0],
    ]);
    expect(f.now).not.toHaveBeenCalled();
    await target.history!.verify();
  });
  it(`rolls back ${kind} rows and history after SQL, capture and commit failures`, async () => {
    const f = await fixture();
    for (const failure of ["SQL", "capture", "commit"] as const) {
      let connection = f.db;
      if (failure === "SQL")
        f.history!.after.enter = async (tx, entry) => {
          if (entry.parentId !== null)
            await tx.run(
              sql.raw(
                `CREATE TRIGGER fail_resource BEFORE INSERT ON ${kind} BEGIN SELECT RAISE(ABORT,'Refused resource'); END`,
              ),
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
        attempt = f.run(kind, { db: connection });
      if (failure === "SQL") await expectSqlRefusal(attempt, "Refused resource");
      else
        await expect(attempt).rejects.toThrow(
          failure === "capture" ? "Capture refused" : "Commit refused",
        );
      expect(await f.state()).toEqual(before);
      f.history!.after.enter = undefined;
      f.history!.publication.run = undefined;
    }
    await f.run(kind);
    expect(f.history!.groups).toHaveLength(1);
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
      await expect(f.portable(kind)).rejects.toThrow("Allocation refused");
      expect(await f.state()).toEqual(before);
      await f.run(kind);
      expect(f.history!.groups).toHaveLength(1);
      await f.history!.verify();
    },
  );
  it(`owns ${kind} position, namespace, name and context before entry`, async () => {
    const f = await fixture(),
      limits = { ...value },
      request = {
        db: f.db,
        context: limits,
        x: 999.5,
        y: -10,
        namespace: undefined as string | undefined,
        name: "Original",
      };
    f.history!.after.enter = async (_tx, entry) => {
      if (entry.parentId === null) {
        request.namespace = other;
        request.x = 1;
        request.y = 2;
        request.name = "Changed";
        limits.canvasWidth = 400;
      }
    };
    const result =
        kind === "warp"
          ? await createWarpWithActions(request)
          : await createInventoryWithActions(request),
      row = "warp" in result ? result.warp : result.inventory;
    expect(row).toMatchObject({ namespaceId: namespace, posX: 800, posY: 0 });
    if ("name" in row) expect(row.name).toBe("Original");
    await f.history!.verify();
  });
  it(`requires a host for ${kind} creation before reference reads`, async () => {
    const f = await fixture(false),
      before = await f.state();
    await expect(f.run(kind)).rejects.toThrow("Managed CLI writes require an enrolled action host");
    expect(await f.state()).toEqual(before);
  });
  it(`preserves UUIDv7 creation order when ${kind} actions and legacy record writes share a clock`, async () => {
    const f = await fixture(),
      frozenNow = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(frozenNow);
    const expected: string[] = [oldId];
    for (let index = 0; index < 4; index++) {
      const result = await f.run(kind),
        row = "warp" in result ? result.warp : result.inventory;
      const registry = defineActionRegistry<{ "fixture.record": null }, { db: Tx }>({
        contractVersion: 1,
        schemaVersions: [migrations.at(-1)!.idx],
        definitions: {
          "fixture.record": {
            eligibility: "syncable",
            prepare: () => null,
            replay: (_input, { context }) =>
              kind === "warp"
                ? records.warp.addWarp({
                    db: context.db,
                    namespaceId: namespace,
                    posX: index,
                    posY: index,
                  })
                : records.inventory.addInventory({
                    db: context.db,
                    namespaceId: namespace,
                    posX: index,
                    posY: index,
                  }),
          },
        },
      });
      const legacy = await runActionGroup({
        db: f.db,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: {
          id: `legacy-${kind}-${index}`,
          kind: "fixture.record",
          contractVersion: 1,
          input: null,
        },
        bindings: createActionBindings({
          mode: "record",
          allocateId: uuidv7,
          now: () => {
            throw Error("Record fixture must not allocate clocks");
          },
        }),
        createContext: (_actions, db) => ({ db }),
        ...f.persistence(`legacy-${kind}-${index}`),
      });
      const legacyId = String((legacy.result as { id: string }).id);
      expected.push(row.id, legacyId);
      for (const id of [
        result.group.invocation.id,
        ...Object.values(result.group.generated)
          .filter((binding) => binding.type !== "clock")
          .map((binding) => binding.value),
        legacyId,
      ])
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    const rows =
      kind === "warp"
        ? await records.warp.getAllWarps({ db: f.db, namespaceId: namespace })
        : await records.inventory.getAllInventories({ db: f.db, namespaceId: namespace });
    expect(rows.map((row) => row.id)).toEqual(expected);
    await f.history!.verify();
  }, 30_000);
  it(`ignores the removed recording option for ${kind} creation`, async () => {
    const f = await fixture(),
      options = { db: f.db, context: value, x: 1, y: 2 },
      getter = vi.fn(() => {
        throw Error("Removed recording option was read");
      });
    Object.defineProperty(options, "recording", { get: getter });
    if (kind === "warp") await createWarpWithActions(options);
    else await createInventoryWithActions(options);
    expect(getter).not.toHaveBeenCalled();
    await f.history!.verify();
  });
  it.each(["enter", "leave", "complete"] as const)(
    `preserves SQL-shaped %s capture errors for ${kind}`,
    async (hook) => {
      const f = await fixture(),
        before = await f.state(),
        failure = Object.assign(Error("Capture unique refusal"), {
          code: "SQLITE_CONSTRAINT_UNIQUE",
        });
      f.history!.after[hook] = async () => {
        throw failure;
      };
      await expect(f.run(kind)).rejects.toBe(failure);
      expect(await f.state()).toEqual(before);
    },
  );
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
  expect(await f.state()).toEqual(before);
});
