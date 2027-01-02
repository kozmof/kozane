/** Ordered applied history, checked against the live shared projection. */
import { sql } from "drizzle-orm";
import { withReadTx, type DB, type Tx, type ReadTx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { migrations } from "../generated/migrations.js";
import { parseLocalRecoveryIdentity, type LocalRecoveryIdentity } from "./local-recovery.js";
import { readRecoveryEpochActivation } from "./recovery-action-history.js";
import {
  captureActionHistoryCheckpoint,
  parseActionHistoryCheckpointSelection,
  type ActionHistoryCheckpointSelection,
} from "./action-history-checkpoint.js";
import { readActionHistoryRootsInTx, requireActionHistoryReadState } from "./history-reader.js";
import {
  reconstructSharedRecoveryProjection,
  verifySharedRecoveryProjection,
} from "./shared-recovery.js";
import { requireRecoveryCaptureAdmission } from "./recovery-epoch-admission.js";
export async function recoveryMaterializationReceipt(tx: Tx | ReadTx) {
  return (
    await tx.values(
      sql`SELECT typeof(position),CAST(position AS TEXT),root_id,effect_set_id FROM recovery_materialization ORDER BY position`,
    )
  ).map((row) => [row[0], row[1], row[2], row[3]]);
}
/** Also used under publication ownership after appending a completed set. */
export async function verifiedRecoveryMaterialization(
  tx: Tx | ReadTx,
  expected?: LocalRecoveryIdentity,
): Promise<ActionHistoryCheckpointSelection> {
  await requireActionHistoryReadState(tx);
  const active = await readRecoveryEpochActivation(tx);
  if (!active) throw Error("Current materialization requires an activated recovery epoch");
  if (expected && JSON.stringify(expected) !== JSON.stringify(active.destinationIdentity))
    throw Error("Current materialization identity mismatch");
  await requireRecoveryCaptureAdmission(
    tx,
    {
      deviceId: active.destinationIdentity.deviceId,
      epochId: active.destinationIdentity.epochId,
      schemaVersion: migrations.at(-1)!.idx,
    },
    "origin",
  );
  const rows = await recoveryMaterializationReceipt(tx);
  const runs = rows.map((row, position) => {
    if (
      row[0] !== "integer" ||
      row[1] !== String(position) ||
      typeof row[2] !== "string" ||
      typeof row[3] !== "string"
    )
      throw Error("Current materialization positions or identities are invalid");
    return { rootId: row[2], effectSetId: row[3] };
  });
  // One owning snapshot admits and validates every distinct root in bounded reads.
  const roots = runs.length
    ? await readActionHistoryRootsInTx(
        tx,
        runs.map(({ rootId }) => rootId),
      )
    : null;
  const sets = [];
  for (const { rootId, effectSetId } of runs) {
    const root = roots?.get(rootId);
    if (!root) throw Error("Current materialization root is missing");
    if (
      root.root.epochId !== active.destinationIdentity.epochId ||
      root.root.schemaId !== active.destinationIdentity.schemaId
    )
      throw Error("Current materialization root epoch or schema mismatch");
    const set = root.effectSets.find((set) => set.id === effectSetId);
    if (!set) throw Error("Current materialization effect set is missing");
    sets.push({
      id: set.id,
      rootId: root.root.id,
      effectCount: set.effects.length,
      executionCount: set.execution.executions.length,
      effects: set.effects.map(({ ord, table, key, op, before, after }) => ({
        ord,
        table,
        key,
        op,
        before,
        after,
      })),
    });
  }
  const selected = sets.map(({ id, rootId, effectCount, executionCount }) => ({
    id,
    rootId,
    effectCount,
    executionCount,
  }));
  if (
    JSON.stringify(selected.slice(0, active.selection.effectSets.length)) !==
    JSON.stringify(active.selection.effectSets)
  )
    throw Error("Current materialization changed its initial selection");
  const selection = parseActionHistoryCheckpointSelection({
    baseline: active.selection.baseline,
    effectSets: selected,
  });
  const projection = reconstructSharedRecoveryProjection(
    { baseline: selection.baseline, effectSets: sets.map(({ id, effects }) => ({ id, effects })) },
    {
      baselineId: selection.baseline.id,
      effectSets: selected.map(({ id, effectCount }) => ({ id, effectCount })),
    },
  );
  await verifySharedRecoveryProjection(tx, projection);
  return selection;
}
/** Read one snapshot without accepting caller-supplied selection arrays. */
export async function readActiveRecoveryMaterialization(
  db: DB | Tx | ReadTx,
  expected: LocalRecoveryIdentity,
): Promise<ActionHistoryCheckpointSelection> {
  const identity = parseLocalRecoveryIdentity(expected);
  const read = async (tx: Tx | ReadTx) => {
    if ((await tx.values(sql`SELECT 1 FROM action_capture_scope LIMIT 1`)).length)
      throw Error("Current materialization requires an empty capture scope");
    return verifiedRecoveryMaterialization(tx, identity);
  };
  return isDatabaseHandle(db as DB) ? withReadTx(db as DB, read) : read(db as Tx | ReadTx);
}
/** Capture a subsequent checkpoint bound to independently trusted activation identity. */
export async function captureActiveRecoveryCheckpoint(
  db: DB,
  expected: LocalRecoveryIdentity,
  checkpointId: string,
) {
  const identity = parseLocalRecoveryIdentity(expected);
  const next = parseLocalRecoveryIdentity({ ...identity, checkpointId });
  if (next.checkpointId === identity.checkpointId)
    throw Error("Active recovery capture requires a new checkpoint ID");
  return captureActionHistoryCheckpoint(db, next, (tx) =>
    readActiveRecoveryMaterialization(tx, identity),
  );
}
export async function appendRecoveryMaterialization(tx: Tx, rootId: string, effectSetId: string) {
  const rows = await recoveryMaterializationReceipt(tx);
  await tx.run(
    sql`INSERT INTO recovery_materialization(position,root_id,effect_set_id) VALUES(${rows.length},${rootId},${effectSetId})`,
  );
  await verifiedRecoveryMaterialization(tx);
}
export async function initializeRecoveryMaterialization(tx: Tx) {
  const active = await readRecoveryEpochActivation(tx);
  if (!active) throw Error("Initial materialization requires activation");
  if ((await recoveryMaterializationReceipt(tx)).length)
    throw Error("Initial materialization requires an empty list");
  for (const [position, set] of active.selection.effectSets.entries()) {
    await tx.run(
      sql`INSERT INTO action_capture_scope(singleton,root_id,action_id,effect_set_id,device_id,epoch_id,schema_ver,phase) VALUES(1,${set.rootId},NULL,${set.id},${active.destinationIdentity.deviceId},${active.destinationIdentity.epochId},${migrations.at(-1)!.idx},'publication')`,
    );
    await tx.run(
      sql`INSERT INTO recovery_materialization(position,root_id,effect_set_id) VALUES(${position},${set.rootId},${set.id})`,
    );
    await tx.run(sql`DELETE FROM action_capture_scope WHERE singleton=1`);
  }
  await verifiedRecoveryMaterialization(tx);
}
