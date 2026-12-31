import { sql } from "drizzle-orm";
import { withReadTx, withTx, type DB, type Tx, type ReadTx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { migrations } from "../generated/migrations.js";
import { fields, id } from "./recovery-action-data.js";
import { configureActionConnection } from "./connection.js";
import { requireRecoveryDestinationSchema } from "./recovery-destination.js";
import { recoveryDestinationTableNames } from "./local-tables.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";
import { populatedTables } from "./table-presence.js";
import { captureRowSql, decodeCapturedRow } from "./sql-codec.js";
import { ROW_ENCODING_VERSION } from "./row-codec.js";
import { requireCaptureTriggerPolicy } from "./trigger-policy.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { actionHistoryTableNames } from "./history-tables.js";
import {
  readWorkspaceBaseline,
  describeWorkspaceBaseline,
  reserveWorkspaceAssets,
  retainWorkspaceAssets,
} from "./workspace-baseline.js";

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
const recoveryTables = recoveryDestinationTableNames
  .filter((name) => name !== tableName)
  .map((name) => ({ name }));
const historyTables = actionHistoryTableNames
  .filter((name) => name !== "action_context")
  .map((name) => ({ name }));
// Keep destination order because the serialized archive is compared byte for byte.
const archiveTables = recoveryTables
  .filter(
    ({ name }) =>
      !name.startsWith("action_workspace_") &&
      name !== "action_capture_scope" &&
      !name.startsWith("kozane_action_capture_"),
  )
  .map(
    ({ name }) =>
      canonicalSchemaManifest.find((entry) => entry.type === "table" && entry.name === name)!,
  );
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
  const base = descriptor({
    workspaceId: id(data.workspaceId),
    deviceId: id(data.deviceId),
    epochId: id(data.epochId),
  });
  const baseline = await readWorkspaceBaseline(tx, base.epochId);
  if (
    baseline &&
    (baseline.identity.workspaceId !== base.workspaceId ||
      baseline.identity.deviceId !== base.deviceId ||
      baseline.projection.schemaId !== base.schemaId)
  )
    throw new ActionWorkspaceEnrollmentError("Workspace baseline differs from enrollment");
  const expected = baseline ? Object.freeze({ ...base, baselineSha256: baseline.sha256 }) : base;
  if (row.descriptor[1] !== JSON.stringify(expected))
    throw new ActionWorkspaceEnrollmentError("Workspace enrollment descriptor mismatch");
  return expected;
}
/** Inspect authority without granting capture or changing the workspace. */
export function readActionWorkspaceEnrollment(
  db: DB | Tx | ReadTx,
): Promise<ActionWorkspaceEnrollment | null> {
  return isDatabaseHandle(db as DB | Tx)
    ? withReadTx(db as DB, actionWorkspaceEnrollmentInTx)
    : actionWorkspaceEnrollmentInTx(db as Tx | ReadTx);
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
    if ((await populatedTables(tx, recoveryTables)).size)
      throw new ActionWorkspaceEnrollmentError("Workspace enrollment refuses recovery authority");
    if ((await populatedTables(tx, sharedRecoveryPlan.loadOrder)).size)
      throw new ActionWorkspaceEnrollmentError("Workspace enrollment requires an empty workspace");
    if ((await populatedTables(tx, historyTables)).size)
      throw new ActionWorkspaceEnrollmentError(
        "Workspace enrollment requires empty action history",
      );
    if ((await tx.values(sql`PRAGMA foreign_key_check`)).length)
      throw new ActionWorkspaceEnrollmentError("Workspace enrollment requires valid foreign keys");
    // The persistent admission trigger repeats the empty-row and clear-marker checks.
    await tx.run(
      sql`INSERT INTO action_workspace_enrollment(singleton,descriptor,schema_ver) VALUES(1,${JSON.stringify(requested)},${migrations.at(-1)!.idx})`,
    );
    const baseline = await describeWorkspaceBaseline(
      {
        workspaceId: requested.workspaceId,
        deviceId: requested.deviceId,
        epochId: requested.epochId,
      },
      {
        version: 1,
        rowEncodingVersion: ROW_ENCODING_VERSION,
        schemaId: requested.schemaId,
        tables: sharedRecoveryPlan.loadOrder.map(({ name }) => ({ name, rows: [] })),
      },
      { version: 1, entries: [] },
    );
    await reserveWorkspaceAssets(tx, baseline);
    await retainWorkspaceAssets(tx, baseline);
    await tx.run(
      sql`INSERT INTO action_workspace_baseline(epoch_id,descriptor) VALUES(${requested.epochId},${JSON.stringify(baseline)})`,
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
  if (
    (
      await tx.values(
        sql`SELECT 1 FROM action_workspace_transition WHERE state<>'completed' LIMIT 1`,
      )
    ).length
  )
    throw new ActionWorkspaceEnrollmentError("Workspace writes are blocked by a transition");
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
  await requireWorkspaceRecoveryArchive(tx, enrolled);
  return enrolled;
}

/** Snapshot immutable recovery authority when a recovered workspace moves to a normal epoch. */
export async function workspaceRecoveryArchiveReceipt(tx: Tx | ReadTx) {
  const result: Record<string, readonly string[]> = {};
  const populated = await populatedTables(tx, archiveTables);
  for (const definition of archiveTables) {
    const table = definition.name;
    if (!populated.has(table)) {
      result[table] = [];
      continue;
    }
    const rows = (
      await tx.values(
        sql`SELECT ${sql.raw(captureRowSql(definition.columns!.map((column) => String(column[1]))))} FROM ${sql.identifier(table)}`,
      )
    )
      .map((row) => String(row[0]))
      .sort();
    result[table] = rows;
  }
  return { present: populated.size > 0, receipt: JSON.stringify(result) };
}
export async function requireWorkspaceRecoveryArchive(
  tx: Tx | ReadTx,
  enrolled: ActionWorkspaceEnrollment,
) {
  const archive = await workspaceRecoveryArchiveReceipt(tx);
  if (!archive.present) return false;
  const rows = await tx.values(
    sql`SELECT source,candidate FROM action_workspace_transition WHERE state='completed' AND json_extract(request,'$.kind')='migrate' AND json_extract(request,'$.identity.workspaceId')=${enrolled.workspaceId} AND json_extract(request,'$.identity.deviceId')=${enrolled.deviceId} AND json_extract(request,'$.identity.epochId')=${enrolled.epochId}`,
  );
  if (
    rows.length !== 1 ||
    typeof rows[0][0] !== "string" ||
    typeof rows[0][1] !== "string" ||
    JSON.parse(rows[0][0]).archive !== archive.receipt ||
    JSON.parse(rows[0][1]).sha256 !== enrolled.baselineSha256
  )
    throw new ActionWorkspaceEnrollmentError(
      "Workspace enrollment conflicts with recovery authority",
    );
  return true;
}
