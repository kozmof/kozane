/** Capture broader originals and independent run contexts alongside a canonical checkpoint. */
import type { DB, ReadTx } from "../database.js";
import { array, fields, id, integer } from "./recovery-action-data.js";
import { parseLocalRecoveryIdentity, type LocalRecoveryIdentity } from "./local-recovery.js";
import {
  captureActionHistoryCheckpoint,
  parseActionHistoryCheckpointSelection,
  type ActionHistoryCheckpointSelection,
  type CapturedActionHistoryCheckpoint,
} from "./action-history-checkpoint.js";
import {
  readActionHistoryRootsInTx,
  requireActionHistoryReadState,
  type ActionHistoryRoot,
} from "./history-reader.js";
import {
  SharedRecoveryError,
  parseSharedRecoveryProjection,
  reconstructSharedRecoveryProjection,
  type SharedRecoveryHistory,
} from "./shared-recovery.js";
import { describeSharedRecoveryHistory } from "./shared-recovery-checkpoint.js";
import {
  describeSharedRecoveryExecutions,
  type SharedRecoveryExecutionSet,
} from "./shared-recovery-executions.js";
import {
  parseRecoveryOriginalActionRecords,
  requireRecoveryActionOriginals,
  type SharedRecoveryActionRecord,
} from "./shared-recovery-actions.js";
import {
  describeSharedRecoveryActionArchive,
  type SharedRecoveryActionArchiveSelection,
} from "./shared-recovery-action-archive.js";
import { describeSharedRecoveryRunArchive } from "./shared-recovery-run-archive.js";
import type { SharedRecoveryEffectSetSource } from "./shared-recovery-retained-history.js";

export interface ActionHistoryArchivesSelection {
  readonly checkpoint: ActionHistoryCheckpointSelection;
  /** Complete first-record inventory for each declared root, in global sequence order. */
  readonly originals: SharedRecoveryActionArchiveSelection;
  /** Independent before-state and expected counts for every run the host requires. */
  readonly runs: readonly {
    readonly id: string;
    readonly rootId: string;
    readonly source: SharedRecoveryEffectSetSource;
    readonly baseline: ActionHistoryCheckpointSelection["baseline"];
    readonly effectCount: number;
    readonly executionCount: number;
  }[];
}
export interface CapturedActionHistoryArchives extends CapturedActionHistoryCheckpoint {
  readonly actionArchive: Awaited<ReturnType<typeof describeSharedRecoveryActionArchive>>;
  readonly runArchive: Awaited<ReturnType<typeof describeSharedRecoveryRunArchive>>;
}
function selection(input: unknown): ActionHistoryArchivesSelection {
  const value = fields(input, ["checkpoint", "originals", "runs"]),
    checkpoint = parseActionHistoryCheckpointSelection(value.checkpoint),
    originals = fields(value.originals, ["rootIds", "actionIds"]),
    rootIds = array(originals.rootIds).map(id),
    actionIds = array(originals.actionIds).map(id),
    roots = new Set(rootIds),
    actions = new Map(actionIds.map((id, index) => [id, index]));
  if (
    roots.size !== rootIds.length ||
    actions.size !== actionIds.length ||
    rootIds.some(
      (root, index) =>
        !actions.has(root) || (index > 0 && actions.get(root)! <= actions.get(rootIds[index - 1])!),
    ) ||
    checkpoint.effectSets.some(({ rootId }) => !roots.has(rootId)) ||
    (!rootIds.length && actionIds.length)
  )
    throw new SharedRecoveryError("Invalid canonical archive original inventory");
  const runs = array(value.runs).map((input) => {
    const run = fields(input, [
        "id",
        "rootId",
        "source",
        "baseline",
        "effectCount",
        "executionCount",
      ]),
      baseline = fields(run.baseline, ["id", "projection"]);
    if (run.source !== "origin" && run.source !== "rebase" && run.source !== "authoritative")
      throw new SharedRecoveryError("Invalid canonical archive run source");
    return Object.freeze({
      id: id(run.id),
      rootId: id(run.rootId),
      source: run.source,
      baseline: Object.freeze({
        id: id(baseline.id),
        projection: parseSharedRecoveryProjection(baseline.projection),
      }),
      effectCount: integer(run.effectCount, 0),
      executionCount: integer(run.executionCount, 1),
    });
  });
  const byId = new Map(runs.map((run) => [run.id, run]));
  if (byId.size !== runs.length || runs.some(({ rootId }) => !roots.has(rootId)))
    throw new SharedRecoveryError("Duplicate canonical archive run or root outside inventory");
  for (const current of checkpoint.effectSets) {
    const run = byId.get(current.id);
    if (
      !run ||
      run.rootId !== current.rootId ||
      run.effectCount !== current.effectCount ||
      run.executionCount !== current.executionCount
    )
      throw new SharedRecoveryError("Canonical archive inventory omits selected checkpoint runs");
  }
  return Object.freeze({
    checkpoint,
    originals: Object.freeze({
      rootIds: Object.freeze(rootIds),
      actionIds: Object.freeze(actionIds),
    }),
    runs: Object.freeze(runs),
  });
}
type ReadRun = {
  readonly entry: ActionHistoryArchivesSelection["runs"][number];
  readonly history: SharedRecoveryHistory;
  readonly execution: SharedRecoveryExecutionSet;
};

/** Read all six contents in one snapshot. Hash only after successful read commit and cleanup. */
export async function captureActionHistoryArchives(
  db: DB,
  identity: LocalRecoveryIdentity,
  readSelection: (tx: ReadTx) => Promise<ActionHistoryArchivesSelection>,
): Promise<CapturedActionHistoryArchives> {
  const expected = parseLocalRecoveryIdentity(identity);
  if (typeof readSelection !== "function")
    throw new SharedRecoveryError("Canonical archive capture requires a selection reader");
  let retained:
    | {
        selected: ActionHistoryArchivesSelection;
        actions: readonly SharedRecoveryActionRecord[];
        runs: readonly ReadRun[];
      }
    | undefined;
  const captured = await captureActionHistoryCheckpoint(db, expected, async (tx) => {
    const selected = selection(await readSelection(tx));
    await requireActionHistoryReadState(tx);
    const roots = selected.originals.rootIds.length
      ? await readActionHistoryRootsInTx(tx, selected.originals.rootIds)
      : new Map<string, ActionHistoryRoot | null>();
    for (const root of roots.values()) {
      if (!root) throw new SharedRecoveryError("Missing canonical archive root");
      if (root.root.epochId !== expected.epochId || root.root.schemaId !== expected.schemaId)
        throw new SharedRecoveryError("Canonical archive root epoch or schema mismatch");
    }
    const actions = parseRecoveryOriginalActionRecords(
      [...roots.values()].flatMap((root) => [...root!.actions]),
      selected.originals.actionIds,
      selected.originals.rootIds,
      expected,
    );
    const applied = new Set(selected.checkpoint.effectSets.map(({ id }) => id));
    const setsByRoot = new Map(
      [...roots].map(([id, root]) => [id, new Map(root!.effectSets.map((set) => [set.id, set]))]),
    );
    const runs = selected.runs.map((entry) => {
      const set = setsByRoot.get(entry.rootId)?.get(entry.id);
      if (
        !set ||
        set.source !== entry.source ||
        set.effects.length !== entry.effectCount ||
        set.execution.executions.length !== entry.executionCount
      )
        throw new SharedRecoveryError("Canonical archive run provenance or counts mismatch");
      const history = {
        baseline: entry.baseline,
        effectSets: [
          {
            id: entry.id,
            effects: set.effects.map(({ ord, table, key, op, before, after }) => ({
              ord,
              table,
              key,
              op,
              before,
              after,
            })),
          },
        ],
      };
      if (entry.baseline.projection.schemaId !== expected.schemaId)
        throw new SharedRecoveryError("Canonical archive baseline schema mismatch");
      // Selected runs are reconstructed below in materialization order, after
      // checking each before-state. Independent archived branches are checked here.
      if (!applied.has(entry.id))
        reconstructSharedRecoveryProjection(history, {
          baselineId: entry.baseline.id,
          effectSets: [{ id: entry.id, effectCount: entry.effectCount }],
        });

      return { entry, history, execution: set.execution };
    });
    requireRecoveryActionOriginals(actions, { effectSets: runs.map((run) => run.execution) });
    const byId = new Map(runs.map((run) => [run.entry.id, run]));
    let before = selected.checkpoint.baseline.projection;
    for (const current of selected.checkpoint.effectSets) {
      const run = byId.get(current.id)!;
      if (JSON.stringify(run.entry.baseline.projection) !== JSON.stringify(before))
        throw new SharedRecoveryError(
          "Canonical archive selected before-state differs from materialization",
        );
      before = reconstructSharedRecoveryProjection(run.history, {
        baselineId: run.entry.baseline.id,
        effectSets: [{ id: current.id, effectCount: current.effectCount }],
      });
    }
    retained = { selected, actions, runs };
    return selected.checkpoint;
  });
  if (!retained)
    throw new SharedRecoveryError("Canonical archive capture requires a completed read");
  const sources = {
    originals: captured.actions.payload,
    executions: captured.executions.payload,
    sharedHistory: captured.shared.payload,
  };
  const actionArchive = await describeSharedRecoveryActionArchive({
    ...sources,
    checkpoint: captured.actions.checkpoint,
    selection: retained.selected.originals,
    actions: retained.actions,
  });
  const effectSets = [];
  for (const { entry, history, execution } of retained.runs) {
    const shared = await describeSharedRecoveryHistory(history, expected, {
        baselineId: entry.baseline.id,
        effectSets: [{ id: entry.id, effectCount: entry.effectCount }],
      }),
      executions = await describeSharedRecoveryExecutions({
        checkpoint: shared.checkpoint,
        sharedHistory: shared.payload,
        selection: {
          baselineId: entry.baseline.id,
          effectSets: [
            { id: entry.id, rootId: entry.rootId, executionCount: entry.executionCount },
          ],
        },
        effectSets: [execution],
      });
    effectSets.push({
      id: entry.id,
      rootId: entry.rootId,
      source: entry.source,
      history: shared.payload,
      executions: executions.payload,
    });
  }
  const runArchive = await describeSharedRecoveryRunArchive({
    ...sources,
    actionArchive: actionArchive.payload,
    checkpoint: actionArchive.checkpoint,
    selection: {
      effectSets: retained.selected.runs.map(({ baseline, ...entry }) => ({
        ...entry,
        baselineId: baseline.id,
      })),
    },
    effectSets,
  });
  return Object.freeze({ ...captured, actionArchive, runArchive });
}
