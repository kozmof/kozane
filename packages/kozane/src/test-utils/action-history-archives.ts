/** Canonical current, superseded and unselected roots with independent trusted baselines. */
import { sql } from "drizzle-orm";
import { withReadTx, type DB, type ReadTx } from "../../../core/src/database.js";
import { migrations } from "../../../core/src/generated/migrations.js";
import {
  sharedRecoveryPlan,
  parseSharedRecoveryProjection,
} from "../../../core/src/actions/shared-recovery.js";
import type { ActionHistoryArchivesSelection } from "../../../core/src/actions/action-history-archives.js";
import { originHistoryWriterFixture, captureHistorySharedRows } from "./action-history-writer.js";

export async function historyArchiveBaseline(db: DB, id: string) {
  const read = async (tx: ReadTx) => {
    const rows = await captureHistorySharedRows(tx);
    return {
      id,
      projection: parseSharedRecoveryProjection({
        version: 1,
        rowEncodingVersion: 1,
        schemaId: migrations.at(-1)!.id,
        tables: sharedRecoveryPlan.loadOrder.map((table) => ({
          name: table.name,
          rows: rows.filter((row) => row.table === table.name).map((row) => row.row),
        })),
      }),
    };
  };
  return withReadTx(db, read);
}
export async function actionHistoryArchivesFixture() {
  const f = await originHistoryWriterFixture();
  const identity = {
    workspaceId: "workspace",
    deviceId: "checkpoint-device",
    epochId: "epoch",
    checkpointId: "archives",
    schemaId: migrations.at(-1)!.id,
  };
  await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  const baselines = [await historyArchiveBaseline(f.db, "before-origin")];
  const original = await f.run({ capture: true });
  baselines.push(await historyArchiveBaseline(f.db, "before-unselected"));
  await f.run({ capture: true, empty: true });
  baselines.push(await historyArchiveBaseline(f.db, "before-rebase"));
  await f.run({
    capture: true,
    skipNoop: true,
    childName: "Changed 🪁",
    later: { source: "rebase", original },
  });
  baselines.push(await historyArchiveBaseline(f.db, "before-authoritative"));
  await f.run({ capture: true, skipWrite: true, later: { source: "authoritative", original } });
  const read = async (tx: ReadTx): Promise<ActionHistoryArchivesSelection> => {
    const actions = await tx.values(sql`SELECT id,root_id FROM action ORDER BY seq`);
    const runs = (
      await tx.values(
        sql`SELECT id,root_id,source,(SELECT count(*) FROM action_effect WHERE effect_set_id=s.id),(SELECT count(*) FROM action_execution WHERE effect_set_id=s.id) FROM action_effect_set s ORDER BY id`,
      )
    ).map((row, index) => ({
      id: String(row[0]),
      rootId: String(row[1]),
      source: row[2] as "origin" | "rebase" | "authoritative",
      baseline: baselines[index],
      effectCount: Number(row[3]),
      executionCount: Number(row[4]),
    }));
    return {
      checkpoint: {
        baseline: baselines[3],
        effectSets: [
          {
            id: runs[3].id,
            rootId: runs[3].rootId,
            effectCount: runs[3].effectCount,
            executionCount: runs[3].executionCount,
          },
        ],
      },
      originals: {
        rootIds: actions.filter((row) => row[0] === row[1]).map((row) => String(row[0])),
        actionIds: actions.map((row) => String(row[0])),
      },
      runs: [runs[3], runs[1], runs[0], runs[2]],
    };
  };
  return { ...f, identity, baselines, read, original };
}
