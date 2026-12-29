import { expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import { withTx, type DB, type Tx } from "@kozane/core/database";
import {
  captureRowSql,
  decodeCapturedRow,
  installationInsert,
  type InstallationValue,
} from "../../../../core/src/actions/sql-codec.js";
import {
  encodeStorageValue,
  type TaggedRow,
  type StorageValue,
} from "../../../../core/src/actions/row-codec.js";
import {
  createRowProjection,
  type ProjectionEffect,
} from "../../../../core/src/actions/projection.js";
import { captureRecoveryDestinationRows } from "../../../../core/src/actions/recovery-destination.js";
import {
  requireCaptureTriggerPolicy,
  ActionTriggerPolicyError,
} from "../../../../core/src/actions/trigger-policy.js";
import { normalizeSchemaSql } from "../../../../core/src/migrations/schema-reader.js";
import { canonicalSchemaManifest } from "../../../../core/src/generated/schema-manifest.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";

// Fixture identifiers contain no question marks. Production integration will use driver bindings.
function statement(value: InstallationValue): SQL {
  const parts = value.sql.split("?");
  expect(parts.length).toBe(value.args.length + 1);
  return sql.join(
    parts.flatMap((part, index) =>
      index === 0 ? [sql.raw(part)] : [sql`${value.args[index - 1]}`, sql.raw(part)],
    ),
    sql``,
  );
}
const tables = [
  { name: "probe_parent", columns: ["id"], primaryKey: ["id"] },
  { name: "probe_row", columns: ["id", "parent_id", "value"], primaryKey: ["id"] },
];
async function query(db: DB | Tx, text: SQL): Promise<unknown[][]> {
  const result = await db.values(text);
  return result.map((row) => (Array.isArray(row) ? row : Object.values(row)));
}
async function capture(
  db: DB | Tx,
  name: string,
  columns: readonly string[],
): Promise<TaggedRow[]> {
  const result = await query(
    db,
    sql.raw(`SELECT ${captureRowSql(columns)} FROM "${name}" ORDER BY id`),
  );
  return result.map(([json]) => decodeCapturedRow(json as string));
}
async function effects(db: DB | Tx): Promise<ProjectionEffect[]> {
  const result = await query(
    db,
    sql`SELECT ord,tbl,op,row_key,before_image,after_image FROM probe_effect ORDER BY ord`,
  );
  return result.map(([ord, table, op, key, before, after]) => ({
    ord: Number(ord),
    table: table as string,
    op: op as "I" | "U" | "D",
    key: decodeCapturedRow(key as string),
    before: before === null ? null : decodeCapturedRow(before as string),
    after: after === null ? null : decodeCapturedRow(after as string),
  }));
}
async function setup(reverse = false, reverseBusiness = false) {
  const db = await createTestDB();
  await db.run(sql`PRAGMA foreign_keys=ON`);
  await db.run(sql`PRAGMA recursive_triggers=ON`);
  expect(Number((await query(db, sql`PRAGMA foreign_keys`))[0][0])).toBe(1);
  expect(Number((await query(db, sql`PRAGMA recursive_triggers`))[0][0])).toBe(1);
  await db.run(sql`CREATE TABLE probe_parent (id TEXT PRIMARY KEY NOT NULL)`);
  await db.run(
    sql`CREATE TABLE probe_row (id TEXT PRIMARY KEY NOT NULL,parent_id TEXT REFERENCES probe_parent(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,value)`,
  );
  await db.run(
    sql`CREATE TABLE probe_context (singleton INTEGER PRIMARY KEY CHECK(singleton=1),action_id TEXT,next_ord INTEGER NOT NULL DEFAULT 0,mode TEXT NOT NULL DEFAULT 'record')`,
  );
  await db.run(sql`INSERT INTO probe_context(singleton) VALUES(1)`);
  await db.run(
    sql`CREATE TABLE probe_effect (ord INTEGER PRIMARY KEY,tbl TEXT NOT NULL,op TEXT NOT NULL,row_key TEXT NOT NULL,before_image TEXT,after_image TEXT)`,
  );
  const installCapture = async () => {
    for (const table of tables) {
      for (const [op, event] of [
        ["I", "INSERT"],
        ["U", "UPDATE"],
        ["D", "DELETE"],
      ] as const) {
        const source = op === "D" ? "OLD" : "NEW";
        const before = op === "I" ? "NULL" : captureRowSql(table.columns, "OLD");
        const after = op === "D" ? "NULL" : captureRowSql(table.columns, "NEW");
        await db.run(
          sql.raw(`CREATE TRIGGER capture_${table.name}_${op} BEFORE ${event} ON ${table.name}
          WHEN (SELECT mode FROM probe_context)='record' BEGIN
          SELECT CASE WHEN (SELECT action_id FROM probe_context) IS NULL THEN RAISE(ABORT,'unstamped prototype write') END;
          ${op === "U" ? "SELECT CASE WHEN OLD.id IS NOT NEW.id THEN RAISE(ABORT,'primary key changed') END;" : ""}
          INSERT INTO probe_effect SELECT next_ord,'${table.name}','${op}',${captureRowSql(table.primaryKey, source)},${before},${after} FROM probe_context;
          UPDATE probe_context SET next_ord=next_ord+1;
        END`),
        );
      }
    }
  };
  const installBusiness = async () => {
    await db.run(sql`CREATE TRIGGER parent_child AFTER INSERT ON probe_parent WHEN NEW.id='auto' AND (SELECT mode FROM probe_context)='record'
      BEGIN INSERT INTO probe_row VALUES('auto-child',NEW.id,1); END`);
    const rowTriggers = [
      sql`CREATE TRIGGER row_add AFTER INSERT ON probe_row WHEN NEW.id='auto-child' AND (SELECT mode FROM probe_context)='record'
      BEGIN UPDATE probe_row SET value=value+1 WHERE id=NEW.id; END`,
      sql`CREATE TRIGGER row_multiply AFTER INSERT ON probe_row WHEN NEW.id='auto-child' AND (SELECT mode FROM probe_context)='record'
      BEGIN UPDATE probe_row SET value=value*3 WHERE id=NEW.id; END`,
    ];
    for (const trigger of reverseBusiness ? rowTriggers.reverse() : rowTriggers)
      await db.run(trigger);
  };
  if (reverse) {
    await installBusiness();
    await installCapture();
  } else {
    await installCapture();
    await installBusiness();
  }
  return db;
}
async function root<T>(db: DB, operation: (tx: Tx) => Promise<T>): Promise<T> {
  return withTx(db, async (tx) => {
    await tx.run(sql`PRAGMA recursive_triggers=ON`);
    expect(Number((await query(tx, sql`PRAGMA foreign_keys`))[0][0])).toBe(1);
    expect(Number((await query(tx, sql`PRAGMA recursive_triggers`))[0][0])).toBe(1);
    const [[marker, start]] = await query(tx, sql`SELECT action_id,next_ord FROM probe_context`);
    expect(marker).toBeNull();
    await tx.run(sql`UPDATE probe_context SET action_id='root'`);
    const value = await operation(tx);
    // Finalize and validate all provisional images before the transaction can commit.
    for (const effect of await effects(tx)) {
      if (effect.ord < Number(start)) continue;
      await tx.run(sql`UPDATE probe_effect SET row_key=${JSON.stringify(effect.key)},
        before_image=${effect.before === null ? null : JSON.stringify(effect.before)},
        after_image=${effect.after === null ? null : JSON.stringify(effect.after)} WHERE ord=${effect.ord}`);
    }
    await tx.run(sql`UPDATE probe_context SET action_id=NULL`);
    return value;
  });
}

it("admits canonical business triggers with validation-only BEFORE guards", () => {
  requireCaptureTriggerPolicy(
    canonicalSchemaManifest,
    sharedRecoveryPlan.loadOrder.map((table) => table.name),
  );
  const definition =
    "create trigger policy before insert on probe_row begin select raise(abort, 'UPDATE; INSERT OR IGNORE'); end";
  requireCaptureTriggerPolicy(
    [{ type: "trigger", name: "policy", table: "probe_row", sql: normalizeSchemaSql(definition) }],
    ["probe_row"],
  );
  requireCaptureTriggerPolicy(
    [
      {
        type: "trigger",
        name: "policy",
        table: "probe_row",
        sql: normalizeSchemaSql(
          "CREATE TRIGGER policy AFTER INSERT ON probe_row BEGIN UPDATE probe_row SET value=replace(value, 'old', 'new') WHERE id=NEW.id; END",
        ),
      },
    ],
    ["probe_row"],
  );
});

it("refuses forged or changed capture infrastructure definitions", () => {
  const canonical = canonicalSchemaManifest.find(
    (entry) => entry.name === "kozane_action_capture_namespace_I",
  )!;
  for (const name of [canonical.name, "kozane_action_capture_forged"]) {
    expect(() =>
      requireCaptureTriggerPolicy(
        [
          {
            ...canonical,
            name,
            sql: normalizeSchemaSql(
              `CREATE TRIGGER ${name} BEFORE INSERT ON namespace BEGIN UPDATE namespace SET name='forged'; END`,
            ),
          },
        ],
        ["namespace"],
      ),
    ).toThrow(ActionTriggerPolicyError);
  }
});

it.each([
  "BEFORE INSERT ON probe_row BEGIN UPDATE probe_row SET value=2 WHERE id=NEW.id; END",
  "BEFORE INSERT ON probe_row WHEN NEW.after=1 BEGIN UPDATE probe_row SET value=2 WHERE id=NEW.id; END",
  "BEFORE UPDATE ON probe_row BEGIN DELETE FROM probe_row WHERE id=OLD.id; END",
  "BEFORE DELETE ON probe_row BEGIN INSERT INTO probe_row VALUES('new',NULL,1); END",
  "AFTER INSERT ON probe_row BEGIN SELECT RAISE(IGNORE); END",
  "AFTER INSERT ON probe_row WHEN RAISE(IGNORE) BEGIN SELECT 1; END",
  "BEFORE UPDATE ON probe_row BEGIN SELECT RAISE(IGNORE); END",
  "AFTER INSERT ON probe_row BEGIN INSERT OR IGNORE INTO probe_row VALUES('new',NULL,1); END",
  "AFTER INSERT ON probe_row BEGIN UPDATE OR IGNORE probe_row SET value=1; END",
  "AFTER INSERT ON probe_row BEGIN INSERT OR REPLACE INTO probe_row VALUES('new',NULL,1); END",
  "AFTER INSERT ON probe_row BEGIN REPLACE INTO probe_row VALUES('new',NULL,1); END",
  "AFTER INSERT ON probe_row BEGIN INSERT INTO probe_row VALUES('new',NULL,1) ON CONFLICT DO NOTHING; END",
])("refuses unsafe business trigger policy %s", (definition) => {
  expect(() =>
    requireCaptureTriggerPolicy(
      [
        {
          type: "trigger",
          name: "policy",
          table: "probe_row",
          sql: normalizeSchemaSql(`CREATE TRIGGER policy ${definition}`),
        },
      ],
      ["probe_row"],
    ),
  ).toThrow(ActionTriggerPolicyError);
});

it("refuses incomplete shared trigger definitions while excluding capture bookkeeping", () => {
  const incomplete = { type: "trigger", name: "policy", table: "probe_row", sql: null };
  expect(() => requireCaptureTriggerPolicy([incomplete], ["probe_row"])).toThrow(
    "complete trigger",
  );
  requireCaptureTriggerPolicy([{ ...incomplete, table: "capture_bookkeeping" }], ["probe_row"]);
});

it("reads timing after qualified names and IF NOT EXISTS without treating identifiers as timing", () => {
  const manifest = (definition: string) => [
    { type: "trigger", name: "after", table: "probe_row", sql: normalizeSchemaSql(definition) },
  ];
  requireCaptureTriggerPolicy(
    manifest(
      "CREATE TRIGGER IF NOT EXISTS main.after AFTER UPDATE ON probe_row BEGIN UPDATE probe_row SET value=1 WHERE id=NEW.id; END",
    ),
    ["probe_row"],
  );
  expect(() =>
    requireCaptureTriggerPolicy(
      manifest(
        "CREATE TRIGGER IF NOT EXISTS main.after BEFORE UPDATE ON probe_row BEGIN UPDATE probe_row SET value=1 WHERE id=NEW.id; END",
      ),
      ["probe_row"],
    ),
  ).toThrow(ActionTriggerPolicyError);
});

it("captures and installs full storage classes without driver coercion", async () => {
  const db = await setup();
  const values: StorageValue[] = [
    { type: "null", value: null },
    ...[-(1n << 63n), (1n << 63n) - 1n, 9007199254740993n, -9007199254740993n, 0n].map((value) => ({
      type: "integer" as const,
      value,
    })),
    ...[
      0,
      -0,
      1,
      -1.5,
      Number.MIN_VALUE,
      -Number.MIN_VALUE,
      Number.MAX_VALUE,
      -Number.MAX_VALUE,
      2 ** -1022,
      2 ** -1022 - Number.MIN_VALUE,
      1 + Number.EPSILON,
      Math.PI,
    ].map((value) => ({ type: "real" as const, value })),
    ...["", "a\u0000b", "日本語 🪁", "\ufefftext", "e\u0301"].map((value) => ({
      type: "text" as const,
      value,
    })),
    { type: "blob", value: new Uint8Array() },
    { type: "blob", value: new Uint8Array([0, 255, 128]) },
  ];
  // Exercise mantissas throughout the finite exponent range, independently of the SQL encoder.
  let seed = 0x123456789abcdefn;
  for (let index = 0; index < 256; index++) {
    seed = BigInt.asUintN(64, seed * 6364136223846793005n + 1n);
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigUint64(0, seed, false);
    const value = new DataView(bytes.buffer).getFloat64(0, false);
    if (Number.isFinite(value)) values.push({ type: "real", value });
  }
  const expected = values.map(
    (value, index): TaggedRow => ({
      id: ["text", String(index).padStart(3, "0")],
      parent_id: ["null"],
      value: encodeStorageValue(value),
    }),
  );
  await root(db, async (tx) => {
    for (const row of expected) await tx.run(statement(installationInsert("probe_row", row)));
  });
  const captured = await capture(db, "probe_row", tables[1].columns);
  expect(captured.length).toBe(expected.length);
  for (let index = 0; index < expected.length; index++)
    expect(captured[index]).toEqual(expected[index]);
  const recorded = await effects(db);
  expect(recorded.length).toBe(expected.length);
  const projection = createRowProjection(tables, []).apply(recorded);
  expect(projection.rows("probe_row")).toEqual(expected);
  await withTx(db, async (tx) => {
    await tx.run(sql`UPDATE probe_context SET mode='restore'`);
    await tx.run(sql`DELETE FROM probe_row`);
    for (const row of projection.rows("probe_row"))
      await tx.run(statement(installationInsert("probe_row", row)));
    projection.verifyInstalledRows("probe_row", await capture(tx, "probe_row", tables[1].columns));
    await tx.run(sql`UPDATE probe_context SET mode='record'`);
  });
  expect(await effects(db)).toEqual(recorded);
});

it("reconstructs a temporary foreign-key violation before applying the complete action", async () => {
  const db = await setup();
  await root(db, async (tx) => {
    await tx.run(sql`INSERT INTO probe_row VALUES('child','later-parent',1)`);
    expect(await query(tx, sql`PRAGMA foreign_key_check`)).toHaveLength(1);
    await tx.run(sql`INSERT INTO probe_parent VALUES('later-parent')`);
    expect(await query(tx, sql`PRAGMA foreign_key_check`)).toEqual([]);
  });
  const recorded = await effects(db);
  expect(recorded.map((effect) => [effect.table, effect.op])).toEqual([
    ["probe_row", "I"],
    ["probe_parent", "I"],
  ]);
  const baseline = createRowProjection(tables, []);
  const intermediate = baseline.apply(recorded.slice(0, 1));
  expect(intermediate.rows("probe_parent")).toEqual([]);
  expect(intermediate.rows("probe_row")).toEqual([
    { id: ["text", "child"], parent_id: ["text", "later-parent"], value: ["integer", "1"] },
  ]);
  const complete = intermediate.apply(recorded.slice(1));
  for (const table of tables)
    complete.verifyInstalledRows(table.name, await capture(db, table.name, table.columns));
  expect(baseline.rows("probe_row")).toEqual([]);
  expect(intermediate.rows("probe_parent")).toEqual([]);
});

it.each(
  [false, true].flatMap((reverse) =>
    [false, true].map((reverseBusiness) => ({ reverse, reverseBusiness })),
  ),
)(
  "orders BEFORE effects across nested business triggers and FK cascades (capture=$reverse, business=$reverseBusiness)",
  async ({ reverse, reverseBusiness }) => {
    const db = await setup(reverse, reverseBusiness);
    await root(db, async (tx) => {
      await tx.run(sql`INSERT INTO probe_parent VALUES('auto')`);
      await tx.run(sql`UPDATE probe_row SET value=value+10 WHERE id='auto-child'`);
    });
    const baseline = createRowProjection(tables, []);
    const first = await effects(db);
    expect(first.map((effect) => [effect.table, effect.op])).toEqual([
      ["probe_parent", "I"],
      ["probe_row", "I"],
      ["probe_row", "U"],
      ["probe_row", "U"],
      ["probe_row", "U"],
    ]);
    const child = first.filter((effect) => effect.table === "probe_row");
    expect(child[0].after!.value).toEqual(["integer", "1"]);
    for (let index = 1; index < child.length; index++)
      expect(child[index].before).toEqual(child[index - 1].after);
    // SQLite does not promise a relative order for sibling business triggers.
    // Both legal orders must retain each intermediate image and the final direct update.
    const changes = child
      .slice(1)
      .map((effect) => [effect.before!.value[1], effect.after!.value[1]]);
    expect([
      [
        ["1", "2"],
        ["2", "6"],
        ["6", "16"],
      ],
      [
        ["1", "3"],
        ["3", "4"],
        ["4", "14"],
      ],
    ]).toContainEqual(changes);
    const materialized = baseline.apply(first);
    expect(materialized.rows("probe_row")).toEqual(
      await capture(db, "probe_row", tables[1].columns),
    );
    await withTx(db, async (tx) => {
      await tx.run(sql`UPDATE probe_context SET mode='restore'`);
      await tx.run(sql`DELETE FROM probe_row`);
      await tx.run(sql`DELETE FROM probe_parent`);
      for (const table of tables) {
        for (const image of materialized.rows(table.name))
          await tx.run(statement(installationInsert(table.name, image)));
        materialized.verifyInstalledRows(table.name, await capture(tx, table.name, table.columns));
      }
      await tx.run(sql`UPDATE probe_context SET mode='record'`);
    });
    expect(await effects(db)).toEqual(first);
    await root(db, (tx) => tx.run(sql`DELETE FROM probe_parent WHERE id='auto'`));
    const all = await effects(db);
    expect(all.slice(first.length).map((effect) => [effect.table, effect.op])).toEqual([
      ["probe_parent", "D"],
      ["probe_row", "D"],
    ]);
    expect(baseline.apply(all).rows("probe_row")).toEqual([]);
    expect(baseline.apply(all).rows("probe_parent")).toEqual([]);
    expect(materialized.rows("probe_row")).toHaveLength(1);
    const corrupted = all.map((effect) => ({ ...effect }));
    corrupted[2].before = { ...corrupted[2].before!, value: ["text", "wrong storage class"] };
    expect(() => baseline.apply(corrupted)).toThrow("Before image mismatch");
    expect(() => baseline.apply([all[1], all[0]])).toThrow();
    expect(await capture(db, "probe_row", tables[1].columns)).toEqual([]);
  },
);

it("rejects unstamped writes, primary-key changes and unsupported values with clean rollback", async () => {
  const db = await setup();
  await expect(db.run(sql`INSERT INTO probe_row VALUES('raw',NULL,1)`)).rejects.toThrow();
  await root(db, (tx) => tx.run(sql`INSERT INTO probe_row VALUES('kept',NULL,1)`));
  const original = await effects(db);
  await expect(
    root(db, (tx) =>
      tx.run(sql`INSERT INTO probe_row VALUES('deferred-failure','absent-parent',1)`),
    ),
  ).rejects.toThrow();
  await expect(
    root(db, async (tx) => {
      await tx.run(sql`UPDATE probe_row SET value=2 WHERE id='kept'`);
      await tx.run(sql`UPDATE probe_row SET id='changed' WHERE id='kept'`);
    }),
  ).rejects.toThrow();
  for (const value of [sql`CAST(X'80' AS TEXT)`, sql`CAST('1e999' AS REAL)`]) {
    await expect(
      root(db, (tx) => tx.run(sql`INSERT INTO probe_row VALUES('unsupported',NULL,${value})`)),
    ).rejects.toThrow();
  }
  expect(await effects(db)).toEqual(original);
  expect(await query(db, sql`SELECT id,value FROM probe_row`)).toEqual([["kept", 1]]);
  expect(await query(db, sql`SELECT action_id,mode FROM probe_context`)).toEqual([
    [null, "record"],
  ]);
  await expect(db.run(sql`UPDATE probe_row SET value=3`)).rejects.toThrow();
});

it.each([
  { affinity: "INTEGER", value: ["real", "3ff0000000000000"] },
  { affinity: "REAL", value: ["real", "8000000000000000"] },
] as const)(
  "refuses activation when $affinity affinity changes storage class or REAL bits",
  async ({ affinity, value }) => {
    const db = await setup();
    await db.run(sql.raw(`CREATE TABLE probe_affinity(id TEXT PRIMARY KEY,value ${affinity})`));
    await db.run(sql`INSERT INTO probe_affinity VALUES('old',7)`);
    const before = await capture(db, "probe_affinity", ["id", "value"]);
    const projected: TaggedRow = { id: ["text", "new"], value };
    const target = createRowProjection(
      [{ name: "probe_affinity", columns: ["id", "value"], primaryKey: ["id"] }],
      [{ table: "probe_affinity", row: projected }],
    );
    await expect(
      withTx(db, async (tx) => {
        await tx.run(sql`DELETE FROM probe_affinity`);
        await tx.run(statement(installationInsert("probe_affinity", projected)));
        target.verifyInstalledRows(
          "probe_affinity",
          await capture(tx, "probe_affinity", ["id", "value"]),
        );
      }),
    ).rejects.toThrow("Installed row differs from projection");
    expect(await capture(db, "probe_affinity", ["id", "value"])).toEqual(before);
  },
);

it("keeps migrated fixtures independent across schema, data and connection changes", async () => {
  const first = await createTestDB();
  await first.run(sql`INSERT INTO namespace(id,name) VALUES('seed','Seed')`);
  await first.run(sql`CREATE TABLE fixture_only(id INTEGER)`);
  await first.run(sql`PRAGMA foreign_keys=OFF`);
  const second = await createTestDB();
  expect(await second.values(sql`SELECT id FROM namespace`)).toEqual([]);
  expect(
    await second.values(sql`SELECT name FROM sqlite_schema WHERE name='fixture_only'`),
  ).toEqual([]);
  expect((await second.values(sql`PRAGMA foreign_keys`))[0][0]).toBe(1);
  await second.run(sql`INSERT INTO namespace(id,name) VALUES('seed','Different')`);
  expect((await first.values(sql`SELECT name FROM namespace`))[0][0]).toBe("Seed");
});

it("includes empty tables and observes inserts and deletes in each recovery snapshot", async () => {
  const db = await createTestDB();
  await withTx(db, async (tx) => {
    const snapshot = () =>
      captureRecoveryDestinationRows(
        tx as unknown as Parameters<typeof captureRecoveryDestinationRows>[0],
        new Set(),
      );
    const empty = await snapshot();
    expect(empty.namespace).toEqual([]);
    expect(empty.card).toEqual([]);
    await tx.run(sql`INSERT INTO namespace(id,name) VALUES('n','New')`);
    expect((await snapshot()).namespace).toHaveLength(1);
    await tx.run(sql`DELETE FROM namespace`);
    expect(await snapshot()).toEqual(empty);
  });
});

it("captures REAL columns whose names overlap SQL helper aliases", async () => {
  const db = await setup();
  await db.run(sql`CREATE TABLE probe_names(id TEXT PRIMARY KEY,x,e,s,"quote""'",ord,k,v)`);
  const expected: TaggedRow = {
    id: ["text", "names"],
    x: encodeStorageValue({ type: "real", value: -Number.MIN_VALUE }),
    e: encodeStorageValue({ type: "real", value: -Math.PI }),
    s: encodeStorageValue({ type: "real", value: -0 }),
    "quote\"'": ["text", "escaped identifier"],
    ord: ["integer", "9223372036854775807"],
    k: ["blob", "00ff"],
    v: ["real", "3ff0000000000000"],
  };
  await db.run(statement(installationInsert("probe_names", expected)));
  expect(await capture(db, "probe_names", Object.keys(expected))).toEqual([expected]);
  const names = ["v", "ord", "k", "id"];
  const [[image]] = await query(db, sql.raw(`SELECT ${captureRowSql(names)} FROM probe_names`));
  expect(image).toBe(
    '{"v":["real","3ff0000000000000"],"ord":["integer","9223372036854775807"],"k":["blob","00ff"],"id":["text-utf8","6e616d6573"]}',
  );
});

it.each([
  ["positive", "1e999", "7ff0000000000000"],
  ["negative", "-1e999", "fff0000000000000"],
] as const)(
  "keeps %s infinity bits provisional while refusing finalized rows",
  async (_sign, value, bits) => {
    const db = await createTestDB();
    await db.run(sql`CREATE TABLE probe_infinity(value)`);
    await db.run(sql`INSERT INTO probe_infinity VALUES(CAST(${value} AS REAL))`);
    const image = String(
      (await db.values(sql.raw(`SELECT ${captureRowSql(["value"])} FROM probe_infinity`)))[0][0],
    );
    expect(JSON.parse(image)).toEqual({ value: ["real", bits] });
    expect(() => decodeCapturedRow(image)).toThrow("Non-finite REAL is unsupported");
  },
);

it("distinguishes protected infinity observations without decoding local metadata", async () => {
  const db = await createTestDB();
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent',CAST(X'ff00' AS TEXT),'workspace_relative',CAST('1e999' AS REAL))`,
  );
  const snapshot = () =>
    withTx(db, (tx) =>
      captureRecoveryDestinationRows(
        tx as unknown as Parameters<typeof captureRecoveryDestinationRows>[0],
        new Set(),
      ),
    );
  const positive = await snapshot();
  await db.run(sql`UPDATE taskspace_local SET last_seen_at=CAST('-1e999' AS REAL)`);
  const negative = await snapshot();
  expect(negative).not.toEqual(positive);
  await db.run(sql`UPDATE taskspace_local SET last_seen_at=CAST('1e999' AS REAL)`);
  expect(await snapshot()).toEqual(positive);
  expect(
    Array.from((await db.values(sql`SELECT typeof(path),hex(path) FROM taskspace_local`))[0]),
  ).toEqual(["text", "FF00"]);
});
