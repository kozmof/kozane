/** Verify retained history in the background, so the first edit after a start need not wait. */
import { prepareActionHistoryCapture } from "@kozane/core/actions";
import { withTx, type DB } from "../../db/database.js";
import { inBackground } from "../../db/internal/background-work.js";
import {
  recallManifestContents,
  rememberManifestContents,
} from "../../db/api/image-protection-state.js";
import { admittedWorkspaceEnrollment } from "./enrollment-admission.js";

/** Let the first page and its files load before using the connection and the processor. */
const WARMUP_DELAY_MS = 1_000;
const scheduled = new WeakSet<DB>();

/** Prepare this handle for captured writes. An edit that arrives first verifies history itself. */
export async function prepareHistory(db: DB): Promise<void> {
  const enrollment = await admittedWorkspaceEnrollment(db);
  if (!enrollment) return;
  const { workspaceId, deviceId, epochId } = enrollment;
  await withTx(db, async (tx) => {
    if (!(await prepareActionHistoryCapture(tx, { workspaceId, deviceId, epochId }))) return;
    if ((await recallManifestContents(tx)) === undefined) await rememberManifestContents(tx);
  });
}

/** Schedule one preparation for each database handle that a server opens. */
export function scheduleHistoryWarmup(db: DB): void {
  if (scheduled.has(db)) return;
  scheduled.add(db);
  setTimeout(() => {
    // The first edit repeats a failed verification and reports the cause to its caller.
    inBackground(() => prepareHistory(db)).catch(() => {});
  }, WARMUP_DELAY_MS).unref();
}
