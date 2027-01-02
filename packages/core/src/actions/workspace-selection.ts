/** Resolve a trusted ordered selection against retained canonical workspace history. */
import type { Tx, ReadTx } from "../database.js";
import {
  actionWorkspaceEnrollmentInTx,
  type ActionWorkspaceIdentity,
} from "./workspace-enrollment.js";
import { parseActionHistoryCheckpointSelection } from "./action-history-checkpoint.js";
import { readWorkspaceBaseline, ownWorkspaceIdentity } from "./workspace-baseline.js";
import { readActionHistoryRootsInTx } from "./history-reader.js";
import {
  reconstructSharedRecoveryProjection,
  type SharedRecoveryEffect,
} from "./shared-recovery.js";
import { readRecoveryEpochActivation } from "./recovery-action-history.js";
import { array } from "./recovery-action-data.js";

/** Bound concurrently owned selection inputs during archive reconstruction. */
export const WORKSPACE_SELECTION_BATCH_MAX = 16;

export async function resolveWorkspaceSelection(
  tx: Tx | ReadTx,
  expected: ActionWorkspaceIdentity,
  input: unknown,
) {
  return (await resolveWorkspaceSelections(tx, expected, [input]))[0]!;
}

/** Internal batch within one owning snapshot. Every invocation reads fresh authority and history. */
export async function resolveWorkspaceSelections(
  tx: Tx | ReadTx,
  expected: ActionWorkspaceIdentity,
  inputs: readonly unknown[],
) {
  const identity = ownWorkspaceIdentity(expected);
  const owned = array(inputs);
  if (owned.length > WORKSPACE_SELECTION_BATCH_MAX)
    throw Error("Workspace selection batch exceeds its limit");
  const selections = owned.map(parseActionHistoryCheckpointSelection);
  if (!selections.length) return Object.freeze([]);
  const enrolled = await actionWorkspaceEnrollmentInTx(tx),
    restored = enrolled ? null : await readRecoveryEpochActivation(tx),
    baseline = enrolled
      ? await readWorkspaceBaseline(tx, identity.epochId)
      : restored
        ? { projection: restored.selection.baseline.projection }
        : null,
    authority = enrolled ?? restored?.destinationIdentity;
  if (
    !authority ||
    !baseline ||
    authority.workspaceId !== identity.workspaceId ||
    authority.deviceId !== identity.deviceId ||
    authority.epochId !== identity.epochId
  )
    throw Error("Workspace restoration baseline or identity mismatch");
  const baselineId = restored?.selection.baseline.id ?? identity.epochId;
  const baselineRows = JSON.stringify(baseline.projection);
  for (const selection of selections)
    if (
      selection.baseline.id !== baselineId ||
      JSON.stringify(selection.baseline.projection) !== baselineRows
    )
      throw Error("Workspace restoration baseline or identity mismatch");
  const rootIds = selections.flatMap((selection) =>
    selection.effectSets.map(({ rootId }) => rootId),
  );
  const roots = rootIds.length ? await readActionHistoryRootsInTx(tx, rootIds) : null;
  return Object.freeze(
    selections.map((selection) => {
      const effectSets: { id: string; effects: readonly SharedRecoveryEffect[] }[] = [];
      for (const selected of selection.effectSets) {
        const root = roots?.get(selected.rootId);
        if (
          !root ||
          root.root.epochId !== identity.epochId ||
          root.root.schemaId !== baseline.projection.schemaId
        )
          throw Error("Workspace restoration root epoch or schema mismatch");
        const set = root.effectSets.find((set) => set.id === selected.id);
        if (
          !set ||
          set.effects.length !== selected.effectCount ||
          set.execution.executions.length !== selected.executionCount
        )
          throw Error("Workspace restoration requires the complete selected execution set");
        effectSets.push({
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
      const projection = reconstructSharedRecoveryProjection(
        { baseline: selection.baseline, effectSets },
        {
          baselineId: selection.baseline.id,
          effectSets: selection.effectSets.map(({ id, effectCount }) => ({ id, effectCount })),
        },
      );
      return Object.freeze({ selection, projection });
    }),
  );
}
