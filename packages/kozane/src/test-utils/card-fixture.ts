/** Seed cards in tests that exercise local storage or deletion without an enrolled host. */
import { withTx, type DB, type ServiceContext } from "../db/database.js";
import { createInTx } from "../services/cards.js";

/** Keep shared creation and upload completion in the same owning fixture transaction. */
export function seedCard(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withTx(db, (tx) => createInTx(tx, context, namespaceId, body));
}
