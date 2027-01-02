import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { UNDO_RECOVERY_WRITE_GUARDS_SQL } from "../../test-utils/legacy-migrations.js";
import { withTx, type Tx, type DB } from "@kozane/core/database";
import { applyMigrations, migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../test-utils/db.js";
import {
  capturedTables,
  captureApplicationRows,
  createCapturedWorkspace,
} from "../../test-utils/captured-workspace.js";
import { actionHistoryTableNames } from "../../../../core/src/actions/history-tables.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";

async function original(
  tx: Tx,
  id = "root",
  parent: string | null = null,
  root = "root",
  version = 3,
) {
  await tx.run(
    sql`INSERT INTO action(id,root_id,parent_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES(${id},${root},${parent},${id === root ? "system.compose" : "namespaces.create"},${version},'{}','{}','1:0','device','epoch',40)`,
  );
}
async function execution(
  tx: Tx,
  set = "origin",
  id = "root",
  parent: string | null = null,
  ord = 0,
) {
  await tx.run(
    sql`INSERT INTO action_execution VALUES(${set},${id},${parent},${id === "root" ? "system.compose" : "namespaces.create"},3,${ord},'{}','{}')`,
  );
}
async function effect(tx: Tx, set = "origin", ord = 0) {
  await tx.run(
    sql`INSERT INTO action_effect VALUES(${set},'root','child',${ord},'namespace','I','{"id":["text","n"]}',NULL,'{"id":["text","n"],"name":["text","Main"],"is_default":["integer","1"]}')`,
  );
}
async function pending(db: DB) {
  await withTx(db, async (tx) => {
    await original(tx);
    await original(tx, "child", "root");
    await tx.run(
      sql`INSERT INTO action_effect_set(id,root_id,source) VALUES('origin','root','origin')`,
    );
    await execution(tx);
  });
}
async function snapshot(db: DB) {
  const result: Record<string, unknown[]> = {};
  for (const name of actionHistoryTableNames) {
    const columns = (await db.values(sql.raw(`PRAGMA table_info("${name}")`))).map((row) =>
      String(row[1]),
    );
    result[name] = (
      await db.values(sql`SELECT ${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(name)}`)
    )
      .map((row) => row[0])
      .sort();
  }
  return result;
}
async function complete(db: DB) {
  await pending(db);
  await withTx(db, async (tx) => {
    await execution(tx, "origin", "child", "root", 1);
    await effect(tx);
    await tx.run(
      sql`UPDATE action_context SET root_id='root',action_id='child',effect_set_id='origin',next_ord=1,next_execution_ord=2`,
    );
    await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id='origin'`);
    await tx.run(
      sql`UPDATE action_context SET root_id=NULL,action_id=NULL,effect_set_id=NULL,next_ord=0,next_execution_ord=0`,
    );
  });
}

it("creates empty history and a clear context without activating capture or changing application coverage", async () => {
  const db = await createTestDB();
  expect(migrations.at(-1)!.idx).toBe(49);
  expect(capturedTables).toHaveLength(12);
  expect(sharedRecoveryPlan.loadOrder).toHaveLength(12);
  for (const table of sharedRecoveryPlan.loadOrder)
    expect(actionHistoryTableNames).not.toContain(table.name);
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES('ordinary','No active capture',1)`,
  );
  expect(
    await captureApplicationRows(db as unknown as Parameters<typeof captureApplicationRows>[0]),
  ).toHaveLength(1);
  expect((await db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(0);
  expect(
    (
      await db.values(
        sql`SELECT root_id,action_id,effect_set_id,next_ord,next_execution_ord,mode FROM action_context`,
      )
    )[0],
  ).toMatchObject({ 0: null, 1: null, 2: null, 3: 0, 4: 0, 5: "record" });
});

it("retains origin, rebase and authoritative executions without overwriting original records", async () => {
  const db = await createTestDB();
  await complete(db);
  const before = await snapshot(db);
  for (const source of ["rebase", "authoritative"] as const)
    await withTx(db, async (tx) => {
      await tx.run(
        sql`INSERT INTO action_effect_set(id,root_id,source) VALUES(${source},'root',${source})`,
      );
      await execution(tx, source);
      await tx.run(
        sql`UPDATE action_execution SET input='{"resolved":"different"}',generated='{"unused":true}' WHERE effect_set_id=${source}`,
      );
      await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id=${source}`);
    });
  const after = await snapshot(db);
  expect(after.action).toEqual(before.action);
  expect(after.action_effect).toEqual(before.action_effect);
  expect(
    (await db.values(sql`SELECT count(*) FROM action_effect_set WHERE complete=1`))[0][0],
  ).toBe(3);
  expect(
    (
      await db.values(sql`SELECT count(*) FROM action_execution WHERE effect_set_id='origin'`)
    )[0][0],
  ).toBe(2);
  expect(
    (
      await db.values(sql`SELECT count(*) FROM action_execution WHERE effect_set_id='rebase'`)
    )[0][0],
  ).toBe(1);
});

it("preserves populated history during shared restoration and refuses history in its isolated validator", async () => {
  const db = await createTestDB();
  const capture = await createCapturedWorkspace(
    db as unknown as Parameters<typeof createCapturedWorkspace>[0],
  );
  await complete(db);
  const before = await snapshot(db);
  await capture.restore(
    async () => (await createTestDB()) as unknown as Parameters<typeof createCapturedWorkspace>[0],
    [],
  );
  expect(await snapshot(db)).toEqual(before);
  await expect(
    capture.restore(async () => {
      const validation = await createTestDB();
      await complete(validation);
      return validation as unknown as Parameters<typeof createCapturedWorkspace>[0];
    }, []),
  ).rejects.toThrow("empty history");
  expect(await snapshot(db)).toEqual(before);
});

it.each([
  "UPDATE action SET input='{}' WHERE id='root'",
  "DELETE FROM action WHERE id='child'",
  "UPDATE action_effect_set SET complete=0 WHERE id='origin'",
  "DELETE FROM action_effect_set WHERE id='origin'",
  "UPDATE action_execution SET input='{}' WHERE effect_set_id='origin'",
  "DELETE FROM action_execution WHERE effect_set_id='origin'",
  "UPDATE action_effect SET after_image='{}' WHERE effect_set_id='origin'",
  "DELETE FROM action_effect WHERE effect_set_id='origin'",
  "INSERT INTO action_effect_set(id,root_id,source) VALUES('second-origin','root','origin')",
])("preserves completed history after refused mutation %s", async (statement) => {
  const db = await createTestDB();
  await complete(db);
  const before = await snapshot(db);
  await expect(withTx(db, (tx) => tx.run(sql.raw(statement)))).rejects.toThrow();
  expect(await snapshot(db)).toEqual(before);
});

it.each(["missing-root", "execution-gap", "effect-gap", "parent-order"])(
  "refuses %s publication and permits a corrected transaction",
  async (fault) => {
    const db = await createTestDB();
    await pending(db);
    const before = await snapshot(db);
    await expect(
      withTx(db, async (tx) => {
        if (fault === "missing-root")
          await tx.run(sql`DELETE FROM action_execution WHERE effect_set_id='origin'`);
        if (fault === "execution-gap") await execution(tx, "origin", "child", "root", 2);
        if (fault === "effect-gap") {
          await execution(tx, "origin", "child", "root", 1);
          await effect(tx, "origin", 1);
        }
        if (fault === "parent-order") {
          await original(tx, "later", "root");
          await execution(tx, "origin", "child", "later", 1);
          await execution(tx, "origin", "later", "root", 2);
        }
        await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id='origin'`);
      }),
    ).rejects.toThrow();
    expect(await snapshot(db)).toEqual(before);
    await withTx(db, async (tx) => {
      await execution(tx, "origin", "child", "root", 1);
      await effect(tx);
      await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id='origin'`);
    });
    expect((await db.values(sql`SELECT complete FROM action_effect_set`))[0][0]).toBe(1);
  },
);

it.each([
  "UPDATE action_context SET root_id='root',effect_set_id='missing'",
  "UPDATE action_context SET root_id='root',effect_set_id='origin',action_id='child'",
  "UPDATE action_context SET root_id='root',effect_set_id='origin',mode='restore'",
  "UPDATE action_context SET next_ord=-1",
  "UPDATE action_context SET mode='unsupported'",
  "DELETE FROM action_context",
  "INSERT INTO action_effect_set(id,root_id,source) VALUES('invalid','child','rebase')",
  "INSERT INTO action_execution VALUES('origin','child','root','namespaces.create',99,1,'{}','{}')",
  "UPDATE action SET input='not JSON' WHERE id='root'",
  "UPDATE action SET generated='not JSON' WHERE id='root'",
])("refuses inconsistent metadata %s without changing history", async (statement) => {
  const db = await createTestDB();
  await pending(db);
  const before = await snapshot(db);
  await expect(withTx(db, (tx) => tx.run(sql.raw(statement)))).rejects.toThrow();
  expect(await snapshot(db)).toEqual(before);
});

it("keeps effects append-only before publication and refuses local table images", async () => {
  const db = await createTestDB();
  await pending(db);
  await withTx(db, async (tx) => {
    await execution(tx, "origin", "child", "root", 1);
    await effect(tx);
  });
  const before = await snapshot(db);
  await expect(
    withTx(db, (tx) => tx.run(sql`UPDATE action_effect SET after_image='{}'`)),
  ).rejects.toThrow();
  await expect(withTx(db, (tx) => tx.run(sql`DELETE FROM action_effect`))).rejects.toThrow();
  await expect(
    withTx(db, (tx) =>
      tx.run(
        sql`INSERT INTO action_effect VALUES('origin','root','child',1,'taskspace_local','I','{"taskspace_id":["text","t"]}',NULL,'{}')`,
      ),
    ),
  ).rejects.toThrow();
  expect(await snapshot(db)).toEqual(before);
});

it.each(["publication", "commit"])(
  "rolls back application writes after failed history %s",
  async (stage) => {
    const db = await createTestDB();
    await pending(db);
    const before = await snapshot(db);
    await expect(
      withTx(db, async (tx) => {
        await tx.run(sql`INSERT INTO namespace(id,name) VALUES('rolled-back','Changed')`);
        if (stage === "commit") await execution(tx, "origin", "child", "missing-parent", 1);
        else {
          await execution(tx, "origin", "child", "root", 2);
          await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id='origin'`);
        }
      }),
    ).rejects.toThrow();
    expect(await snapshot(db)).toEqual(before);
    expect(await db.values(sql`SELECT id FROM namespace`)).toEqual([]);
  },
);

it.each([
  "INSERT OR REPLACE INTO action(id,root_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES('root','root','system.compose',3,'{}','{}','1:0','device','epoch',40)",
  "INSERT OR REPLACE INTO action_effect_set(id,root_id,source) VALUES('origin','root','rebase')",
  "INSERT OR REPLACE INTO action_effect_set(id,root_id,source) VALUES('replacement-origin','root','origin')",
  "INSERT OR REPLACE INTO action_execution VALUES('origin','root',NULL,'system.compose',3,0,'{}','{}')",
  "INSERT OR REPLACE INTO action_effect VALUES('origin','root','child',0,'namespace','I','{\"id\":[\"text\",\"n\"]}',NULL,'{}')",
  "INSERT OR REPLACE INTO action_context(singleton) VALUES(1)",
  "INSERT OR IGNORE INTO action_effect_set(id,root_id,source) VALUES('origin','root','origin')",
])(
  "refuses replacement and ignored writes with recursive triggers disabled: %s",
  async (statement) => {
    const db = await createTestDB();
    await complete(db);
    await db.run(sql`PRAGMA recursive_triggers=OFF`);
    const before = await snapshot(db);
    await expect(withTx(db, (tx) => tx.run(sql.raw(statement)))).rejects.toThrow();
    expect(await snapshot(db)).toEqual(before);
  },
);

it("preserves exact large first-record sequences without number decoding", async () => {
  const db = await createTestDB();
  await withTx(db, async (tx) => {
    await tx.run(
      sql`INSERT INTO action(seq,id,root_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES(9007199254740993,'large','large','system.compose',3,'{}','{}','1:0','d','e',40)`,
    );
  });
  expect((await db.values(sql`SELECT CAST(seq AS TEXT),typeof(seq) FROM action`))[0]).toMatchObject(
    { 0: "9007199254740993", 1: "integer" },
  );
});

it("upgrades schema 39 without changing existing application or local values", async () => {
  const db = await createTestDB();
  await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES('keep','Keep',1)`);
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('orphan','local/keep','workspace_relative',9223372036854775807)`,
  );
  for (const statement of UNDO_RECOVERY_WRITE_GUARDS_SQL) await db.run(sql.raw(statement));
  for (const name of [
    "recovery_materialization",
    "recovery_epoch_activation",
    "action_capture_scope",
    "recovery_write_block",
    "recovery_materialization_installation",
    "action_context",
    "action_effect",
    "action_execution",
    "action_effect_set",
    "action",
  ])
    await db.run(sql.raw(`DROP TABLE "${name}"`));
  const latest = migrations.find((record) => record.idx === 40)!;
  await db.run(sql`DELETE FROM __drizzle_migrations WHERE created_at>=${latest.when}`);
  await applyMigrations(db);
  expect((await db.values(sql`SELECT name FROM namespace`))[0][0]).toBe("Keep");
  expect((await db.values(sql`SELECT CAST(last_seen_at AS TEXT) FROM taskspace_local`))[0][0]).toBe(
    "9223372036854775807",
  );
  expect((await db.values(sql`SELECT count(*) FROM action_context`))[0][0]).toBe(1);
  expect((await db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(0);
});
it("upgrades schema 40 with exact existing history and no materialization authority", async () => {
  const db = await createTestDB(),
    migration = migrations.find((record) => record.idx === 41)!;
  await db.run(
    sql`INSERT INTO action(seq,id,root_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES(9007199254740993,'legacy','legacy','system.compose',3,'{}','{}','clock','device','epoch',40)`,
  );
  const read = () =>
      db.values(sql`SELECT CAST(seq AS TEXT),id,input,generated,schema_ver FROM action`),
    before = await read();
  for (const statement of UNDO_RECOVERY_WRITE_GUARDS_SQL) await db.run(sql.raw(statement));
  await db.run(sql`DROP TABLE recovery_materialization_installation`);
  await db.run(sql`DROP TABLE recovery_materialization`);
  await db.run(sql`DROP TABLE recovery_epoch_activation`);
  await db.run(sql`DROP TABLE action_capture_scope`);
  await db.run(sql`DROP TABLE recovery_write_block`);
  await db.run(sql`DELETE FROM __drizzle_migrations WHERE created_at>=${migration.when}`);
  expect((await applyMigrations(db)).appliedIds).toEqual(
    migrations.filter((record) => record.idx >= 41).map((record) => record.id),
  );
  expect(await read()).toEqual(before);
  expect(
    (await db.values(sql`SELECT count(*) FROM recovery_materialization_installation`))[0][0],
  ).toBe(0);
  expect((await db.values(sql`SELECT count(*) FROM recovery_write_block`))[0][0]).toBe(0);
});
