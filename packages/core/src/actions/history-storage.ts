import { sql } from "drizzle-orm";
import type { Tx, ReadTx } from "../database.js";

/** An isolated validation database has no retained history and one clear default context. */
export async function hasEmptyActionHistory(db: Tx | ReadTx): Promise<boolean> {
  const rows = await db.values(sql`SELECT
    NOT EXISTS(SELECT 1 FROM action) AND
    NOT EXISTS(SELECT 1 FROM action_effect_set) AND
    NOT EXISTS(SELECT 1 FROM action_execution) AND
    NOT EXISTS(SELECT 1 FROM action_effect) AND
    (SELECT count(*) FROM action_context)=1 AND
    EXISTS(SELECT 1 FROM action_context WHERE singleton=1 AND root_id IS NULL AND action_id IS NULL AND effect_set_id IS NULL AND next_ord=0 AND next_execution_ord=0 AND mode='record')`);
  return Number(rows[0]?.[0]) === 1;
}
