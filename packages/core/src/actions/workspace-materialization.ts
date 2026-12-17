/** Normal enrolled history supplies its own baseline and committed materialization order. */
import { sql } from "drizzle-orm";
import { withReadTx, type DB, type Tx, type ReadTx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { migrations } from "../generated/migrations.js";
import { fields, id } from "./recovery-action-data.js";
import { recoveryDestinationTableNames } from "./local-tables.js";
import {
  actionWorkspaceEnrollmentInTx,
  ActionWorkspaceEnrollmentError,
  type ActionWorkspaceIdentity,
} from "./workspace-enrollment.js";
import { readActionHistoryRoot, requireActionHistoryReadState } from "./history-reader.js";
import {
  parseSharedRecoveryProjection,
  reconstructSharedRecoveryProjection,
  sharedRecoveryPlan,
  verifySharedRecoveryProjection,
} from "./shared-recovery.js";
import {
  captureActionHistoryCheckpoint,
  parseActionHistoryCheckpointSelection,
  type ActionHistoryCheckpointSelection,
} from "./action-history-checkpoint.js";
import { ROW_ENCODING_VERSION } from "./row-codec.js";

function own(input: ActionWorkspaceIdentity): ActionWorkspaceIdentity {
  const value = fields(input, ["workspaceId", "deviceId", "epochId"]);
  return Object.freeze({
    workspaceId: id(value.workspaceId),
    deviceId: id(value.deviceId),
    epochId: id(value.epochId),
  });
}
async function read(tx: Tx | ReadTx, expected: ActionWorkspaceIdentity) {
  await requireActionHistoryReadState(tx);
  const enrolled = await actionWorkspaceEnrollmentInTx(tx);
  if (
    !enrolled ||
    enrolled.workspaceId !== expected.workspaceId ||
    enrolled.deviceId !== expected.deviceId ||
    enrolled.epochId !== expected.epochId
  )
    throw new ActionWorkspaceEnrollmentError("Workspace materialization identity mismatch");
  for (const table of recoveryDestinationTableNames)
    if (
      table !== "action_workspace_enrollment" &&
      (await tx.values(sql`SELECT 1 FROM ${sql.identifier(table)} LIMIT 1`)).length
    )
      throw new ActionWorkspaceEnrollmentError(
        "Workspace materialization requires clear capture and recovery authority",
      );
  // Enrollment's canonical descriptor currently admits only the SHA-256 of [].
  // Its immutable epoch identity names that first, empty baseline.
  const baseline = Object.freeze({
    id: enrolled.epochId,
    projection: parseSharedRecoveryProjection({
      version: 1,
      rowEncodingVersion: ROW_ENCODING_VERSION,
      schemaId: enrolled.schemaId,
      tables: sharedRecoveryPlan.loadOrder.map(({ name }) => ({ name, rows: [] })),
    }),
  });
  const selected = [],
    effects = [];
  let actionCount = 0n,
    executionCount = 0n,
    effectCount = 0n;
  // SQLite owns INTEGER sequence ordering, including values beyond Number's safe range.
  const roots = await tx.values(sql`SELECT id FROM action WHERE id=root_id ORDER BY seq`);
  for (const row of roots) {
    const rootId = row[0];
    if (typeof rootId !== "string")
      throw new ActionWorkspaceEnrollmentError("Workspace materialization root is invalid");
    const history = await readActionHistoryRoot(tx, rootId);
    if (
      !history ||
      history.root.deviceId !== enrolled.deviceId ||
      history.root.epochId !== enrolled.epochId ||
      history.root.schemaId !== enrolled.schemaId ||
      history.effectSets.length !== 1 ||
      history.effectSets[0].source !== "origin"
    )
      throw new ActionWorkspaceEnrollmentError("Workspace materialization history mismatch");
    const set = history.effectSets[0];
    actionCount += BigInt(history.actions.length);
    executionCount += BigInt(set.execution.executions.length);
    effectCount += BigInt(set.effects.length);
    selected.push({
      id: set.id,
      rootId,
      effectCount: set.effects.length,
      executionCount: set.execution.executions.length,
    });
    effects.push({
      id: set.id,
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
  const counts = (
    await tx.values(sql`SELECT
    CAST((SELECT count(*) FROM action) AS TEXT),
    CAST((SELECT count(*) FROM action_effect_set) AS TEXT),
    CAST((SELECT count(*) FROM action_execution) AS TEXT),
    CAST((SELECT count(*) FROM action_effect) AS TEXT)`)
  )[0];
  if (
    [actionCount, BigInt(selected.length), executionCount, effectCount].some(
      (count, index) => counts[index] !== String(count),
    )
  )
    throw new ActionWorkspaceEnrollmentError(
      "Workspace materialization does not cover all retained history",
    );
  const selection = parseActionHistoryCheckpointSelection({ baseline, effectSets: selected });
  const projection = reconstructSharedRecoveryProjection(
    { baseline, effectSets: effects },
    {
      baselineId: baseline.id,
      effectSets: selected.map(({ id, effectCount }) => ({ id, effectCount })),
    },
  );
  await verifySharedRecoveryProjection(tx, projection);
  return selection;
}

/** Read and verify the enrolled baseline and all committed origin sets in one snapshot. */
export function readActionWorkspaceMaterialization(
  db: DB | Tx | ReadTx,
  expected: ActionWorkspaceIdentity,
): Promise<ActionHistoryCheckpointSelection> {
  const identity = own(expected);
  return isDatabaseHandle(db as DB)
    ? withReadTx(db as DB, (tx) => read(tx, identity))
    : read(db as Tx | ReadTx, identity);
}

/** Capture local rows, exact shared history and original executions without caller selection arrays. */
export function captureActionWorkspaceCheckpoint(
  db: DB,
  expected: ActionWorkspaceIdentity,
  checkpointId: string,
) {
  const identity = own(expected);
  const checkpoint = id(checkpointId);
  return captureActionHistoryCheckpoint(
    db,
    { ...identity, schemaId: migrations.at(-1)!.id, checkpointId: checkpoint },
    (tx) => read(tx, identity),
  );
}
