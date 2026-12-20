/** Card setup and local storage edits for tests without an enrolled host. */
import { withTx, type DB, type ServiceContext } from "../db/database.js";
import { createInTx, updateInTx } from "../services/cards.js";

/** Keep shared creation and upload completion in the same owning fixture transaction. */
export function seedCard(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withTx(db, (tx) => createInTx(tx, context, namespaceId, body));
}

/** Exercise local upload storage with shared edits in the owning fixture transaction. */
export function updateFixtureCard(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  cardId: string,
  body: Record<string, unknown>,
) {
  return withTx(db, (tx) => updateInTx(tx, context, namespaceId, cardId, body));
}
