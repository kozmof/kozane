import { expect, it, vi } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import { createTestDB } from "../../test-utils/db.js";
import { exactState } from "../../test-utils/action-restoration-fixture.js";
import {
  captureApplicationRows,
  capturedTables,
  createCapturedWorkspace,
} from "../../test-utils/captured-workspace.js";
import {
  stageActionWorkspaceInitialization as stage,
  prepareActionWorkspaceBaseline as prepare,
  activateActionWorkspaceBaseline as activate,
} from "../../../../core/src/actions/workspace-maintenance.js";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DB,
  type Tx,
  type DatabaseHandle,
} from "../../../../core/src/database.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import { runActionGroup } from "../../../../core/src/actions/execution.js";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { createRowProjection, ProjectionError } from "../../../../core/src/actions/projection.js";
import { RowEncodingError } from "../../../../core/src/actions/row-codec.js";

const schemaVersion = migrations.at(-1)!.idx;
const identity = {
  id: "codec-init",
  identity: { workspaceId: "workspace", deviceId: "device", epochId: "codec-epoch" },
};
const factory = async () => (await createTestDB()) as unknown as DB;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const rows = async (db: DB, query: string) =>
  (await db.values(sql.raw(query))).map((row) => Array.from(row));

async function seed() {
  const db = await factory();
  await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Namespace',1)`);
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)`,
  );
  await db.run(sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)`);
  await db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,pos_x,pos_y,width,created_at,updated_at)
    VALUES('c','p','l',${"\ufeffe\u0301\r\n日本語\0🪁"},9007199254740993,-9007199254740993,1.0000000000000002,-9223372036854775808,9223372036854775807)`);
  await db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,width,created_at,updated_at)
    VALUES('empty','p','l',X'',NULL,100,200),
          ('bytes','p','l',X'00ff807f',4.9406564584124654e-324,100,200),
          ('text','p','l','',1.7976931348623157e308,100,200)`);
  await db.run(sql`UPDATE card SET created_at=0,updated_at=0 WHERE id='bytes'`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent',CAST(X'ff00' AS TEXT),'workspace_relative',9007199254740993)`,
  );
  return db;
}

it("reconstructs JSON-transported mixed storage classes and installs baseline and selected history exactly", async () => {
  const db = await seed(),
    capture = await createCapturedWorkspace(db),
    baseline = copy(capture.baseline),
    local = (await exactState(db)).rows.taskspace_local;
  const card = baseline.find(({ table, row }) => table === "card" && row.id[1] === "c")!.row;
  expect(card).toMatchObject({
    content: ["text", "\ufeffe\u0301\r\n日本語\0🪁"],
    pos_x: ["integer", "9007199254740993"],
    pos_y: ["integer", "-9007199254740993"],
    width: ["real", "3ff0000000000001"],
    created_at: ["integer", "-9223372036854775808"],
    updated_at: ["integer", "9223372036854775807"],
    inventory_id: ["null"],
  });
  const registry = defineActionRegistry<{ write: unknown }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [schemaVersion],
    definitions: {
      write: {
        eligibility: "syncable",
        prepare: (input) => input,
        replay: async (_input, { context }) => {
          await context.db.run(
            sql`UPDATE card SET content=X'313233',width=-4.9406564584124654e-324,pos_x=9007199254740994 WHERE id='c'`,
          );
          await context.db.run(
            sql`UPDATE card SET content=${"Final\0🪁"},width=1.0000000000000004,updated_at=-9007199254740993 WHERE id='c'`,
          );
          await context.db.run(
            sql`UPDATE card SET content=${"\ufeffText\0é"},width=NULL WHERE id='empty'`,
          );
          await context.db.run(sql`DELETE FROM card WHERE id='bytes'`);
          await context.db.run(
            sql`INSERT INTO card(id,partition_id,layer_id,content,width,created_at,updated_at) VALUES('later','p','l',X'',0.1,100,200)`,
          );
        },
      },
    },
  });
  const allocateId = vi.fn(() => {
      throw Error("Codec writes must not allocate IDs");
    }),
    now = vi.fn(() => {
      throw Error("Exact codec writes must not read a clock");
    });
  await runActionGroup({
    db,
    registry,
    schemaVersion,
    invocation: { id: "codec-root", kind: "write", contractVersion: 1, input: {} },
    bindings: createActionBindings({ mode: "record", allocateId, now }),
    createContext: (_actions, db) => ({ db }),
    ...capture.hooks("codec-run"),
  });
  const effects = copy(await capture.effects("codec-run")),
    final = await captureApplicationRows(db),
    before = await exactState(db);
  expect(effects).toHaveLength(5);
  expect(effects[0].after).toMatchObject({
    content: ["blob", "313233"],
    width: ["real", "8000000000000001"],
  });
  expect(effects[1].before).toEqual(effects[0].after);
  const reconstructed = createRowProjection(capturedTables, baseline).apply(effects);
  for (const table of capturedTables)
    reconstructed.verifyInstalledRows(
      table.name,
      final.filter((row) => row.table === table.name).map(({ row }) => row),
    );
  await capture.restore(factory, []);
  expect(await captureApplicationRows(db)).toEqual(baseline);
  await capture.restore(factory, ["codec-run"]);
  expect(await captureApplicationRows(db)).toEqual(final);
  for (const table of [
    "action",
    "action_effect_set",
    "action_execution",
    "action_effect",
    "action_context",
  ])
    expect((await exactState(db)).rows[table]).toEqual(before.rows[table]);
  expect((await exactState(db)).rows.taskspace_local).toEqual(local);
  expect(allocateId).not.toHaveBeenCalled();
  expect(now).not.toHaveBeenCalled();
});

const malformed = [
  { name: "numeric INTEGER", column: "pos_x", value: ["integer", 9007199254740992] },
  { name: "overflow INTEGER", column: "pos_x", value: ["integer", "9223372036854775808"] },
  { name: "non-finite REAL", column: "width", value: ["real", "7ff0000000000000"] },
  { name: "malformed REAL", column: "width", value: ["real", "3ff"] },
  { name: "odd BLOB", column: "content", value: ["blob", "0"] },
  { name: "invalid Unicode", column: "content", value: ["text", "\ud800"] },
];
it.each(malformed)(
  "refuses a retained $name before allocating a validator or changing rows",
  async ({ column, value }) => {
    const db = await seed(),
      capture = await createCapturedWorkspace(db),
      changed = copy(capture.baseline) as { table: string; row: Record<string, unknown> }[];
    changed.find(({ table, row }) => table === "card" && (row.id as string[])[1] === "c")!.row[
      column
    ] = value;
    await corruptBaseline(db, (descriptor) => {
      for (const table of descriptor.projection.tables)
        table.rows = changed
          .filter((entry) => entry.table === table.name)
          .map((entry) => entry.row);
    });
    const before = await exactState(db),
      create = vi.fn(factory);
    await expect(capture.restore(create, [])).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    expect(await exactState(db)).toEqual(before);
  },
);

it.each(["missing column", "unknown encoding"] as const)(
  "refuses retained %s before changing data",
  async (fault) => {
    const db = await seed(),
      capture = await createCapturedWorkspace(db);
    if (fault === "unknown encoding")
      await corruptBaseline(db, (descriptor) => {
        descriptor.projection.rowEncodingVersion = 2;
      });
    else {
      const changed = copy(capture.baseline) as { table: string; row: Record<string, unknown> }[];
      delete changed.find(({ table }) => table === "card")!.row.width;
      await corruptBaseline(db, (descriptor) => {
        for (const table of descriptor.projection.tables)
          table.rows = changed
            .filter((entry) => entry.table === table.name)
            .map((entry) => entry.row);
      });
    }
    const before = await exactState(db),
      create = vi.fn(factory);
    await expect(capture.restore(create, [])).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    expect(await exactState(db)).toEqual(before);
  },
);

it.each([
  { name: "invalid UTF-8", mutation: "UPDATE card SET content=CAST(X'80' AS TEXT) WHERE id='c'" },
  { name: "non-finite REAL", mutation: "UPDATE card SET width=1e999 WHERE id='c'" },
])(
  "refuses an unsupported $name baseline without installing capture or changing application data",
  async ({ mutation }) => {
    const db = await seed();
    await db.run(sql.raw(mutation));
    const before = await exactState(db);
    await expect(stage(db, identity)).rejects.toBeInstanceOf(RowEncodingError);
    expect(await exactState(db)).toEqual(before);
  },
);

function corruptingAdapter(db: DB, mutation: SQL, corrupted: () => void) {
  const dialect = new SQLiteAsyncDialect();
  return createDatabaseAdapter(new Proxy(db, {}), {
    read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(db, (tx) =>
        work(
          new Proxy(tx, {
            get(target, property, receiver) {
              if (property !== "run") return Reflect.get(target, property, receiver);
              return async (statement: SQL) => {
                const result = await target.run(statement);
                if (
                  /^INSERT INTO (?:main\.)?["`]?card["`]?\s/.test(dialect.sqlToQuery(statement).sql)
                ) {
                  await target.run(mutation);
                  corrupted();
                }
                return result;
              };
            },
          }) as unknown as DatabaseHandle,
        ),
      ),
  });
}

it.each([
  { name: "rounded INTEGER", mutation: sql`UPDATE card SET pos_x=9007199254740992 WHERE id='c'` },
  {
    name: "changed REAL bits",
    mutation: sql`UPDATE card SET width=1.0000000000000004 WHERE id='c'`,
  },
  {
    name: "changed storage class",
    mutation: sql`UPDATE card SET content=CAST(content AS BLOB) WHERE id='c'`,
  },
])("withholds initialization activation after an adapter installs $name", async ({ mutation }) => {
  const db = await seed(),
    original = await captureApplicationRows(db),
    local = (await exactState(db)).rows.taskspace_local;
  const request = (await stage(db, identity)).request;
  const staged = await rows(db, "SELECT source FROM action_workspace_transition");
  let validation!: DB;
  const corrupted = vi.fn();
  await expect(
    prepare(db, request, async () => {
      validation = await factory();
      return corruptingAdapter(validation, mutation, corrupted);
    }),
  ).rejects.toBeInstanceOf(ProjectionError);
  expect(corrupted).toHaveBeenCalled();
  expect(await captureApplicationRows(validation)).toEqual([]);
  expect(await captureApplicationRows(db)).toEqual(original);
  expect((await exactState(db)).rows.taskspace_local).toEqual(local);
  expect(await rows(db, "SELECT source FROM action_workspace_transition")).toEqual(staged);
  expect(await rows(db, "SELECT state,candidate FROM action_workspace_transition")).toEqual([
    ["pending", null],
  ]);
  expect(await rows(db, "SELECT * FROM action_workspace_enrollment")).toEqual([]);
  expect(await rows(db, "SELECT * FROM action_workspace_baseline")).toEqual([]);
  await expect(activate(db, request)).rejects.toThrow("prepared");
  await expect(db.run(sql`INSERT INTO scope VALUES('blocked','Blocked')`)).rejects.toThrow();
  await prepare(db, request, factory);
  await expect(activate(db, request)).resolves.toMatchObject({ changed: true });
  expect(await captureApplicationRows(db)).toEqual(original);
  expect((await exactState(db)).rows.taskspace_local).toEqual(local);
});

async function corruptBaseline(
  db: DB,
  change: (descriptor: {
    projection: {
      rowEncodingVersion: number;
      tables: { name: string; rows: Record<string, unknown>[] }[];
    };
  }) => void,
) {
  await withTx(db, async (tx) => {
    const guard = String(
      (
        await tx.values(
          sql`SELECT sql FROM sqlite_schema WHERE name='action_workspace_baseline_no_update'`,
        )
      )[0][0],
    );
    const descriptor = JSON.parse(
      String((await tx.values(sql`SELECT descriptor FROM action_workspace_baseline`))[0][0]),
    );
    change(descriptor);
    await tx.run(sql`DROP TRIGGER action_workspace_baseline_no_update`);
    await tx.run(
      sql`UPDATE action_workspace_baseline SET descriptor=${JSON.stringify(descriptor)}`,
    );
    await tx.run(sql.raw(guard));
  });
}
