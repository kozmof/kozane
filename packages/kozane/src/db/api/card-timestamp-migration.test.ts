import { expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import { UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL } from "../../test-utils/legacy-migrations.js";
import { captureApplicationRows, capturedTables } from "../../test-utils/action-tables.js";
import { withMigration, withTx, type DB } from "../../../../core/src/database.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import {
  applyMigrations,
  validateDatabaseMigrationHistory,
} from "../../../../core/src/migrations/apply.js";
import {
  parseSharedRecoveryProjection,
  writeSharedRecoveryProjection,
} from "../../../../core/src/actions/shared-recovery.js";

const migration = migrations.find(({ idx }) => idx === 46)!;
const pendingMigrationIds = migrations
  .filter(({ idx }) => idx >= migration.idx)
  .map(({ id }) => id);
const legacyTrigger = migrations[19].statements.find((statement) =>
  statement.includes("CREATE TRIGGER `card_stamp_missing_timestamps`"),
)!;
const message = "card timestamps require explicit nonzero integer seconds";
const values = async (db: DB, query: SQL) => (await db.values(query)).map((row) => Array.from(row));

async function refuse(write: Promise<unknown>) {
  const error = await write.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  const messages = (cause: unknown): string =>
    cause instanceof Error ? `${cause.message} ${messages(cause.cause)}` : "";
  expect(messages(error)).toContain(message);
}

async function fixture() {
  const db = (await createTestDB()) as unknown as DB;
  await db.run(sql`INSERT INTO namespace(id,name) VALUES('n','Namespace')`);
  await db.run(sql`INSERT INTO partition(id,namespace_id,name) VALUES('p','n','Partition')`);
  await db.run(sql`INSERT INTO layer(id,namespace_id,name) VALUES('l','n','Layer')`);
  return db;
}
async function insert(db: DB, created: string, updated: string) {
  return db.run(
    sql.raw(
      `INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('c','p','l','Content',${created},${updated})`,
    ),
  );
}
const trigger = (db: DB) =>
  values(
    db,
    sql`SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='card_stamp_missing_timestamps'`,
  );

it.each(["created_at", "updated_at", "both"])(
  "refuses omitted %s timestamps without allocating a clock",
  async (missing) => {
    const db = await fixture(),
      before = await captureApplicationRows(db);
    const fields =
      missing === "both" ? "" : `,${missing === "created_at" ? "updated_at" : "created_at"}`;
    const supplied = missing === "both" ? "" : ",123";
    await refuse(
      db.run(
        sql.raw(
          `INSERT INTO card(id,partition_id,layer_id,content${fields}) VALUES('c','p','l','Content'${supplied})`,
        ),
      ),
    );
    expect(await captureApplicationRows(db)).toEqual(before);
    const definition = String((await trigger(db))[0][0]);
    expect(definition).toContain("BEFORE INSERT");
    expect(definition).not.toContain("unixepoch");
  },
);

it.each(["0", "123.5", "'invalid'", "x'00'"])(
  "refuses invalid record-mode timestamp %s without changing earlier rows",
  async (value) => {
    for (const column of ["created_at", "updated_at"]) {
      const db = await fixture(),
        before = await captureApplicationRows(db);
      await refuse(
        insert(
          db,
          column === "created_at" ? value : "123",
          column === "updated_at" ? value : "123",
        ),
      );
      expect(await captureApplicationRows(db)).toEqual(before);
    }
  },
);

it("preserves explicit negative and signed 64-bit timestamps without a JavaScript date conversion", async () => {
  const db = await fixture();
  await insert(db, "-9223372036854775808", "9223372036854775807");
  expect(
    await values(
      db,
      sql`SELECT typeof(created_at),CAST(created_at AS TEXT),typeof(updated_at),CAST(updated_at AS TEXT) FROM card`,
    ),
  ).toEqual([["integer", "-9223372036854775808", "integer", "9223372036854775807"]]);
});

it.each(["restore", "migrate"] as const)(
  "preserves historical zero timestamps in trusted %s mode and restores validation afterward",
  async (mode) => {
    const db = await fixture();
    await withTx(db, async (tx) => {
      await tx.run(sql`UPDATE action_context SET mode=${mode} WHERE singleton=1`);
      await tx.run(
        sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('historical','p','l','History',0,-9223372036854775808)`,
      );
      await tx.run(sql`UPDATE action_context SET mode='record' WHERE singleton=1`);
    });
    await db.run(sql`UPDATE card SET content='Changed' WHERE id='historical'`);
    expect(
      await values(db, sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`),
    ).toEqual([["0", "-9223372036854775808"]]);
    await refuse(insert(db, "0", "0"));
    expect(await values(db, sql`SELECT mode FROM action_context`)).toEqual([["record"]]);
  },
);

it("rolls back failed trusted loading without leaving restore mode or partial rows", async () => {
  const db = await fixture(),
    before = await captureApplicationRows(db),
    definition = await trigger(db);
  await expect(
    withTx(db, async (tx) => {
      await tx.run(sql`UPDATE action_context SET mode='restore' WHERE singleton=1`);
      await tx.run(
        sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('historical','p','l','History',0,0)`,
      );
      throw new Error("Interrupted restoration");
    }),
  ).rejects.toThrow("Interrupted restoration");
  expect(await captureApplicationRows(db)).toEqual(before);
  expect(await trigger(db)).toEqual(definition);
  expect(await values(db, sql`SELECT mode FROM action_context`)).toEqual([["record"]]);
  await refuse(insert(db, "0", "0"));
});

it.each([false, true])(
  "upgrades populated schema 45 without rewriting timestamps (fail first=%s)",
  async (failFirst) => {
    const db = await fixture();
    // Remove later authority before reinstating the exact schema-45 trigger and ledger.
    await withMigration(db, async () => [
      ...UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL.map((text) => ({ sql: text, args: [] })),
      { sql: "DROP TRIGGER card_stamp_missing_timestamps", args: [] },
      { sql: legacyTrigger, args: [] },
      { sql: "DELETE FROM __drizzle_migrations WHERE created_at>=?", args: [migration.when] },
    ]);
    await insert(db, "123", "456");
    await db.run(sql`UPDATE card SET created_at=0,updated_at=9223372036854775807 WHERE id='c'`);
    const before = await captureApplicationRows(db),
      oldTrigger = await trigger(db);
    expect(
      (await validateDatabaseMigrationHistory(db, "prefix")).pending.map(({ id }) => id),
    ).toEqual(pendingMigrationIds);
    if (failFirst) {
      await db.run(
        sql.raw(
          `CREATE TRIGGER reject_timestamp_migration BEFORE INSERT ON __drizzle_migrations WHEN NEW.created_at=${migration.when} BEGIN SELECT RAISE(ABORT,'Interrupted migration'); END`,
        ),
      );
      await expect(applyMigrations(db)).rejects.toThrow();
      expect(await captureApplicationRows(db)).toEqual(before);
      expect(await trigger(db)).toEqual(oldTrigger);
      expect(
        (await validateDatabaseMigrationHistory(db, "prefix")).pending.map(({ id }) => id),
      ).toEqual(pendingMigrationIds);
      await db.run(sql`DROP TRIGGER reject_timestamp_migration`);
    }
    expect((await applyMigrations(db)).appliedIds).toEqual(pendingMigrationIds);
    expect(await captureApplicationRows(db)).toEqual(before);
    expect(String((await trigger(db))[0][0])).toContain(message);
    expect((await applyMigrations(db)).appliedIds).toEqual([]);
    await refuse(insert(db, "0", "0"));
  },
);

it.each([false, true])(
  "installs exact historical rows and restores the guard (rollback=%s)",
  async (rollback) => {
    const source = await fixture();
    await withTx(source, async (tx) => {
      await tx.run(sql`UPDATE action_context SET mode='restore' WHERE singleton=1`);
      await tx.run(
        sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('historical','p','l','History',0,9007199254740993)`,
      );
      await tx.run(sql`UPDATE action_context SET mode='record' WHERE singleton=1`);
    });
    const rows = await captureApplicationRows(source);
    const projection = parseSharedRecoveryProjection({
      version: 1,
      rowEncodingVersion: 1,
      schemaId: migrations.at(-1)!.id,
      tables: capturedTables.map(({ name }) => ({
        name,
        rows: rows.filter((row) => row.table === name).map((row) => row.row),
      })),
    });
    const destination = (await createTestDB()) as unknown as DB;
    const definition = await trigger(destination);
    const load = () =>
      withTx(destination, async (tx) => {
        await writeSharedRecoveryProjection(tx, projection);
        if (rollback) throw new Error("Interrupted installation");
      });
    if (rollback) {
      await expect(load()).rejects.toThrow("Interrupted installation");
      expect(await captureApplicationRows(destination)).toEqual([]);
    } else {
      await load();
      expect(await captureApplicationRows(destination)).toEqual(rows);
      await refuse(insert(destination, "0", "0"));
    }
    expect(await trigger(destination)).toEqual(definition);
    expect(await dbContext(destination)).toEqual([["record"]]);
  },
);

const dbContext = (db: DB) => values(db, sql`SELECT mode FROM action_context`);
