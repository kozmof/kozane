/** Admission for raw filesystem fixtures that run before recording or enrollment. */
import { sql } from "drizzle-orm";
import type { DB, Tx } from "../db/database.js";
import { serviceActionHost, serviceWorkspaceFile } from "../db/service-action-host.js";
import { actionHistoryTableNames } from "../../../core/src/actions/history-tables.js";
import { recoveryDestinationTableNames } from "../../../core/src/actions/local-tables.js";

type Fixture = "Card" | "Image deletion";
export function requireUnboundFixture(db: DB, fixture: Fixture) {
  if (serviceWorkspaceFile(db) || serviceActionHost(db))
    throw Error(`${fixture} fixtures require an unbound database`);
}

export async function requireUnrecordedFixture(db: DB, tx: Tx, fixture: Fixture) {
  requireUnboundFixture(db, fixture);
  const tables = [
    ...actionHistoryTableNames.filter((name) => name !== "action_context"),
    ...recoveryDestinationTableNames,
  ];
  const observed = await tx.values(
    sql`${sql.join(
      tables.map((table) => sql`SELECT 1 FROM ${sql.identifier(table)}`),
      sql` UNION ALL `,
    )} LIMIT 1`,
  );
  if (observed.length)
    throw Error(
      `${fixture} fixtures require an unenrolled database without recorded history or recovery authority`,
    );
  requireUnboundFixture(db, fixture);
}
