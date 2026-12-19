import { sql } from "drizzle-orm";
import { withTx, type DB } from "@kozane/core/database";

/** Deliberately bypass admission to test exact validation of corrupted staged rows.
 * Business triggers stay installed, and guard definitions return in the same transaction.
 */
export function unloggedSharedWrite(db: DB, statement: ReturnType<typeof sql>) {
  return withTx(db, async (tx) => {
    const guards = await tx.values(sql`SELECT name,sql FROM sqlite_schema
      WHERE type='trigger' AND (name GLOB 'action_workspace_guard_*'
        OR name GLOB 'recovery_write_block_*') ORDER BY name`);
    for (const row of guards) await tx.run(sql`DROP TRIGGER ${sql.identifier(String(row[0]))}`);
    await tx.run(statement);
    for (const row of guards) await tx.run(sql.raw(String(row[1])));
  });
}
