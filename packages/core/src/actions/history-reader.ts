/** Read canonical retained history in one snapshot. Selection and baseline authority belong to the host. */
import { sql } from "drizzle-orm";
import { withReadTx, type DB, type Tx, type ReadTx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { chunked, STATEMENT_PARAMS_MAX } from "../constants/limits.js";
import { migrations } from "../generated/migrations.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { bindings, fields, id, integer, invocation, json } from "./recovery-action-data.js";
import type { InputLimits } from "../services/prepare-input.js";
import { actionInputLimits } from "./input-limits.js";
import type { ActionBindingMap } from "./bindings.js";
import type { ActionInvocation } from "./execution.js";
import type { ActionHistoryCaptureOptions } from "./history-capture.js";
import { requireRecoveryDestinationSchema } from "./recovery-destination.js";
import { captureRowSql, decodeCapturedRow } from "./sql-codec.js";
import { parseTaggedRow, taggedRowKey, type TaggedRow } from "./row-codec.js";
import { createRowProjection, type ProjectionRow } from "./projection.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";
import {
  parseRecoveryOriginalActionRecords,
  type SharedRecoveryActionRecord,
} from "./shared-recovery-actions.js";
import {
  parseRecoveryExecutionSet,
  type SharedRecoveryExecutionSet,
} from "./shared-recovery-executions.js";
import type { OriginHistoryPublication } from "./history-writer.js";

export interface ActionHistoryEffectSet {
  readonly id: string;
  readonly source: "origin" | "rebase" | "authoritative";
  readonly execution: SharedRecoveryExecutionSet;
  readonly effects: OriginHistoryPublication["effects"];
}
export interface ActionHistoryRoot {
  readonly root: SharedRecoveryActionRecord;
  /** Originals in exact first-record sequence order, including children omitted by later executions. */
  readonly actions: readonly SharedRecoveryActionRecord[];
  /** Sorted by ID for stable inspection. This is not materialization or execution order. */
  readonly effectSets: readonly ActionHistoryEffectSet[];
}
export interface ActionHistoryOriginExpectation {
  readonly capture: Omit<ActionHistoryCaptureOptions, "source"> & { readonly source: "origin" };
  readonly invocation: ActionInvocation;
  /** The complete original root binding map, including allocations unused by later runs. */
  readonly generated: ActionBindingMap;
}
export type ActionHistoryOriginInspection =
  | { readonly status: "absent" }
  | {
      readonly status: "recorded";
      readonly history: ActionHistoryRoot;
      readonly origin: ActionHistoryEffectSet;
    };
export class ActionHistoryReadError extends Error {
  override readonly name = "ActionHistoryReadError";
}
function text(row: TaggedRow, column: string): string {
  const value = row[column];
  if (value?.[0] !== "text") throw new ActionHistoryReadError(`History requires TEXT ${column}`);
  return value[1];
}
function nullableText(row: TaggedRow, column: string): string | null {
  return row[column]?.[0] === "null" ? null : text(row, column);
}
function integerText(row: TaggedRow, column: string): string {
  const value = row[column];
  if (value?.[0] !== "integer")
    throw new ActionHistoryReadError(`History requires INTEGER ${column}`);
  return value[1];
}
function count(row: TaggedRow, column: string, minimum = 0): number {
  return integer(Number(integerText(row, column)), minimum);
}
function data(row: TaggedRow, column: string, limits?: InputLimits): unknown {
  const value = text(row, column),
    parsed = JSON.parse(value);
  if (JSON.stringify(parsed) !== value)
    throw new ActionHistoryReadError(`History requires canonical JSON ${column}`);
  return json(parsed, limits);
}
function recordedInput(row: TaggedRow): unknown {
  return data(row, "input", actionInputLimits(text(row, "kind")));
}
async function rows(tx: Tx | ReadTx, table: string, where: ReturnType<typeof sql>) {
  const definition = canonicalSchemaManifest.find(
    (entry) => entry.type === "table" && entry.name === table,
  )!;
  const captured = await tx.values(
    sql`SELECT ${sql.raw(captureRowSql(definition.columns!.map((column) => String(column[1]))))} FROM main.${sql.identifier(table)} ${where}`,
  );
  const decoded: TaggedRow[] = [];
  for (let index = 0; index < captured.length; index++) {
    const value = captured[index][0];
    // Release each hex-encoded record as its decoded row takes over ownership.
    captured[index] = [];
    decoded.push(decodeCapturedRow(String(value)));
  }
  return decoded;
}

/** Missing roots return null. Child IDs, pending history and unsupported or malformed records refuse the read. */
export async function readActionHistoryRoot(
  db: DB | Tx | ReadTx,
  rootId: string,
): Promise<ActionHistoryRoot | null> {
  const wanted = id(rootId);
  return isDatabaseHandle(db as DB | Tx)
    ? withReadTx(db as DB, (tx) => readRoot(tx, wanted))
    : readRoot(db as Tx | ReadTx, wanted);
}

/** Match an independently retained origin request. Conflicts and partial history refuse inspection. */
export async function inspectActionHistoryOrigin(
  db: DB | Tx | ReadTx,
  expected: ActionHistoryOriginExpectation,
): Promise<ActionHistoryOriginInspection> {
  const input = fields(expected, ["capture", "invocation", "generated"]);
  const capture = fields(input.capture, [
    "id",
    "source",
    "deviceId",
    "epochId",
    "hlc",
    "schemaVersion",
  ]);
  const wanted = Object.freeze({
    capture: Object.freeze({
      id: id(capture.id),
      deviceId: id(capture.deviceId),
      epochId: id(capture.epochId),
      hlc: id(capture.hlc),
      schemaVersion: integer(capture.schemaVersion, 0),
    }),
    invocation: invocation(input.invocation),
    generated: bindings(input.generated),
  });
  if (capture.source !== "origin" || wanted.capture.schemaVersion !== migrations.at(-1)!.idx)
    throw new ActionHistoryReadError(
      "Origin inspection requires the current schema and origin source",
    );

  const inspect = async (tx: Tx | ReadTx): Promise<ActionHistoryOriginInspection> => {
    const history = await readRoot(tx, wanted.invocation.id);
    if (!history) {
      const collision = await tx.values(
        sql`SELECT 1 FROM main.action_effect_set WHERE id=${wanted.capture.id} LIMIT 1`,
      );
      if (collision.length)
        throw new ActionHistoryReadError("Expected origin effect-set identity is already in use");
      return Object.freeze({ status: "absent" });
    }
    const { root } = history;
    const origin = history.effectSets.find((set) => set.source === "origin")!;
    if (
      origin.id !== wanted.capture.id ||
      root.deviceId !== wanted.capture.deviceId ||
      root.epochId !== wanted.capture.epochId ||
      root.hlc !== wanted.capture.hlc ||
      root.kind !== wanted.invocation.kind ||
      root.contractVersion !== wanted.invocation.contractVersion ||
      JSON.stringify(root.input) !== JSON.stringify(wanted.invocation.input) ||
      JSON.stringify(root.generated) !== JSON.stringify(wanted.generated)
    )
      throw new ActionHistoryReadError("Recorded origin differs from the trusted request");
    return Object.freeze({ status: "recorded", history, origin });
  };
  return isDatabaseHandle(db as DB | Tx)
    ? withReadTx(db as DB, inspect)
    : inspect(db as Tx | ReadTx);
}
/** Internal admission shared by canonical root and checkpoint readers. */
export async function requireActionHistoryReadState(tx: Tx | ReadTx): Promise<void> {
  await requireRecoveryDestinationSchema(tx);
  const context = await rows(tx, "action_context", sql``);
  if (
    context.length !== 1 ||
    count(context[0], "singleton", 1) !== 1 ||
    text(context[0], "mode") !== "record" ||
    ["root_id", "action_id", "effect_set_id"].some(
      (column) => nullableText(context[0], column) !== null,
    ) ||
    count(context[0], "next_ord") !== 0 ||
    count(context[0], "next_execution_ord") !== 0
  )
    throw new ActionHistoryReadError("History inspection requires a clear record context");
}
async function readRoot(tx: Tx | ReadTx, rootId: string): Promise<ActionHistoryRoot | null> {
  return (await readActionHistoryRootsInTx(tx, [rootId])).get(rootId)!;
}

/** Internal bulk read in one owning snapshot, with fresh admission on every call. */
export async function readActionHistoryRootsInTx(
  tx: Tx | ReadTx,
  rootIds: readonly string[],
): Promise<ReadonlyMap<string, ActionHistoryRoot | null>> {
  const wanted = [...new Set(rootIds.map(id))];
  await requireActionHistoryReadState(tx);
  const result = new Map<string, ActionHistoryRoot | null>();
  const group = (records: readonly TaggedRow[], column: string) => {
    const groups = new Map<string, TaggedRow[]>();
    for (const record of records) {
      const key = text(record, column);
      const entries = groups.get(key) ?? [];
      entries.push(record);
      groups.set(key, entries);
    }
    return groups;
  };
  // Original IDs occur twice in the predicate. Bound both lists together.
  for (const batch of chunked(wanted, { size: STATEMENT_PARAMS_MAX / 2 })) {
    const ids = sql.join(
      batch.map((value) => sql`${value}`),
      sql`, `,
    );
    const originals = await rows(
      tx,
      "action",
      sql`WHERE root_id IN (${ids}) OR id IN (${ids}) ORDER BY seq`,
    );
    const storedSets = await rows(
      tx,
      "action_effect_set",
      sql`WHERE root_id IN (${ids}) ORDER BY id COLLATE BINARY`,
    );
    const originalsByRoot = new Map<string, TaggedRow[]>();
    const requested = new Set(batch);
    for (const record of originals) {
      // A requested child must still reach the parser and be refused as a root.
      for (const key of new Set([text(record, "root_id"), text(record, "id")])) {
        if (!requested.has(key)) continue;
        const entries = originalsByRoot.get(key) ?? [];
        entries.push(record);
        originalsByRoot.set(key, entries);
      }
    }
    const setsByRoot = group(storedSets, "root_id");
    const effectsBySet = new Map<string, TaggedRow[]>(),
      executionsBySet = new Map<string, TaggedRow[]>();
    const setIds = storedSets.map((record) => text(record, "id"));
    // Group maps now own these raw rows. Release duplicate lists before parsing roots.
    originals.length = 0;
    storedSets.length = 0;
    for (const sets of chunked(setIds, { size: STATEMENT_PARAMS_MAX })) {
      const selected = sql.join(
        sets.map((value) => sql`${value}`),
        sql`, `,
      );
      for (const effect of await rows(
        tx,
        "action_effect",
        sql`WHERE effect_set_id IN (${selected}) ORDER BY effect_set_id COLLATE BINARY,ord`,
      )) {
        const setId = text(effect, "effect_set_id");
        const entries = effectsBySet.get(setId) ?? [];
        entries.push(effect);
        effectsBySet.set(setId, entries);
      }
      for (const execution of await rows(
        tx,
        "action_execution",
        sql`WHERE effect_set_id IN (${selected}) ORDER BY effect_set_id COLLATE BINARY,execution_ord`,
      )) {
        const setId = text(execution, "effect_set_id");
        const entries = executionsBySet.get(setId) ?? [];
        entries.push(execution);
        executionsBySet.set(setId, entries);
      }
    }
    for (const rootId of batch) {
      result.set(
        rootId,
        parseRoot(
          rootId,
          originalsByRoot.get(rootId) ?? [],
          setsByRoot.get(rootId) ?? [],
          effectsBySet,
          executionsBySet,
        ),
      );
      originalsByRoot.delete(rootId);
      setsByRoot.delete(rootId);
    }
  }
  return result;
}

function takeRows(groups: Map<string, TaggedRow[]>, id: string): readonly TaggedRow[] {
  const rows = groups.get(id) ?? [];
  groups.delete(id);
  return rows;
}

// Parsing one root is a pure function of its complete stored rows. Rows are immutable and
// equal captured text decodes to one shared object, so identity comparison covers every byte.
// Entries live only as long as their first decoded row.
const parsedRoots = new WeakMap<
  TaggedRow,
  { readonly rows: readonly (TaggedRow | null)[]; readonly history: ActionHistoryRoot }
>();
function parseRoot(
  rootId: string,
  originals: readonly TaggedRow[],
  storedSets: readonly TaggedRow[],
  effectsBySet: Map<string, TaggedRow[]>,
  executionsBySet: Map<string, TaggedRow[]>,
): ActionHistoryRoot | null {
  if (!originals.length && !storedSets.length) return null;
  const stored: (TaggedRow | null)[] = [...originals, null, ...storedSets];
  for (const set of storedSets) {
    const setId = text(set, "id");
    stored.push(null, ...(executionsBySet.get(setId) ?? []));
    stored.push(null, ...(effectsBySet.get(setId) ?? []));
  }
  const first = originals[0];
  const known = first && parsedRoots.get(first);
  if (
    known &&
    known.history.root.id === rootId &&
    known.rows.length === stored.length &&
    known.rows.every((row, index) => row === stored[index])
  ) {
    for (const set of storedSets) {
      executionsBySet.delete(text(set, "id"));
      effectsBySet.delete(text(set, "id"));
    }
    return known.history;
  }
  const history = parseStoredRoot(rootId, originals, storedSets, effectsBySet, executionsBySet);
  parsedRoots.set(first, { rows: stored, history });
  return history;
}
function parseStoredRoot(
  rootId: string,
  originals: readonly TaggedRow[],
  storedSets: readonly TaggedRow[],
  effectsBySet: Map<string, TaggedRow[]>,
  executionsBySet: Map<string, TaggedRow[]>,
): ActionHistoryRoot {
  const first = originals[0],
    schema = migrations.at(-1)!;
  if (
    !first ||
    text(first, "id") !== rootId ||
    text(first, "root_id") !== rootId ||
    nullableText(first, "parent_id") !== null
  )
    throw new ActionHistoryReadError("History requires an original root ID");
  const deviceId = id(text(first, "device_id")),
    epochId = id(text(first, "epoch_id")),
    hlc = id(text(first, "hlc"));
  const actions = parseRecoveryOriginalActionRecords(
    originals.map((row) => {
      if (
        text(row, "root_id") !== rootId ||
        text(row, "device_id") !== deviceId ||
        text(row, "epoch_id") !== epochId ||
        text(row, "hlc") !== hlc ||
        count(row, "schema_ver") !== schema.idx
      )
        throw new ActionHistoryReadError(
          "History original metadata differs from its root or current schema",
        );
      return {
        id: text(row, "id"),
        rootId,
        parentId: nullableText(row, "parent_id"),
        kind: text(row, "kind"),
        contractVersion: count(row, "contract_ver", 1),
        input: recordedInput(row),
        generated: data(row, "generated"),
        seq: integerText(row, "seq"),
        deviceId,
        epochId,
        hlc,
        schemaId: schema.id,
      };
    }),
    originals.map((row) => text(row, "id")),
    [rootId],
    { epochId, schemaId: schema.id },
  );
  const root = actions[0],
    byId = new Map(actions.map((action) => [action.id, action]));
  const effectSets: ActionHistoryEffectSet[] = [];
  for (const row of storedSets) {
    const setId = id(text(row, "id")),
      source = text(row, "source");
    if (count(row, "complete") !== 1 || !["origin", "rebase", "authoritative"].includes(source))
      throw new ActionHistoryReadError("History inspection requires completed execution sets");
    const executions = takeRows(executionsBySet, setId).map((row) => ({
      id: text(row, "action_id"),
      parentId: nullableText(row, "parent_id"),
      kind: text(row, "kind"),
      contractVersion: count(row, "contract_ver", 1),
      executionOrd: count(row, "execution_ord"),
      input: recordedInput(row),
      generated: data(row, "generated"),
    }));
    if (!executions.length) throw new ActionHistoryReadError("History requires a root execution");
    const ordinals = new Map(executions.map((entry) => [entry.id, entry.executionOrd]));
    const effects = Object.freeze(
      takeRows(effectsBySet, setId).map((row, ord) => {
        if (text(row, "root_id") !== rootId || count(row, "ord") !== ord)
          throw new ActionHistoryReadError(
            "History effects differ from their root or consecutive order",
          );
        const actionId = id(text(row, "action_id"));
        const effect = Object.freeze({
          ord,
          actionId,
          // Resolve attribution from the stored execution, never from effect order.
          executionOrd: ordinals.get(actionId)!,
          table: text(row, "tbl"),
          op: text(row, "op") as "I" | "U" | "D",
          key: parseTaggedRow(data(row, "row_key")),
          before:
            nullableText(row, "before_image") === null
              ? null
              : parseTaggedRow(data(row, "before_image")),
          after:
            nullableText(row, "after_image") === null
              ? null
              : parseTaggedRow(data(row, "after_image")),
        });
        return effect;
      }),
    );
    // Only the first before-image of each touched key is inferred. This does not supply a complete baseline.
    const firstKeys = new Set<string>(),
      before: ProjectionRow[] = [];
    for (const effect of effects) {
      const key = JSON.stringify([effect.table, taggedRowKey(effect.key)]);
      if (!firstKeys.has(key)) {
        firstKeys.add(key);
        if (effect.before !== null) before.push({ table: effect.table, row: effect.before });
      }
    }
    createRowProjection(sharedRecoveryPlan.loadOrder, before).apply(effects);
    const execution = parseRecoveryExecutionSet(
      {
        id: setId,
        invocation: {
          id: root.id,
          kind: root.kind,
          contractVersion: root.contractVersion,
          input: root.input,
        },
        generated: root.generated,
        executions,
        effects: effects.map(({ ord, actionId, executionOrd }) => ({
          ord,
          actionId,
          executionOrd,
        })),
      },
      { id: setId, rootId, executionCount: executions.length },
      effects.length,
    );
    for (const entry of execution.executions) {
      const original = byId.get(entry.id);
      if (
        !original ||
        entry.kind !== original.kind ||
        entry.contractVersion !== original.contractVersion ||
        (source === "origin" &&
          (entry.parentId !== original.parentId ||
            JSON.stringify(entry.input) !== JSON.stringify(original.input) ||
            (entry.parentId !== null &&
              JSON.stringify(entry.generated) !== JSON.stringify(original.generated))))
      )
        throw new ActionHistoryReadError("History execution differs from its original action");
    }
    if (source === "origin" && execution.executions.length !== actions.length)
      throw new ActionHistoryReadError("History origin must execute every original action");
    effectSets.push(
      Object.freeze({
        id: setId,
        source: source as ActionHistoryEffectSet["source"],
        execution,
        effects,
      }),
    );
  }
  if (effectSets.filter((set) => set.source === "origin").length !== 1)
    throw new ActionHistoryReadError("History requires one completed origin");
  return Object.freeze({ root, actions, effectSets: Object.freeze(effectSets) });
}
