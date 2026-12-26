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

export async function resolveWorkspaceSelection(
  tx: Tx | ReadTx,
  expected: ActionWorkspaceIdentity,
  input: unknown,
) {
  const identity = ownWorkspaceIdentity(expected),
    selection = parseActionHistoryCheckpointSelection(input);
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
    authority.epochId !== identity.epochId ||
    selection.baseline.id !== (restored?.selection.baseline.id ?? identity.epochId) ||
    JSON.stringify(selection.baseline.projection) !== JSON.stringify(baseline.projection)
  )
    throw Error("Workspace restoration baseline or identity mismatch");
  const roots = selection.effectSets.length
    ? await readActionHistoryRootsInTx(
        tx,
        selection.effectSets.map(({ rootId }) => rootId),
      )
    : null;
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
}
