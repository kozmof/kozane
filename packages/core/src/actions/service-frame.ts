import type { DB, Tx } from "../database.js";
import { sql } from "drizzle-orm";
import { ActionScopeRequiredError } from "./allocations.js";
import { ownsWorkspaceMaintenance } from "./workspace-mode.js";

interface ServiceFrame {
  readonly rootId: string;
  readonly actionId: string;
  check(): void;
  track<T>(operation: Promise<T>): Promise<T>;
}
const frames = new WeakMap<DB | Tx, ServiceFrame>();

async function requireEnrolledServiceCapture(handle: DB | Tx, frame?: ServiceFrame) {
  if (ownsWorkspaceMaintenance(handle)) return;
  // Historical adapters predate enrollment. Never cache absence across enrollment
  // or reuse an enrollment decision from another transaction or connection.
  if (
    !(
      await handle.values(
        sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='action_workspace_enrollment'`,
      )
    ).length
  )
    return;
  if (
    (
      await handle.values(
        sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='action_workspace_transition'`,
      )
    ).length &&
    (
      await handle.values(
        sql`SELECT 1 FROM action_workspace_transition WHERE state<>'completed' LIMIT 1`,
      )
    ).length
  )
    throw new ActionScopeRequiredError();
  const enrolled =
    (await handle.values(sql`SELECT 1 FROM action_workspace_enrollment LIMIT 1`)).length !== 0;
  if (
    !enrolled &&
    (!(
      await handle.values(
        sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='recovery_epoch_activation'`,
      )
    ).length ||
      !(
        await handle.values(
          sql`SELECT 1 FROM recovery_write_block UNION ALL SELECT 1 FROM recovery_epoch_activation UNION ALL SELECT 1 FROM local_recovery_installation UNION ALL SELECT 1 FROM shared_recovery_installation UNION ALL SELECT 1 FROM shared_only_recovery_installation LIMIT 1`,
        )
      ).length)
  )
    return;
  if (!frame) throw new ActionScopeRequiredError();
  const scope = await handle.values(
    enrolled
      ? sql`SELECT 1 FROM action_capture_scope c
    JOIN action_workspace_enrollment e ON e.singleton=c.singleton
    WHERE c.root_id=${frame.rootId} AND c.action_id=${frame.actionId}
      AND c.phase='handler' AND c.device_id=json_extract(e.descriptor,'$.deviceId')
      AND c.epoch_id=json_extract(e.descriptor,'$.epochId') AND c.schema_ver=e.schema_ver`
      : sql`SELECT 1 FROM action_capture_scope c JOIN recovery_epoch_activation e ON e.id=c.singleton
      WHERE c.root_id=${frame.rootId} AND c.action_id=${frame.actionId} AND c.phase='handler'
      AND c.device_id=json_extract(e.descriptor,'$.destinationIdentity.deviceId') AND c.epoch_id=json_extract(e.descriptor,'$.destinationIdentity.epochId') AND c.schema_ver=e.schema_ver`,
  );
  if (!scope.length) throw new ActionScopeRequiredError();
}

/** Internal bridge for opted-in execution handles. Ordinary transactions keep their existing behavior. */
export function bindActionServiceFrame(handle: Tx, frame: ServiceFrame): () => void {
  if (frames.has(handle)) throw new Error("Action service handle already bound");
  frames.set(handle, frame);
  return () => {
    frames.delete(handle);
  };
}

/** Latch validation and domain failures even if a caller catches them before any SQL runs. */
export function withActionService<T>(handle: DB | Tx, operation: () => Promise<T>): Promise<T> {
  return withActionServiceFrame(handle, async () => {
    const frame = frames.get(handle);
    await requireEnrolledServiceCapture(handle, frame);
    frame?.check();
    return operation();
  });
}

/** Track control flow and local observations synchronously without shared service admission. */
export function withActionServiceFrame<T>(
  handle: DB | Tx,
  operation: () => Promise<T>,
): Promise<T> {
  const frame = frames.get(handle);
  if (!frame) return operation();
  try {
    frame.check();
    return frame.track(operation());
  } catch (cause) {
    return frame.track(Promise.reject(cause));
  }
}
