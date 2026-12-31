/** Confirm an already verified enrollment with one read instead of repeating its validation. */
import { sql } from "drizzle-orm";
import { readActionWorkspaceEnrollment } from "@kozane/core/actions";
import type { DB, ReadTx } from "../../db/database.js";

type Enrollment = NonNullable<Awaited<ReturnType<typeof readActionWorkspaceEnrollment>>>;
const admitted = new WeakMap<DB, { readonly evidence: string; readonly enrollment: Enrollment }>();

/** Exact stored enrollment, or null while it is absent or a transition blocks the workspace. */
async function readEvidence(handle: Pick<DB, "values">): Promise<string | null> {
  const rows = await handle.values<unknown[]>(sql`SELECT
    json_array(typeof(singleton),hex(singleton),typeof(descriptor),hex(descriptor),
      typeof(schema_ver),hex(schema_ver)),
    EXISTS(SELECT 1 FROM action_workspace_transition WHERE state<>'completed')
    FROM action_workspace_enrollment`);
  return rows.length === 1 && Number(rows[0][1]) === 0 ? String(rows[0][0]) : null;
}

/** Validate completely in the caller's snapshot and remember the evidence it was based on. */
export async function admitWorkspaceEnrollment(db: DB, tx: ReadTx): Promise<Enrollment | null> {
  admitted.delete(db);
  const enrollment = await readActionWorkspaceEnrollment(tx);
  const evidence = await readEvidence(tx);
  if (enrollment && evidence !== null) admitted.set(db, { evidence, enrollment });
  return enrollment;
}

/**
 * Return the enrollment this handle verified earlier if the stored record is unchanged and
 * no transition is pending. Null requires complete validation. Capture still verifies the
 * enrollment and its baseline inside every write transaction.
 *
 * The statement runs outside a transaction because libsql replaces its connection after
 * each one, and every new connection has to parse the complete schema.
 */
export async function admittedWorkspaceEnrollment(db: DB): Promise<Enrollment | null> {
  const known = admitted.get(db);
  if (!known) return null;
  let evidence: string | null;
  try {
    evidence = await readEvidence(db);
  } catch {
    // Complete validation reports the actual condition.
    evidence = null;
  }
  if (evidence === known.evidence) return known.enrollment;
  admitted.delete(db);
  return null;
}
