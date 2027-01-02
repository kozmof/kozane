/** Validate canonical originals and build SQL rows without reading or changing a database. */
import { migrations } from "../generated/migrations.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import type { parseRecoveryBundleSources } from "./recovery-bundle-index.js";
import { parseTaggedRow, taggedRowKey, type TaggedRow, type TaggedValue } from "./row-codec.js";
import { RecoveryActionHistoryError } from "./recovery-action-history-errors.js";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const text = (value: string | null): TaggedValue => (value === null ? ["null"] : ["text", value]);
const integer = (value: string | number): TaggedValue => ["integer", String(value)];

export function planRecoveryActionHistory(contents: ReturnType<typeof parseRecoveryBundleSources>) {
  const { actionArchive, runArchive } = contents,
    actions = actionArchive.actions,
    sets = runArchive.effectSets;
  for (const rootId of actionArchive.selection.rootIds) {
    const originals = actions.filter((action) => action.rootId === rootId),
      origins = sets.filter((set) => set.rootId === rootId && set.source === "origin");
    if (origins.length !== 1)
      throw new RecoveryActionHistoryError(
        "Canonical history restoration requires exactly one origin for every archived root",
      );
    const origin = origins[0].executions.effectSets[0];
    const root = originals.find((action) => action.id === rootId)!;
    if (originals.some((action) => action.deviceId !== root.deviceId || action.hlc !== root.hlc))
      throw new RecoveryActionHistoryError(
        "Canonical originals must retain one device and clock per root",
      );
    if (origin.executions.length !== originals.length)
      throw new RecoveryActionHistoryError("Canonical origin must execute every archived original");
    const byId = new Map(originals.map((action) => [action.id, action]));
    for (const entry of origin.executions) {
      const original = byId.get(entry.id);
      if (
        !original ||
        !same(entry.input, original.input) ||
        (entry.parentId !== null && !same(entry.generated, original.generated))
      )
        throw new RecoveryActionHistoryError(
          "Canonical origin differs from its first-recorded inputs or bindings",
        );
    }
  }
  const rows: Record<string, TaggedRow[]> = {
    action: [],
    action_effect_set: [],
    action_execution: [],
    action_effect: [],
    action_context: [
      parseTaggedRow({
        singleton: integer(1),
        root_id: text(null),
        action_id: text(null),
        effect_set_id: text(null),
        next_ord: integer(0),
        next_execution_ord: integer(0),
        mode: text("record"),
      }),
    ],
  };
  for (const action of actions)
    rows.action.push(
      parseTaggedRow({
        seq: integer(action.seq),
        id: text(action.id),
        root_id: text(action.rootId),
        parent_id: text(action.parentId),
        kind: text(action.kind),
        contract_ver: integer(action.contractVersion),
        input: text(JSON.stringify(action.input)),
        generated: text(JSON.stringify(action.generated)),
        hlc: text(action.hlc),
        device_id: text(action.deviceId),
        epoch_id: text(action.epochId),
        schema_ver: integer(migrations.at(-1)!.idx),
      }),
    );
  const groups = sets.map((set) => {
    const execution = set.executions.effectSets[0],
      row = parseTaggedRow({
        id: text(set.id),
        root_id: text(set.rootId),
        source: text(set.source),
        complete: integer(1),
      }),
      executions = execution.executions.map((entry) =>
        parseTaggedRow({
          effect_set_id: text(set.id),
          action_id: text(entry.id),
          parent_id: text(entry.parentId),
          kind: text(entry.kind),
          contract_ver: integer(entry.contractVersion),
          execution_ord: integer(entry.executionOrd),
          input: text(JSON.stringify(entry.input)),
          generated: text(JSON.stringify(entry.generated)),
        }),
      ),
      effects = set.history.history.effectSets[0].effects.map((effect, index) =>
        parseTaggedRow({
          effect_set_id: text(set.id),
          root_id: text(set.rootId),
          action_id: text(execution.effects[index].actionId),
          ord: integer(effect.ord),
          tbl: text(effect.table),
          op: text(effect.op),
          row_key: text(JSON.stringify(effect.key)),
          before_image: text(effect.before === null ? null : JSON.stringify(effect.before)),
          after_image: text(effect.after === null ? null : JSON.stringify(effect.after)),
        }),
      );
    rows.action_effect_set.push(row);
    rows.action_execution.push(...executions);
    rows.action_effect.push(...effects);
    return { id: set.id, row, executions, effects };
  });
  return {
    rows,
    groups,
    receipt: Object.fromEntries(
      canonicalSchemaManifest
        .filter((table) => table.type === "table" && rows[table.name])
        .map(({ name }) => [name, rows[name].map(taggedRowKey).sort()]),
    ),
    maxSequence: actions.at(-1)?.seq ?? null,
  };
}
export type RecoveryActionHistoryPlan = ReturnType<typeof planRecoveryActionHistory>;
