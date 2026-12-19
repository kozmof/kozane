/** Derive existing recovery asset payloads from complete canonical checkpoint contents. */
import { fields } from "./recovery-action-data.js";
import {
  parseActionHistoryCheckpointDescriptors,
  type ActionHistoryCheckpointDescriptors,
} from "./action-history-checkpoint-store.js";
import { parseLocalRecoverySnapshot } from "./local-recovery.js";
import { requireLocalRecoveryCheckpoint } from "./local-recovery-checkpoint.js";
import {
  parseSharedRecoveryHistoryPayload,
  requireSharedRecoveryCheckpoint,
} from "./shared-recovery-checkpoint.js";
import {
  parseSharedRecoveryExecutionHistory,
  requireSharedRecoveryExecutionCheckpoint,
  sharedRecoveryExecutionAssetManifest,
} from "./shared-recovery-executions.js";
import {
  parseSharedRecoveryActionHistory,
  requireSharedRecoveryActionCheckpoint,
  sharedRecoveryActionAssetManifest,
} from "./shared-recovery-actions.js";
import {
  baselineAssetNames,
  effectAssetNames,
  parseAssetManifest,
  selectAssetManifest,
} from "./asset-manifest.js";
import { localRecoveryAssetManifest } from "./local-recovery-assets.js";
import { describeRecoveryAssets } from "./recovery-asset-checkpoint.js";

export interface ActionHistoryCheckpointAssetSources {
  readonly localSnapshot: unknown;
  readonly sharedHistory: unknown;
  readonly executions: unknown;
  readonly actions: unknown;
  /** Expectations come from trusted capture or registered catalogs, independently of received payloads. */
  readonly checkpoints: ActionHistoryCheckpointDescriptors;
}

/** No SQL or file access. Own the source contents and catalog before hashing any payload. */
export async function describeActionHistoryCheckpointAssets(
  input: ActionHistoryCheckpointAssetSources,
  catalog: unknown,
) {
  const value = fields(input, [
    "localSnapshot",
    "sharedHistory",
    "executions",
    "actions",
    "checkpoints",
  ]);
  const checkpoints = parseActionHistoryCheckpointDescriptors(value.checkpoints),
    localSnapshot = parseLocalRecoverySnapshot(value.localSnapshot),
    sharedHistory = parseSharedRecoveryHistoryPayload(value.sharedHistory),
    executions = parseSharedRecoveryExecutionHistory(value.executions),
    actions = parseSharedRecoveryActionHistory(value.actions),
    available = parseAssetManifest(catalog),
    expected = checkpoints.local.identity;
  await requireLocalRecoveryCheckpoint(localSnapshot, checkpoints.local);
  await requireSharedRecoveryCheckpoint(sharedHistory, checkpoints.shared, expected);
  await requireSharedRecoveryExecutionCheckpoint(
    executions,
    checkpoints.executions,
    expected,
    sharedHistory,
  );
  await requireSharedRecoveryActionCheckpoint(
    actions,
    checkpoints.actions,
    expected,
    executions,
    sharedHistory,
  );
  // Every local identity remains immutable, including released owners and completed uploads.
  localRecoveryAssetManifest(localSnapshot, [available]);
  const local = localRecoveryAssetManifest(localSnapshot);
  selectAssetManifest(
    available,
    local.entries.map(({ name }) => name),
  );
  const history = {
    baseline: {
      id: sharedHistory.selection.baselineId,
      manifest: selectAssetManifest(
        available,
        baselineAssetNames(
          sharedHistory.history.baseline.projection.tables.flatMap(({ name, rows }) =>
            rows.map((row) => ({ table: name, row })),
          ),
        ),
      ),
    },
    effectSets: sharedHistory.history.effectSets.map((set, index) => {
      const execution = executions.effectSets[index];
      const originals = actions.actions.filter(
        (action) => action.rootId === execution.invocation.id,
      );
      return {
        id: set.id,
        manifest: selectAssetManifest(
          available,
          effectAssetNames(
            [execution.invocation, ...execution.executions, ...originals.map(({ input }) => input)],
            set.effects,
          ),
        ),
      };
    }),
  };
  const result = await describeRecoveryAssets({
    binding: { checkpoint: checkpoints.shared, localCheckpoint: checkpoints.local },
    localSnapshot,
    sharedHistory,
    history,
  });
  sharedRecoveryExecutionAssetManifest(executions, result.payload.history);
  sharedRecoveryActionAssetManifest(actions, result.payload.manifest);
  return result;
}
