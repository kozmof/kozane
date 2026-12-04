import { withReadTx, type DB } from "@kozane/core/database";
import { captureRecoveryDestinationRows } from "../../../core/src/actions/recovery-destination.js";

export const malformedMigrationTimestamps = (["fresh", "matching retry"] as const).flatMap(
  (phase) =>
    [
      "9007199254740993",
      "9223372036854775807",
      "-9223372036854775808",
      "1.5",
      "X'313233'",
      "NULL",
    ].map((value) => [phase, value] as const),
);

/** Preserve exact SQL evidence without decoding unsafe timestamps or opaque local observations. */
export function recoveryDestinationEvidence(db: DB) {
  return withReadTx(db, (tx) =>
    captureRecoveryDestinationRows(
      tx as unknown as Parameters<typeof captureRecoveryDestinationRows>[0],
      new Set(),
    ),
  );
}
