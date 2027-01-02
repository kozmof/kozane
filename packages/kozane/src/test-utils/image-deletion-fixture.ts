/** Low-level filesystem fault fixtures. Managed shared deletion uses captured service actions. */
import { withTx, type DB, type Tx } from "../db/database.js";
import { prepareImageDeletion } from "../lib/server/image-assets.js";

import { requireUnboundFixture, requireUnrecordedFixture } from "./unrecorded-fixture.js";

type DeletionScope = Parameters<ReturnType<typeof prepareImageDeletion>["capture"]>[1];
/** Refuse managed, enrolled, recorded and recovery databases before fixture callbacks or queue publication. */
export async function withUnrecordedImageDeletionFixture<T>(
  root: string | null,
  db: DB,
  removeCards: (tx: Tx, capture: (scope: DeletionScope) => Promise<void>) => Promise<T>,
): Promise<T> {
  requireUnboundFixture(db, "Image deletion");
  const deletion = prepareImageDeletion(root, db);
  const result = await withTx(db, async (tx) => {
    await requireUnrecordedFixture(db, tx, "Image deletion");
    const result = await removeCards(tx, (scope) => deletion.capture(tx, scope));
    await requireUnrecordedFixture(db, tx, "Image deletion");
    await deletion.complete(tx);
    await requireUnrecordedFixture(db, tx, "Image deletion");
    return result;
  });
  await deletion.committed();
  return result;
}
