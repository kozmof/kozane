/** Low-level filesystem fault fixtures. Managed shared deletion uses captured service actions. */
import { sql } from "drizzle-orm";
import { withTx, type DB, type Tx } from "../db/database.js";
import { serviceActionHost, serviceWorkspaceFile } from "../db/service-action-host.js";
import { prepareImageDeletion } from "../lib/server/image-assets.js";
import { actionHistoryTableNames } from "../../../core/src/actions/history-tables.js";
import { recoveryDestinationTableNames } from "../../../core/src/actions/local-tables.js";

type DeletionScope = Parameters<ReturnType<typeof prepareImageDeletion>["capture"]>[1];
function requireUnbound(db: DB) {
  if (serviceWorkspaceFile(db) || serviceActionHost(db))
    throw Error("Image deletion fixtures require an unbound database");
}
async function requireUnrecorded(db: DB, tx: Tx) {
  requireUnbound(db);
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
      "Image deletion fixtures require an unenrolled database without recorded history or recovery authority",
    );
  requireUnbound(db);
}

/** Refuse managed, enrolled, recorded and recovery databases before fixture callbacks or queue publication. */
export async function withUnrecordedImageDeletionFixture<T>(
  root: string | null,
  db: DB,
  removeCards: (tx: Tx, capture: (scope: DeletionScope) => Promise<void>) => Promise<T>,
): Promise<T> {
  requireUnbound(db);
  const deletion = prepareImageDeletion(root, db);
  const result = await withTx(db, async (tx) => {
    await requireUnrecorded(db, tx);
    const result = await removeCards(tx, (scope) => deletion.capture(tx, scope));
    await requireUnrecorded(db, tx);
    await deletion.complete(tx);
    await requireUnrecorded(db, tx);
    return result;
  });
  await deletion.committed();
  return result;
}
