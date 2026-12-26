/** Capture existing recovery formats from canonical history and a host-owned baseline and selection. */
import type { DB, ReadTx } from "../database.js";
import { array, fields, id, integer } from "./recovery-action-data.js";
import { parseLocalRecoveryIdentity, type LocalRecoveryIdentity } from "./local-recovery.js";
import {
  captureRecoveryCheckpoint,
  type CapturedRecoveryCheckpoint,
} from "./recovery-checkpoint-capture.js";
import {
  readActionHistoryRootsInTx,
  requireActionHistoryReadState,
  type ActionHistoryRoot,
} from "./history-reader.js";
import {
  SharedRecoveryError,
  parseSharedRecoveryProjection,
  type SharedRecoveryProjection,
} from "./shared-recovery.js";
import {
  describeSharedRecoveryExecutions,
  type SharedRecoveryExecutionSet,
} from "./shared-recovery-executions.js";
import {
  describeSharedRecoveryActions,
  parseRecoveryOriginalActionRecords,
  requireRecoveryActionOriginals,
  type SharedRecoveryActionRecord,
} from "./shared-recovery-actions.js";

export interface ActionHistoryCheckpointSelection {
  readonly baseline: { readonly id: string; readonly projection: SharedRecoveryProjection };
  /** Host-established materialization order and expected counts, read in the supplied snapshot. */
  readonly effectSets: readonly {
    readonly id: string;
    readonly rootId: string;
    readonly effectCount: number;
    readonly executionCount: number;
  }[];
}
export interface CapturedActionHistoryCheckpoint extends CapturedRecoveryCheckpoint {
  readonly executions: Awaited<ReturnType<typeof describeSharedRecoveryExecutions>>;
  readonly actions: Awaited<ReturnType<typeof describeSharedRecoveryActions>>;
}
/** Internal owned selection parser shared with broader archive capture. */
export function parseActionHistoryCheckpointSelection(
  input: unknown,
): ActionHistoryCheckpointSelection {
  const value = fields(input, ["baseline", "effectSets"]);
  const baseline = fields(value.baseline, ["id", "projection"]);
  const effectSets = array(value.effectSets).map((input) => {
    const value = fields(input, ["id", "rootId", "effectCount", "executionCount"]);
    return Object.freeze({
      id: id(value.id),
      rootId: id(value.rootId),
      effectCount: integer(value.effectCount, 0),
      executionCount: integer(value.executionCount, 1),
    });
  });
  if (new Set(effectSets.map((entry) => entry.id)).size !== effectSets.length)
    throw new SharedRecoveryError("Duplicate canonical checkpoint effect-set selection");
  return Object.freeze({
    baseline: Object.freeze({
      id: id(baseline.id),
      projection: parseSharedRecoveryProjection(baseline.projection),
    }),
    effectSets: Object.freeze(effectSets),
  });
}

/** No source writes or file access. All content hashes start after successful read completion. */
export async function captureActionHistoryCheckpoint(
  db: DB,
  identity: LocalRecoveryIdentity,
  readSelection: (tx: ReadTx) => Promise<ActionHistoryCheckpointSelection>,
): Promise<CapturedActionHistoryCheckpoint> {
  const expected = parseLocalRecoveryIdentity(identity);
  if (typeof readSelection !== "function")
    throw new SharedRecoveryError("Canonical checkpoint capture requires a selection reader");
  let retained:
    | {
        selected: ActionHistoryCheckpointSelection;
        executions: readonly SharedRecoveryExecutionSet[];
        actions: readonly SharedRecoveryActionRecord[];
      }
    | undefined;
  const captured = await captureRecoveryCheckpoint(db, expected, async (tx) => {
    await requireActionHistoryReadState(tx);
    const selected = parseActionHistoryCheckpointSelection(await readSelection(tx));
    await requireActionHistoryReadState(tx);
    if (selected.baseline.projection.schemaId !== expected.schemaId)
      throw new SharedRecoveryError("Canonical checkpoint baseline schema mismatch");
    const roots = selected.effectSets.length
      ? await readActionHistoryRootsInTx(
          tx,
          selected.effectSets.map(({ rootId }) => rootId),
        )
      : new Map<string, ActionHistoryRoot | null>();
    for (const root of roots.values()) {
      if (!root) throw new SharedRecoveryError("Missing canonical checkpoint root");
      if (root.root.epochId !== expected.epochId || root.root.schemaId !== expected.schemaId)
        throw new SharedRecoveryError("Canonical checkpoint root epoch or schema mismatch");
    }
    const executions: SharedRecoveryExecutionSet[] = [];
    const effectSets = [];
    for (const entry of selected.effectSets) {
      const root = roots.get(entry.rootId)!;
      const set = root.effectSets.find((set) => set.id === entry.id);
      if (!set)
        throw new SharedRecoveryError("Missing canonical checkpoint effect set for its root");
      if (
        set.effects.length !== entry.effectCount ||
        set.execution.executions.length !== entry.executionCount
      )
        throw new SharedRecoveryError(
          "Canonical checkpoint counts differ from the trusted selection",
        );
      executions.push(set.execution);
      effectSets.push(
        Object.freeze({
          id: entry.id,
          effects: Object.freeze(
            set.effects.map(({ ord, table, key, op, before, after }) =>
              Object.freeze({ ord, table, key, op, before, after }),
            ),
          ),
        }),
      );
    }
    const originals = [...roots.values()]
      .flatMap((root) => [...root!.actions])
      .sort((left, right) =>
        BigInt(left.seq) < BigInt(right.seq) ? -1 : BigInt(left.seq) > BigInt(right.seq) ? 1 : 0,
      );
    const actions = parseRecoveryOriginalActionRecords(
      originals,
      originals.map((action) => action.id),
      [...roots.keys()],
      expected,
    );
    // The existing original-action format requires selected executions to retain their original parents.
    requireRecoveryActionOriginals(actions, { effectSets: executions });
    retained = Object.freeze({ selected, executions: Object.freeze(executions), actions });
    return {
      history: { baseline: selected.baseline, effectSets },
      selection: {
        baselineId: selected.baseline.id,
        effectSets: selected.effectSets.map(({ id, effectCount }) => ({ id, effectCount })),
      },
    };
  });
  if (!retained)
    throw new SharedRecoveryError("Canonical checkpoint capture requires a completed read");
  const executions = await describeSharedRecoveryExecutions({
    checkpoint: captured.shared.checkpoint,
    sharedHistory: captured.shared.payload,
    selection: {
      baselineId: retained.selected.baseline.id,
      effectSets: retained.selected.effectSets.map(({ id, rootId, executionCount }) => ({
        id,
        rootId,
        executionCount,
      })),
    },
    effectSets: retained.executions,
  });
  const actions = await describeSharedRecoveryActions({
    checkpoint: executions.checkpoint,
    executions: executions.payload,
    sharedHistory: captured.shared.payload,
    selection: { actionIds: retained.actions.map((action) => action.id) },
    actions: retained.actions,
  });
  return Object.freeze({ ...captured, executions, actions });
}
