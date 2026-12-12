/** Canonical checkpoint with baseline, transient, input-only, skipped and local image requirements. */
import { sql } from "drizzle-orm";
import { withReadTx, type Tx } from "../../../core/src/database.js";
import { migrations } from "../../../core/src/generated/migrations.js";
import { defineActionRegistry } from "../../../core/src/actions/registry.js";
import { createActionBindings } from "../../../core/src/actions/bindings.js";
import { createActionHistoryCaptureHooks } from "../../../core/src/actions/history-capture.js";
import {
  runActionGroup,
  type ActionFrameAccess,
  type ActionGroupResult,
} from "../../../core/src/actions/execution.js";
import { withActionReplayTransaction } from "../../../core/src/actions/replay.js";
import { captureActionHistoryCheckpoint } from "../../../core/src/actions/action-history-checkpoint.js";
import {
  sharedRecoveryPlan,
  parseSharedRecoveryProjection,
} from "../../../core/src/actions/shared-recovery.js";
import {
  parseAssetManifest,
  type AssetManifest,
} from "../../../core/src/actions/asset-manifest.js";
import { originHistoryWriterFixture, captureHistorySharedRows } from "./action-history-writer.js";

export const checkpointImageNames = Array.from(
  { length: 9 },
  (_, n) => `00000000-0000-4000-8000-00000000000${n + 1}.svg`,
);
export const checkpointImageReferences = checkpointImageNames.map(
  (name) => `kozane-image:/api/images/${name}`,
);
export const checkpointImageCatalog: AssetManifest = {
  version: 1,
  entries: checkpointImageNames.map((name, n) => ({
    name: `.kozane/assets/images/${name}`,
    byteLength: 3,
    sha256: String(n + 1).repeat(64),
  })),
};
export async function actionHistoryCheckpointImageFixture(
  options: { later?: "rebase" | "authoritative"; catalog?: AssetManifest } = {},
) {
  const { db } = await originHistoryWriterFixture(),
    catalog = parseAssetManifest(options.catalog ?? checkpointImageCatalog),
    images = checkpointImageReferences;
  await db.run(sql`UPDATE card SET content=${images[0]} WHERE id='retained'`);
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('baseline-only','p','l',${images[0]},1600000000,1600000001)`,
  );
  await db.run(
    sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at) VALUES(${checkpointImageNames[7]},${catalog.entries[7].byteLength},${catalog.entries[7].sha256},'pending',9007199254740993)`,
  );
  await db.run(
    sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at,released_at,release_reason) VALUES('recovery','inactive',${JSON.stringify({ version: 1, entries: [catalog.entries[8]] })},'released',9007199254740993,9007199254740995,'Reviewed release')`,
  );
  await db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  const identity = {
      workspaceId: "workspace",
      deviceId: "device",
      epochId: "epoch",
      checkpointId: "checkpoint",
      schemaId: migrations.at(-1)!.id,
    },
    schemaVersion = migrations.at(-1)!.idx;
  async function baseline() {
    return withReadTx(db, async (tx) => {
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
  }
  let later = false,
    allocation = 0;
  const registry = defineActionRegistry<
    { root: unknown; noop: unknown; edit: unknown },
    { db: Tx; actions: ActionFrameAccess }
  >({
    contractVersion: 1,
    schemaVersions: [schemaVersion],
    definitions: {
      root: {
        eligibility: "syncable",
        prepare: (input) => input,
        replay: async (_input, { context }) => {
          await context.db.run(sql`UPDATE card SET content=${images[1]} WHERE id='retained'`);
          if (!later) await context.actions.child(["input-only"], "noop", { reference: images[2] });
          await context.actions.child(["edit"], "edit", { reference: images[later ? 5 : 3] });
        },
      },
      noop: { eligibility: "syncable", prepare: (input) => input, replay: async () => null },
      edit: {
        eligibility: "syncable",
        prepare: (input) => input,
        replay: async (_input, { context }) => {
          await context.db.run(
            sql`UPDATE card SET content=${images[later ? 6 : 4]} WHERE id='retained'`,
          );
          await context.db.run(sql`UPDATE card SET content='Final' WHERE id='retained'`);
        },
      },
    },
  });
  const metadata = {
    deviceId: identity.deviceId,
    epochId: identity.epochId,
    hlc: "1:0",
    schemaVersion,
  };
  let initial = await baseline();
  const originBaseline = initial;
  const original = await runActionGroup({
    db,
    registry,
    schemaVersion,
    invocation: { id: "image-root", kind: "root", contractVersion: 1, input: {} },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => `generated-${++allocation}`,
      now: () => {
        throw Error("Unexpected clock");
      },
    }),
    createContext: (actions, db) => ({ actions, db }),
    ...createActionHistoryCaptureHooks({ ...metadata, id: "origin", source: "origin" }),
  });
  let selectedId = "origin";
  if (options.later) {
    initial = await baseline();
    later = true;
    selectedId = "later";
    await withActionReplayTransaction(db, (session) =>
      session.replay({
        registry,
        schemaVersion,
        invocation: original.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: original.generated }),
        createContext: (actions, db) => ({ actions, db }),
        ...createActionHistoryCaptureHooks({ ...metadata, id: selectedId, source: options.later! }),
      }),
    );
  }
  const captured = await captureActionHistoryCheckpoint(db, identity, async (tx) => {
    const count = (
      await tx.values(
        sql`SELECT (SELECT count(*) FROM action_effect WHERE effect_set_id=${selectedId}),(SELECT count(*) FROM action_execution WHERE effect_set_id=${selectedId})`,
      )
    )[0];
    return {
      baseline: initial,
      effectSets: [
        {
          id: selectedId,
          rootId: original.invocation.id,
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
  const sources = {
    localSnapshot: captured.local.snapshot,
    sharedHistory: captured.shared.payload,
    executions: captured.executions.payload,
    actions: captured.actions.payload,
    checkpoints,
  };
  return {
    db,
    captured,
    checkpoints,
    sources,
    catalog,
    original: original as ActionGroupResult,
    baselines: { origin: originBaseline, selected: initial },
  };
}
