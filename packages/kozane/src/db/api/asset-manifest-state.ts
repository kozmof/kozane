import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "../database.js";
import { localAssetManifestTable } from "../schema.js";

export type AssetManifestRecord = typeof localAssetManifestTable.$inferSelect;

/** Bind immutable intent, progress and the explicit release decision. */
export function assetManifestIdentity(row: AssetManifestRecord) {
  return and(
    eq(localAssetManifestTable.ownerKind, row.ownerKind),
    eq(localAssetManifestTable.ownerId, row.ownerId),
    eq(localAssetManifestTable.manifest, row.manifest),
    eq(localAssetManifestTable.state, row.state),
    eq(localAssetManifestTable.createdAt, row.createdAt),
    row.verifiedAt === null
      ? isNull(localAssetManifestTable.verifiedAt)
      : eq(localAssetManifestTable.verifiedAt, row.verifiedAt),
    row.releasedAt === null
      ? isNull(localAssetManifestTable.releasedAt)
      : eq(localAssetManifestTable.releasedAt, row.releasedAt),
    row.releaseReason === null
      ? isNull(localAssetManifestTable.releaseReason)
      : eq(localAssetManifestTable.releaseReason, row.releaseReason),
  );
}

/** Filter before decoding changed timestamps, after every publication trigger has run. */
export async function readAssetManifestReceipt(tx: Tx, expected: AssetManifestRecord) {
  if (
    ![expected.createdAt, expected.verifiedAt, expected.releasedAt].every(
      (date) => date === null || Number.isSafeInteger(date.getTime()),
    )
  )
    throw new Error("Asset manifest timestamps cannot be represented safely");
  const record = await tx
    .select()
    .from(localAssetManifestTable)
    .where(assetManifestIdentity(expected))
    .get();
  if (!record) throw new Error("Asset manifest publication changed or is missing");
  return record;
}
