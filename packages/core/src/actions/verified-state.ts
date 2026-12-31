/** Remembers what a captured write verified, so the next write on that connection can reuse it. */
import { sql } from "drizzle-orm";
import type { Tx } from "../database.js";
import { persistentWriter, readConnectionMark } from "../persistent-writer.js";
import type { ActionHistoryCheckpointSelection } from "./action-history-checkpoint.js";
import { actionHistoryTableNames } from "./history-tables.js";
import { recoveryDestinationTableNames } from "./local-tables.js";
import type { RowProjection } from "./projection.js";
import type { ActionWorkspaceEnrollment } from "./workspace-enrollment.js";

/** Rows without triggers that refuse every change. Their contents are compared instead. */
const comparedTables = {
  __drizzle_migrations: ["id", "hash", "created_at"],
  action_workspace_enrollment: ["singleton", "descriptor", "schema_ver"],
  action_workspace_boundary: ["singleton", "transition_id", "mode", "batch"],
  recovery_write_block: ["id", "descriptor", "blocked_at"],
} as const;
const baselineManifest = [
  "owner_id",
  "manifest",
  "state",
  "created_at",
  "verified_at",
  "released_at",
  "release_reason",
];
/**
 * Triggers refuse every update and deletion of the completed rows in these tables, and every
 * replacement. A row count and an unchanged schema therefore prove that retained rows are equal.
 */
export const countedTableNames: readonly string[] = Object.freeze(
  [...new Set([...actionHistoryTableNames, ...recoveryDestinationTableNames])].filter(
    (name) =>
      !Object.hasOwn(comparedTables, name) &&
      // Capture owns these rows and checks their exact contents itself.
      name !== "action_context" &&
      name !== "action_capture_scope" &&
      !name.startsWith("kozane_action_capture_"),
  ),
);
/**
 * Encode rows without loss. JSON rounds REAL values and refuses blobs, so quote() writes both.
 * The type names tell those apart from text. hex() keeps bytes that are not valid UTF-8.
 */
const contents = (table: string, columns: readonly string[], where = "1") =>
  `(SELECT hex(json_group_array(json_array(${columns.map((name) => `typeof(${name})`).join("||")},${columns
    .map(
      (name) => `CASE WHEN typeof(${name}) IN ('real','blob') THEN quote(${name}) ELSE ${name} END`,
    )
    .join(",")}))) FROM main."${table}" WHERE ${where})`;
const query = sql.raw(`SELECT json_array(
  (SELECT CAST(schema_version AS TEXT) FROM pragma_schema_version),
  (SELECT count(*) FROM sqlite_temp_schema),
  (SELECT count(*) FROM main.action_workspace_transition WHERE state<>'completed'),
  ${Object.entries(comparedTables)
    .map(([table, columns]) => contents(table, columns))
    .join(",")},
  ${contents("local_asset_manifest", baselineManifest, "owner_kind='baseline'")}),
  (SELECT typeof(seq)||':'||CAST(seq AS TEXT) FROM main.sqlite_sequence WHERE name='action'),
  ${countedTableNames.map((name) => `(SELECT count(*) FROM main."${name}")`).join(",")}`);

/** Everything outside the shared rows that one captured write must leave alone or account for. */
export interface ProtectedState {
  readonly contents: string;
  readonly sequence: string | null;
  readonly counts: readonly number[];
}
export async function readProtectedState(tx: Tx): Promise<ProtectedState> {
  const row = Array.from((await tx.values(query))[0] ?? []);
  const [contents, sequence, ...counts] = row;
  if (
    typeof contents !== "string" ||
    (sequence !== null && typeof sequence !== "string") ||
    counts.length !== countedTableNames.length ||
    counts.some((count) => !Number.isSafeInteger(Number(count)))
  )
    throw new Error("Protected capture state is unreadable");
  return Object.freeze({ contents, sequence, counts: Object.freeze(counts.map(Number)) });
}
/** History rows and the first-record sequence that the current publication added. */
export interface ProtectedAdditions {
  readonly rows: Readonly<Record<string, number>>;
  readonly sequence: string;
}
export function matchesProtectedState(
  expected: ProtectedState,
  actual: ProtectedState,
  added?: ProtectedAdditions,
): boolean {
  return (
    actual.contents === expected.contents &&
    actual.sequence === (added ? `integer:${added.sequence}` : expected.sequence) &&
    countedTableNames.every(
      (name, n) => actual.counts[n] === expected.counts[n] + (added?.rows[name] ?? 0),
    )
  );
}

export interface VerifiedState {
  readonly enrolled: ActionWorkspaceEnrollment;
  readonly protected: ProtectedState;
  /** Every committed effect set, in order. */
  readonly selection: ActionHistoryCheckpointSelection;
  /** Digest stored with the last effect set. It covers the selection before that set. */
  readonly digest: { readonly version: number; readonly sha256: string } | undefined;
  /** The current shared rows. */
  readonly projection: RowProjection;
}
const states = new WeakMap<object, { readonly mark: string; readonly state: VerifiedState }>();

/**
 * Take the state of this connection when nothing was written since it was verified. The caller
 * owns it from here, so a write that fails or stops early cannot leave it behind.
 */
export async function takeVerifiedState(tx: Tx): Promise<VerifiedState | undefined> {
  const writer = persistentWriter(tx);
  const known = writer && states.get(writer.connection);
  if (!known) return undefined;
  states.delete(writer.connection);
  if (known.mark !== writer.mark) return undefined;
  // The transaction may already have written local rows before the capture started.
  return matchesProtectedState(known.state.protected, await readProtectedState(tx))
    ? known.state
    : undefined;
}
/** Offer state for the next write. It becomes available only after this transaction commits. */
export async function rememberVerifiedState(tx: Tx, state: VerifiedState): Promise<void> {
  const writer = persistentWriter(tx);
  if (!writer) return;
  const entry = Object.freeze({
    state: Object.freeze(state),
    // A later statement in this transaction moves the mark, and the next write then ignores this.
    mark: await readConnectionMark(tx),
  });
  writer.afterCommit(() => states.set(writer.connection, entry));
}
