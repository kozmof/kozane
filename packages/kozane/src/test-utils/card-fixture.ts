/** Card setup and local storage edits for tests without an enrolled host. */
import { withTx, type DB, type Tx, type ServiceContext } from "../db/database.js";
import type { Tx as SourceTx } from "../../../core/src/database.js";
import { createInTx, updateInTx } from "../../../core/src/services/internal/cards.js";
import { completeImageUploadsInTx } from "../db/api/image-upload.js";
import { requireUnboundFixture, requireUnrecordedFixture } from "./unrecorded-fixture.js";

/** The native crash worker owns commit and its acknowledged interruption boundary. */
export async function createFixtureCardInTx(
  db: DB,
  tx: Tx,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  await requireUnrecordedFixture(db, tx, "Card");
  const result = await createInTx(tx as unknown as SourceTx, context, namespaceId, body);
  await requireUnrecordedFixture(db, tx, "Card");
  await completeImageUploadsInTx(tx);
  await requireUnrecordedFixture(db, tx, "Card");
  return result;
}

/** Keep shared creation and upload completion in the same owning fixture transaction. */
export async function seedCard(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  requireUnboundFixture(db, "Card");
  return withTx(db, (tx) => createFixtureCardInTx(db, tx, context, namespaceId, body));
}

/** Exercise local upload storage with shared edits in the owning fixture transaction. */
export async function updateFixtureCard(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  cardId: string,
  body: Record<string, unknown>,
) {
  requireUnboundFixture(db, "Card");
  return withTx(db, async (tx) => {
    await requireUnrecordedFixture(db, tx, "Card");
    const result = await updateInTx(tx as unknown as SourceTx, context, namespaceId, cardId, body);
    await requireUnrecordedFixture(db, tx, "Card");
    await completeImageUploadsInTx(tx);
    await requireUnrecordedFixture(db, tx, "Card");
    return result;
  });
}
