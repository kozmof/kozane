/** Broader canonical image requirements from unselected roots and superseded runs. */
import { sql } from "drizzle-orm";
import type { Tx } from "../../../core/src/database.js";
import { migrations } from "../../../core/src/generated/migrations.js";
import { defineActionRegistry } from "../../../core/src/actions/registry.js";
import { createActionBindings } from "../../../core/src/actions/bindings.js";
import { createActionHistoryCaptureHooks } from "../../../core/src/actions/history-capture.js";
import { runActionGroup } from "../../../core/src/actions/execution.js";
import { captureActionHistoryArchives } from "../../../core/src/actions/action-history-archives.js";
import {
  parseAssetManifest,
  type AssetManifest,
} from "../../../core/src/actions/asset-manifest.js";
import { historyArchiveBaseline } from "./action-history-archives.js";
import {
  actionHistoryCheckpointImageFixture,
  checkpointImageNames,
} from "./action-history-checkpoint-images.js";

export const archiveImageNames = [
  ...checkpointImageNames,
  ...[10, 11, 12].map((n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}.svg`),
];
export const archiveImageReferences = archiveImageNames.map(
  (name) => `kozane-image:/api/images/${name}`,
);
export const archiveImageCatalog: AssetManifest = {
  version: 1,
  entries: archiveImageNames.map((name, n) => ({
    name: `.kozane/assets/images/${name}`,
    byteLength: 3,
    sha256: (n + 1).toString(16).repeat(64),
  })),
};
export async function actionHistoryArchiveImageFixture(
  options: { catalog?: AssetManifest; baselineOnly?: boolean; noRuns?: boolean } = {},
) {
  const catalog = parseAssetManifest(options.catalog ?? archiveImageCatalog),
    f = await actionHistoryCheckpointImageFixture({ later: "rebase", catalog }),
    schemaVersion = migrations.at(-1)!.idx,
    extraBaseline = await historyArchiveBaseline(f.db, "unselected-before");
  const registry = defineActionRegistry<{ extra: unknown }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [schemaVersion],
    definitions: {
      extra: {
        eligibility: "syncable",
        prepare: (input) => input,
        replay: async (_input, { context }) => {
          await context.db.run(
            sql`UPDATE card SET content=${archiveImageReferences[10]} WHERE id='retained'`,
          );
          await context.db.run(sql`UPDATE card SET content='Final' WHERE id='retained'`);
        },
      },
    },
  });
  await runActionGroup({
    db: f.db,
    registry,
    schemaVersion,
    invocation: {
      id: "unselected-image-root",
      kind: "extra",
      contractVersion: 1,
      input: { reference: archiveImageReferences[9] },
    },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => {
        throw Error("Unexpected allocation");
      },
      now: () => {
        throw Error("Unexpected clock");
      },
    }),
    createContext: (_actions, db) => ({ db }),
    ...createActionHistoryCaptureHooks({
      id: "unselected-origin",
      source: "origin",
      deviceId: "device",
      epochId: "epoch",
      hlc: "2:0",
      schemaVersion,
    }),
  });
  const currentBaseline = options.baselineOnly
    ? await historyArchiveBaseline(f.db, "current")
    : f.baselines.selected;
  const captured = await captureActionHistoryArchives(
    f.db,
    f.captured.local.snapshot.identity,
    async (tx) => {
      const actionIds = (await tx.values(sql`SELECT id FROM action ORDER BY seq`)).map((row) =>
        String(row[0]),
      );
      const runs = (
        await tx.values(
          sql`SELECT s.id,s.root_id,s.source,(SELECT count(*) FROM action_effect WHERE effect_set_id=s.id),(SELECT count(*) FROM action_execution WHERE effect_set_id=s.id) FROM action_effect_set s ORDER BY id DESC`,
        )
      ).map((row) => ({
        id: String(row[0]),
        rootId: String(row[1]),
        source: row[2] as "origin" | "rebase",
        effectCount: Number(row[3]),
        executionCount: Number(row[4]),
        baseline:
          row[0] === "origin"
            ? { ...f.baselines.origin, id: "origin-before" }
            : row[0] === "later"
              ? { ...f.baselines.selected, id: "later-before" }
              : extraBaseline,
      }));
      const selected = runs.find((run) => run.id === "later")!;
      return {
        checkpoint: {
          baseline: currentBaseline,
          effectSets: options.baselineOnly
            ? []
            : [
                {
                  id: selected.id,
                  rootId: selected.rootId,
                  effectCount: selected.effectCount,
                  executionCount: selected.executionCount,
                },
              ],
        },
        originals: { rootIds: ["image-root", "unselected-image-root"], actionIds },
        runs: options.noRuns ? [] : runs,
      };
    },
  );
  const sources = {
    localSnapshot: captured.local.snapshot,
    sharedHistory: captured.shared.payload,
    executions: captured.executions.payload,
    actions: captured.actions.payload,
    checkpoints: {
      local: captured.local.checkpoint,
      shared: captured.shared.checkpoint,
      executions: captured.executions.checkpoint,
      actions: captured.actions.checkpoint,
    },
    actionArchive: captured.actionArchive.payload,
    runArchive: captured.runArchive.payload,
    actionArchiveCheckpoint: captured.actionArchive.checkpoint,
    runArchiveCheckpoint: captured.runArchive.checkpoint,
  };
  return { db: f.db, captured, sources, catalog };
}
