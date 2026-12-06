/** Trusted canonical checkpoint fixture shared by catalog and host tests. */
import { sql } from "drizzle-orm";
import { withReadTx } from "../../../core/src/database.js";
import { migrations } from "../../../core/src/generated/migrations.js";
import { captureActionHistoryCheckpoint } from "../../../core/src/actions/action-history-checkpoint.js";
import {
  sharedRecoveryPlan,
  parseSharedRecoveryProjection,
} from "../../../core/src/actions/shared-recovery.js";
import { originHistoryWriterFixture, captureHistorySharedRows } from "./action-history-writer.js";

export async function actionHistoryCheckpointFixture() {
  const f = await originHistoryWriterFixture();
  await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  const identity = {
    workspaceId: "workspace",
    deviceId: "device",
    epochId: "epoch",
    checkpointId: "checkpoint",
    schemaId: migrations.at(-1)!.id,
  };
  const baseline = await withReadTx(f.db, async (tx) => {
    const rows = await captureHistorySharedRows(tx);
    return {
      id: "baseline",
      projection: parseSharedRecoveryProjection({
        version: 1,
        rowEncodingVersion: 1,
        schemaId: identity.schemaId,
        tables: sharedRecoveryPlan.loadOrder.map((table) => ({
          name: table.name,
          rows: rows.filter((row) => row.table === table.name).map((row) => row.row),
        })),
      }),
    };
  });
  await f.run({ capture: true });
  const captured = await captureActionHistoryCheckpoint(f.db, identity, async (tx) => {
    const count = (
      await tx.values(
        sql`SELECT (SELECT count(*) FROM action_effect WHERE effect_set_id='run-1-set'),(SELECT count(*) FROM action_execution WHERE effect_set_id='run-1-set')`,
      )
    )[0];
    return {
      baseline,
      effectSets: [
        {
          id: "run-1-set",
          rootId: "run-1",
          effectCount: Number(count[0]),
          executionCount: Number(count[1]),
        },
      ],
    };
  });
  const checkpoints = {
    local: captured.local.checkpoint,
    shared: captured.shared.checkpoint,
    executions: captured.executions.checkpoint,
    actions: captured.actions.checkpoint,
  };
  return { ...f, captured, checkpoints };
}
