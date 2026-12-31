import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import { captureApplicationRows, capturedTables } from "../../test-utils/action-tables.js";
import { validateApplicationProjection } from "../../test-utils/action-validation.js";
import { createRowProjection } from "../../../../core/src/actions/projection.js";
import { validateSharedRecoveryProjection } from "../../../../core/src/actions/shared-recovery.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import type { DB } from "../../../../core/src/database.js";
import { namespaceTable } from "../../../../core/src/schema.js";
import { captureLocalRecoverySnapshot } from "../../../../core/src/actions/local-recovery.js";
import { validateLocalRecoverySnapshot } from "../../../../core/src/actions/local-recovery-validation.js";

const database = async (sharedConnection = false) =>
  (await createTestDB(undefined, { sharedConnection })) as unknown as DB;
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
async function state(db: DB) {
  const schema = (
    await db.values(sql`SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY type,name`)
  ).map((row) => Array.from(row));
  const rows: Record<string, string[]> = {};
  for (const table of await db.values(
    sql`SELECT name FROM main.sqlite_schema WHERE type='table' ORDER BY name`,
  )) {
    const name = String(table[0]);
    const columns = (await db.values(sql.raw(`PRAGMA main.table_info(${quote(name)})`))).map(
      (row) => String(row[1]),
    );
    rows[name] = (
      await db.values(sql.raw(`SELECT ${captureRowSql(columns)} FROM main.${quote(name)}`))
    )
      .map((row) => String(row[0]))
      .sort();
  }
  return { schema, rows };
}
async function fixture(kind: "prototype" | "shared" | "local") {
  const source = await database();
  await source.insert(namespaceTable).values({ id: "n", name: "Source", isDefault: true });
  const identity = {
    workspaceId: "w",
    deviceId: "d",
    epochId: "e",
    checkpointId: "c",
    schemaId: migrations.at(-1)!.id,
  };
  const selection = { baselineId: "baseline", effectSetIds: [] };
  if (kind === "local")
    await source.run(
      sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9007199254740993)`,
    );
  const local =
    kind === "local"
      ? await captureLocalRecoverySnapshot(source, identity, async () => selection)
      : undefined;
  const rows = await captureApplicationRows(source);
  const target = createRowProjection(capturedTables, rows);
  const projection = {
    version: 1,
    rowEncodingVersion: 1,
    schemaId: migrations.at(-1)!.id,
    tables: capturedTables.map(({ name }) => ({
      name,
      rows: rows.filter((row) => row.table === name).map((row) => row.row),
    })),
  };
  // Tests plant temporary objects that the validation transaction must refuse.
  const validation = await database(true);
  const validate = () =>
    kind === "prototype"
      ? validateApplicationProjection(async () => validation, target)
      : kind === "shared"
        ? validateSharedRecoveryProjection(async () => validation, projection)
        : validateLocalRecoverySnapshot(async () => validation, local!, identity);
  const unchanged = async () => {
    expect(await captureApplicationRows(source)).toEqual(rows);
    if (local)
      expect(await captureLocalRecoverySnapshot(source, identity, async () => selection)).toEqual(
        local,
      );
  };
  return { source, rows, validation, validate, unchanged };
}

const temporaryObjects = [
  ["table", "CREATE TEMP TABLE preflight_scratch(value)"],
  ["view", "CREATE TEMP VIEW preflight_view AS SELECT 1 AS value"],
  [
    "trigger",
    "CREATE TEMP TRIGGER preflight_trigger AFTER INSERT ON main.namespace BEGIN SELECT 1; END",
  ],
  ["migration shadow", "CREATE TEMP TABLE __drizzle_migrations(id,hash,created_at)"],
] as const;
const damagedHistory = [
  ["empty history", "DELETE FROM __drizzle_migrations"],
  [
    "pending history",
    "DELETE FROM __drizzle_migrations WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)",
  ],
  [
    "gap",
    "DELETE FROM __drizzle_migrations WHERE created_at=(SELECT created_at FROM __drizzle_migrations ORDER BY created_at LIMIT 1 OFFSET 1)",
  ],
  [
    "changed hash",
    "UPDATE __drizzle_migrations SET hash='changed' WHERE created_at=(SELECT min(created_at) FROM __drizzle_migrations)",
  ],
  [
    "duplicate",
    "INSERT INTO __drizzle_migrations(hash,created_at) SELECT hash,created_at FROM __drizzle_migrations ORDER BY created_at LIMIT 1",
  ],
  [
    "unknown migration",
    "INSERT INTO __drizzle_migrations(hash,created_at) VALUES('future',9007199254740991)",
  ],
  [
    "unsafe timestamp",
    "UPDATE __drizzle_migrations SET created_at=9007199254740993 WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)",
  ],
  [
    "timestamp storage class",
    "UPDATE __drizzle_migrations SET created_at=CAST(created_at AS BLOB) WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)",
  ],
] as const;

for (const kind of ["prototype", "shared", "local"] as const) {
  it.each(temporaryObjects)(
    `${kind} validation refuses a temporary %s before loading rows`,
    async (_name, statement) => {
      const f = await fixture(kind);
      await f.validation.run(sql.raw(statement));
      const before = await state(f.validation);
      await expect(f.validate()).rejects.toThrow(/temporary schema objects/);
      expect(await state(f.validation)).toEqual(before);
      await f.unchanged();
    },
  );

  it(`${kind} validation refuses an otherwise canonical temporary shadow and permits a clean retry`, async () => {
    const f = await fixture(kind);
    const definition = (
      await f.validation.values(sql`SELECT sql FROM main.sqlite_schema WHERE name='namespace'`)
    )[0][0];
    await f.validation.run(
      sql.raw(String(definition).replace(/^CREATE TABLE/i, "CREATE TEMP TABLE")),
    );
    const before = await state(f.validation);
    await expect(f.validate()).rejects.toThrow(/temporary schema objects/);
    expect(await state(f.validation)).toEqual(before);
    await f.validation.run(sql`DROP TABLE IF EXISTS temp.namespace`);
    await f.validate();
    const loaded = await captureApplicationRows(f.validation);
    expect(loaded).toEqual(kind === "prototype" ? f.rows : []);
    await f.unchanged();
  });

  it.each(damagedHistory)(
    `${kind} validation refuses %s without changing validation evidence`,
    async (_name, statement) => {
      const f = await fixture(kind);
      await f.validation.run(sql.raw(statement));
      const before = await state(f.validation);
      await expect(f.validate()).rejects.toThrow(/migration/i);
      expect(await state(f.validation)).toEqual(before);
      await f.unchanged();
    },
  );
}
