/** Bind capture admission and authority receipts without changing durable epoch records. */
import { sql } from "drizzle-orm";
import type { Tx, ReadTx } from "../database.js";
import { migrations } from "../generated/migrations.js";
import { parseLocalRecoveryIdentity } from "./local-recovery.js";

export async function recoveryEpochReceipt(tx: Tx) {
  const result = [];
  for (const [table, time] of [
    ["recovery_epoch_activation", "activated_at"],
    ["recovery_write_block", "blocked_at"],
    ["recovery_materialization_installation", "installed_at"],
  ] as const) {
    const rows = await tx.values(
      sql`SELECT descriptor,typeof(${sql.identifier(time)}),CAST(${sql.identifier(time)} AS TEXT),CAST(id AS TEXT) FROM ${sql.identifier(table)} ORDER BY id`,
    );
    result.push(rows.map((row) => [row[0], row[1], row[2], row[3]]));
  }
  const schema = await tx.values(
    sql`SELECT typeof(schema_ver),CAST(schema_ver AS TEXT) FROM recovery_epoch_activation ORDER BY id`,
  );
  return JSON.stringify([result, schema.map((row) => [row[0], row[1]])]);
}
export async function requireRecoveryCaptureAdmission(
  tx: Tx | ReadTx,
  metadata: { deviceId: string; epochId: string; schemaVersion: number },
  source: string,
) {
  const blocks = await tx.values(sql`SELECT descriptor FROM recovery_write_block`),
    active = await tx.values(
      sql`SELECT descriptor,typeof(schema_ver),CAST(schema_ver AS TEXT) FROM recovery_epoch_activation`,
    );
  if (!blocks.length && !active.length) {
    if (
      (
        await tx.values(
          sql`SELECT 1 FROM local_recovery_installation UNION ALL SELECT 1 FROM shared_recovery_installation UNION ALL SELECT 1 FROM shared_only_recovery_installation LIMIT 1`,
        )
      ).length
    )
      throw Error("Recovery writes are blocked until activation");
    return;
  }
  if ((await tx.values(sql`SELECT 1 FROM action_workspace_enrollment LIMIT 1`)).length)
    throw Error("Recovery epoch has been superseded by a normal workspace epoch");
  if (blocks.length !== 1 || active.length !== 1) throw Error("Recovery writes are blocked");
  const book = await tx.values(sql`SELECT descriptor FROM recovery_materialization_installation`);
  if (
    book.length !== 1 ||
    typeof active[0][0] !== "string" ||
    active[0][0] !== blocks[0][0] ||
    active[0][0] !== book[0][0] ||
    active[0][1] !== "integer" ||
    active[0][2] !== String(migrations.at(-1)!.idx)
  )
    throw Error("Recovery capture authority is missing or different");
  const identity = parseLocalRecoveryIdentity(JSON.parse(active[0][0]).destinationIdentity);
  if (
    identity.schemaId !== migrations.at(-1)!.id ||
    metadata.schemaVersion !== migrations.at(-1)!.idx ||
    identity.epochId !== metadata.epochId ||
    (source === "origin" && identity.deviceId !== metadata.deviceId)
  )
    throw Error("Capture identity differs from the activated recovery epoch");
  return true;
}
