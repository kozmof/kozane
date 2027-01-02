import { sql } from "drizzle-orm";
import type { Tx, ReadTx } from "../database.js";

/** Probe the current transaction before preparing expensive row encoders for sparse tables.
 * Callers supply canonical table names and consume the result before any writes. */
export async function populatedTables(
  tx: Tx | ReadTx,
  tables: readonly { readonly name: string }[],
  schema?: "main",
) {
  const populated = new Set<string>();
  if (!tables.length) return populated;
  const prefix = schema === "main" ? sql`main.` : sql``;
  const probes = tables.map(
    ({ name }) => sql`EXISTS(SELECT 1 FROM ${prefix}${sql.identifier(name)})`,
  );
  const rows = await tx.values(sql`SELECT ${sql.join(probes, sql`,`)}`);
  if (rows.length !== 1 || rows[0].length !== tables.length)
    throw Error("Incomplete table presence result");
  for (const [i, table] of tables.entries()) {
    const value = rows[0][i];
    if (value === 1 || value === 1n) populated.add(table.name);
    else if (value !== 0 && value !== 0n) throw Error("Invalid table presence result");
  }
  return populated;
}
