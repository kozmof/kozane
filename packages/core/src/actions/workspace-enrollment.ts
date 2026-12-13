import { sql } from "drizzle-orm";
import { withReadTx, withTx, type DB, type Tx, type ReadTx } from "../database.js";
import { migrations } from "../generated/migrations.js";
import { fields, id } from "./recovery-action-data.js";
import { configureActionConnection } from "./connection.js";
import { requireRecoveryDestinationSchema } from "./recovery-destination.js";
import { recoveryDestinationTableNames } from "./local-tables.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";
import { captureRowSql, decodeCapturedRow } from "./sql-codec.js";
import { ROW_ENCODING_VERSION } from "./row-codec.js";
import { requireCaptureTriggerPolicy } from "./trigger-policy.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { actionHistoryTableNames } from "./history-tables.js";

export interface ActionWorkspaceIdentity {
  readonly workspaceId: string;
  readonly deviceId: string;
  readonly epochId: string;
}
export interface ActionWorkspaceEnrollment extends ActionWorkspaceIdentity {
  readonly version: 1;
  readonly schemaId: string;
  readonly rowEncodingVersion: typeof ROW_ENCODING_VERSION;
  readonly baselineSha256: string;
}
export class ActionWorkspaceEnrollmentError extends Error {
  override readonly name = "ActionWorkspaceEnrollmentError";
}
// SHA-256 of the canonical UTF-8 shared baseline rows, [].
const emptyBaselineSha256 = "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";
const tableName = "action_workspace_enrollment";
function identity(input: ActionWorkspaceIdentity): ActionWorkspaceIdentity {
  const value = fields(input, ["workspaceId", "deviceId", "epochId"]);
  return Object.freeze({
    workspaceId: id(value.workspaceId),
    deviceId: id(value.deviceId),
    epochId: id(value.epochId),
  });
}
function descriptor(input: ActionWorkspaceIdentity): ActionWorkspaceEnrollment {
  return Object.freeze({
    version: 1,
    ...identity(input),
    schemaId: migrations.at(-1)!.id,
    rowEncodingVersion: ROW_ENCODING_VERSION,
    baselineSha256: emptyBaselineSha256,
  });
}
export async function actionWorkspaceEnrollmentInTx(
  tx: Tx | ReadTx,
): Promise<ActionWorkspaceEnrollment | null> {
  const rows = await tx.values(
    sql`SELECT ${sql.raw(captureRowSql(["singleton", "descriptor", "schema_ver"]))} FROM action_workspace_enrollment`,
  );
  if (!rows.length) return null;
  if (rows.length !== 1)
    throw new ActionWorkspaceEnrollmentError("Invalid workspace enrollment count");
  const row = decodeCapturedRow(String(rows[0][0]));
  if (
    JSON.stringify(row.singleton) !== '["integer","1"]' ||
    JSON.stringify(row.schema_ver) !==
      JSON.stringify(["integer", String(migrations.at(-1)!.idx)]) ||
    row.descriptor[0] !== "text"
  )
    throw new ActionWorkspaceEnrollmentError("Workspace enrollment schema or storage mismatch");
  const data = fields(JSON.parse(row.descriptor[1]), [
    "version",
    "workspaceId",
    "deviceId",
    "epochId",
    "schemaId",
    "rowEncodingVersion",
    "baselineSha256",
  ]);
  const expected = descriptor({
    workspaceId: id(data.workspaceId),
    deviceId: id(data.deviceId),
    epochId: id(data.epochId),
  });
  if (row.descriptor[1] !== JSON.stringify(expected))
    throw new ActionWorkspaceEnrollmentError("Workspace enrollment descriptor mismatch");
  return expected;
}
/** Inspect authority without granting capture or changing the workspace. */
export function readActionWorkspaceEnrollment(db: DB): Promise<ActionWorkspaceEnrollment | null> {
  return withReadTx(db, actionWorkspaceEnrollmentInTx);
}
/** Explicit opt-in for a canonical workspace with no shared rows or prior history. */
export function enrollEmptyActionWorkspace(
  db: DB,
  input: ActionWorkspaceIdentity,
): Promise<ActionWorkspaceEnrollment> {
  const requested = descriptor(input);
  return withTx(db, async (tx) => {
    await configureActionConnection((query) => tx.values(sql.raw(query)));
    await requireRecoveryDestinationSchema(tx);
    requireCaptureTriggerPolicy(
      canonicalSchemaManifest,
      sharedRecoveryPlan.loadOrder.map((table) => table.name),
    );
    const enrolled = await actionWorkspaceEnrollmentInTx(tx);
    if (enrolled) {
      if (JSON.stringify(enrolled) !== JSON.stringify(requested))
        throw new ActionWorkspaceEnrollmentError("Workspace enrollment identity mismatch");
      return enrolled;
    }
    for (const table of recoveryDestinationTableNames.filter((name) => name !== tableName))
      if ((await tx.values(sql`SELECT 1 FROM ${sql.identifier(table)} LIMIT 1`)).length)
        throw new ActionWorkspaceEnrollmentError("Workspace enrollment refuses recovery authority");
    for (const table of sharedRecoveryPlan.loadOrder)
      if ((await tx.values(sql`SELECT 1 FROM ${sql.identifier(table.name)} LIMIT 1`)).length)
        throw new ActionWorkspaceEnrollmentError(
          "Workspace enrollment requires an empty workspace",
        );
    for (const table of actionHistoryTableNames.filter((name) => name !== "action_context"))
      if ((await tx.values(sql`SELECT 1 FROM ${sql.identifier(table)} LIMIT 1`)).length)
        throw new ActionWorkspaceEnrollmentError(
          "Workspace enrollment requires empty action history",
        );
    if ((await tx.values(sql`PRAGMA foreign_key_check`)).length)
      throw new ActionWorkspaceEnrollmentError("Workspace enrollment requires valid foreign keys");
    // The persistent admission trigger repeats the empty-row and clear-marker checks.
    await tx.run(
      sql`INSERT INTO action_workspace_enrollment(singleton,descriptor,schema_ver) VALUES(1,${JSON.stringify(requested)},${migrations.at(-1)!.idx})`,
    );
    const actual = await actionWorkspaceEnrollmentInTx(tx);
    if (JSON.stringify(actual) !== JSON.stringify(requested))
      throw new ActionWorkspaceEnrollmentError("Workspace enrollment changed during publication");
    return requested;
  });
}
export async function requireActionWorkspaceCaptureAdmission(
  tx: Tx,
  metadata: { workspaceId?: string; deviceId: string; epochId: string; schemaVersion: number },
  source: string,
) {
  const enrolled = await actionWorkspaceEnrollmentInTx(tx);
  if (!enrolled) return null;
  if (
    source !== "origin" ||
    metadata.workspaceId !== enrolled.workspaceId ||
    metadata.deviceId !== enrolled.deviceId ||
    metadata.epochId !== enrolled.epochId ||
    metadata.schemaVersion !== migrations.at(-1)!.idx
  )
    throw new ActionWorkspaceEnrollmentError(
      "Capture identity differs from the enrolled workspace",
    );
  if (
    (
      await tx.values(
        sql`SELECT 1 FROM recovery_write_block UNION ALL SELECT 1 FROM recovery_epoch_activation LIMIT 1`,
      )
    ).length
  )
    throw new ActionWorkspaceEnrollmentError(
      "Workspace enrollment conflicts with recovery authority",
    );
  return enrolled;
}
