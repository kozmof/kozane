/** Derive current and broader image requirements from verified canonical archive contents. */
import { fields } from "./recovery-action-data.js";
import { parseActionHistoryCheckpointDescriptors } from "./action-history-checkpoint-store.js";
import {
  describeActionHistoryCheckpointAssets,
  type ActionHistoryCheckpointAssetSources,
} from "./action-history-checkpoint-assets.js";
import { parseLocalRecoverySnapshot } from "./local-recovery.js";
import { parseSharedRecoveryHistoryPayload } from "./shared-recovery-checkpoint.js";
import { parseSharedRecoveryExecutionHistory } from "./shared-recovery-executions.js";
import { parseSharedRecoveryActionHistory } from "./shared-recovery-actions.js";
import {
  parseSharedRecoveryActionArchive,
  parseSharedRecoveryActionArchiveCheckpoint,
  type SharedRecoveryActionArchiveCheckpoint,
} from "./shared-recovery-action-archive.js";
import {
  parseSharedRecoveryRunArchive,
  parseSharedRecoveryRunArchiveCheckpoint,
  requireSharedRecoveryRunArchiveCheckpoint,
  type SharedRecoveryRunArchiveCheckpoint,
} from "./shared-recovery-run-archive.js";
import {
  baselineAssetNames,
  effectAssetNames,
  parseAssetManifest,
  selectAssetManifest,
} from "./asset-manifest.js";
import { describeRunArchiveAssets } from "./run-archive-asset-checkpoint.js";
import { SharedRecoveryError } from "./shared-recovery.js";

export interface ActionHistoryArchiveAssetSources extends ActionHistoryCheckpointAssetSources {
  readonly actionArchive: unknown;
  readonly runArchive: unknown;
  /** Independently trusted expectations from capture or registered catalogs. */
  readonly actionArchiveCheckpoint: SharedRecoveryActionArchiveCheckpoint;
  readonly runArchiveCheckpoint: SharedRecoveryRunArchiveCheckpoint;
}

/** No SQL or file access. Own all six sources, expectations and catalog before hashing yields. */
export async function describeActionHistoryArchiveAssets(
  input: ActionHistoryArchiveAssetSources,
  catalog: unknown,
) {
  const value = fields(input, [
    "localSnapshot",
    "sharedHistory",
    "executions",
    "actions",
    "checkpoints",
    "actionArchive",
    "runArchive",
    "actionArchiveCheckpoint",
    "runArchiveCheckpoint",
  ]);
  const checkpoints = parseActionHistoryCheckpointDescriptors(value.checkpoints),
    localSnapshot = parseLocalRecoverySnapshot(value.localSnapshot),
    sharedHistory = parseSharedRecoveryHistoryPayload(value.sharedHistory),
    executions = parseSharedRecoveryExecutionHistory(value.executions),
    actions = parseSharedRecoveryActionHistory(value.actions),
    actionArchive = parseSharedRecoveryActionArchive(value.actionArchive),
    runArchive = parseSharedRecoveryRunArchive(value.runArchive),
    actionArchiveCheckpoint = parseSharedRecoveryActionArchiveCheckpoint(
      value.actionArchiveCheckpoint,
    ),
    runArchiveCheckpoint = parseSharedRecoveryRunArchiveCheckpoint(value.runArchiveCheckpoint),
    available = parseAssetManifest(catalog);
  if (
    JSON.stringify(actionArchiveCheckpoint.checkpoint) !== JSON.stringify(checkpoints.actions) ||
    JSON.stringify(runArchiveCheckpoint.checkpoint) !== JSON.stringify(actionArchiveCheckpoint)
  )
    throw new SharedRecoveryError(
      "Canonical archive asset expectations do not retain the same source chain",
    );
  await requireSharedRecoveryRunArchiveCheckpoint(
    runArchive,
    runArchiveCheckpoint,
    checkpoints.local.identity,
    { actionArchive, originals: actions, executions, sharedHistory },
  );
  const currentAssets = await describeActionHistoryCheckpointAssets(
    { localSnapshot, sharedHistory, executions, actions, checkpoints },
    available,
  );
  const history = {
    effectSets: runArchive.effectSets.map((set) => ({
      id: set.id,
      history: {
        baseline: {
          id: set.history.selection.baselineId,
          manifest: selectAssetManifest(
            available,
            baselineAssetNames(
              set.history.history.baseline.projection.tables.flatMap(({ name, rows }) =>
                rows.map((row) => ({ table: name, row })),
              ),
            ),
          ),
        },
        effectSets: [
          {
            id: set.id,
            manifest: selectAssetManifest(
              available,
              effectAssetNames(
                [
                  set.executions.effectSets[0].invocation,
                  ...set.executions.effectSets[0].executions,
                ],
                set.history.history.effectSets[0].effects,
              ),
            ),
          },
        ],
      },
    })),
  };
  const originalImages = selectAssetManifest(
    available,
    effectAssetNames(
      actionArchive.actions.map(({ input }) => input),
      [],
    ),
  );
  const runAssets = await describeRunArchiveAssets({
    binding: { checkpoint: runArchiveCheckpoint, localCheckpoint: checkpoints.local },
    assetCheckpoint: currentAssets.checkpoint,
    history,
    originalImages,
    localSnapshot,
    sharedHistory,
    executions,
    originalActions: actions,
    actionArchive,
    runArchive,
    currentAssets: currentAssets.payload,
  });
  return Object.freeze({ currentAssets, runAssets });
}
