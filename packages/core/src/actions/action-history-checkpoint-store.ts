/** Register a trusted four-descriptor checkpoint atomically, preserving exact catalog and application receipts. */
import { sql } from "drizzle-orm";
import { withTx, type DB, type Tx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { readSchemaManifest } from "../migrations/schema-reader.js";
import { compareSchemaManifests } from "../migrations/schema.js";
import { validateMigrationHistory } from "../migrations/history.js";
import { fields } from "./recovery-action-data.js";
import { captureRecoveryDestinationRows } from "./recovery-destination.js";
import { captureRowSql } from "./sql-codec.js";
import { SharedRecoveryError } from "./shared-recovery.js";
import {
  parseLocalRecoveryCheckpoint,
  type LocalRecoveryCheckpoint,
  type LocalRecoveryCheckpointKey,
} from "./local-recovery-checkpoint.js";
import {
  parseSharedRecoveryCheckpoint,
  type SharedRecoveryCheckpoint,
} from "./shared-recovery-checkpoint.js";
import {
  parseSharedRecoveryExecutionCheckpoint,
  type SharedRecoveryExecutionCheckpoint,
} from "./shared-recovery-executions.js";
import {
  parseSharedRecoveryActionCheckpoint,
  type SharedRecoveryActionCheckpoint,
} from "./shared-recovery-actions.js";
import { readLocalRecoveryCheckpoint } from "./local-recovery-store.js";
import { readSharedRecoveryCheckpoint } from "./shared-recovery-store.js";
import { readSharedRecoveryExecutionCheckpoint } from "./shared-recovery-execution-store.js";
import { readSharedRecoveryActionCheckpoint } from "./shared-recovery-action-store.js";

export interface ActionHistoryCheckpointDescriptors {
  readonly local: LocalRecoveryCheckpoint;
  readonly shared: SharedRecoveryCheckpoint;
  readonly executions: SharedRecoveryExecutionCheckpoint;
  readonly actions: SharedRecoveryActionCheckpoint;
}
export interface RememberedActionHistoryCheckpoint {
  readonly checkpoints: ActionHistoryCheckpointDescriptors;
  readonly changed: boolean;
}
const catalogs = [
  { kind: "local", table: "local_recovery_checkpoint", read: readLocalRecoveryCheckpoint },
  { kind: "shared", table: "local_recovery_shared_history", read: readSharedRecoveryCheckpoint },
  {
    kind: "executions",
    table: "local_recovery_executions",
    read: readSharedRecoveryExecutionCheckpoint,
  },
  { kind: "actions", table: "local_recovery_actions", read: readSharedRecoveryActionCheckpoint },
] as const;
const excluded = new Set(catalogs.map((entry) => entry.table));
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
export function parseActionHistoryCheckpointDescriptors(
  input: unknown,
): ActionHistoryCheckpointDescriptors {
  const value = fields(input, ["local", "shared", "executions", "actions"]);
  const local = parseLocalRecoveryCheckpoint(value.local),
    shared = parseSharedRecoveryCheckpoint(value.shared),
    executions = parseSharedRecoveryExecutionCheckpoint(value.executions),
    actions = parseSharedRecoveryActionCheckpoint(value.actions);
  if (
    !same(local.identity, shared.identity) ||
    local.selection.baselineId !== shared.selection.baselineId ||
    !same(
      local.selection.effectSetIds,
      shared.selection.effectSets.map((entry) => entry.id),
    ) ||
    !same(executions.checkpoint, shared) ||
    !same(actions.checkpoint, executions)
  )
    throw new SharedRecoveryError(
      "Checkpoint descriptors do not retain the same identity, selection and source bindings",
    );
  return Object.freeze({ local, shared, executions, actions });
}
function columns(table: string): readonly string[] {
  return canonicalSchemaManifest
    .find((entry) => entry.type === "table" && entry.name === table)!
    .columns!.map((column) => String(column[1]));
}
async function catalogReceipt(tx: Tx) {
  const receipt: Record<string, string[]> = {};
  for (const { table } of catalogs)
    receipt[table] = (
      await tx.values(
        sql`SELECT ${sql.raw(captureRowSql(columns(table)))} FROM main.${sql.identifier(table)}`,
      )
    )
      .map((row) => String(row[0]))
      .sort();
  return receipt;
}
async function protectedReceipt(tx: Tx) {
  return {
    rows: await captureRecoveryDestinationRows(tx, excluded),
    schema: (
      await tx.values(
        sql`SELECT 'main',type,name,tbl_name,sql FROM main.sqlite_schema UNION ALL SELECT 'temp',type,name,tbl_name,sql FROM temp.sqlite_schema ORDER BY 1,2,3`,
      )
    ).map((row) => [row[0], row[1], row[2], row[3], row[4]]),
    sequence: (
      await tx.values(
        sql`SELECT ${sql.raw(captureRowSql(["name", "seq"]))} FROM main.sqlite_sequence`,
      )
    )
      .map((row) => String(row[0]))
      .sort(),
  };
}

/** Metadata only. The caller establishes descriptor trust and retains payloads and images separately. */
export function rememberActionHistoryCheckpoint(
  db: DB,
  input: ActionHistoryCheckpointDescriptors,
): Promise<RememberedActionHistoryCheckpoint> {
  const owned = parseActionHistoryCheckpointDescriptors(input);
  return withTx(db, (tx) => register(tx, owned));
}
/** The caller owns commit and must propagate failures so the owning transaction rolls back. */
export function rememberActionHistoryCheckpointInTx(
  tx: Tx,
  input: ActionHistoryCheckpointDescriptors,
): Promise<RememberedActionHistoryCheckpoint> {
  if (isDatabaseHandle(tx))
    throw new SharedRecoveryError("Checkpoint registration requires an owning transaction");
  return register(tx, parseActionHistoryCheckpointDescriptors(input));
}
async function requireStorage(tx: Tx) {
  if ((await tx.values(sql`SELECT 1 FROM sqlite_temp_schema LIMIT 1`)).length)
    throw new SharedRecoveryError("Checkpoint registration refuses temporary schema objects");
  const actual = await readSchemaManifest(async (query) =>
    (await tx.values(sql.raw(query))).map((row) => Array.from(row)),
  );
  const expected = new Set(canonicalSchemaManifest.map((entry) => `${entry.type}:${entry.name}`));
  // Additional main triggers are admitted and bound by the exact schema and row receipts.
  if (
    !compareSchemaManifests(
      actual.filter(
        (entry) => entry.type !== "trigger" || expected.has(`${entry.type}:${entry.name}`),
      ),
    ).matches
  )
    throw new SharedRecoveryError("Checkpoint registration requires canonical storage objects");
  const history = await tx.values(
    sql`SELECT hash,typeof(created_at),CAST(created_at AS TEXT) FROM main.__drizzle_migrations ORDER BY created_at`,
  );
  validateMigrationHistory(
    history.map((row) => ({ hash: row[0], created_at: row[1] === "integer" ? row[2] : null })),
    "complete",
  );
}
async function register(
  tx: Tx,
  owned: ActionHistoryCheckpointDescriptors,
): Promise<RememberedActionHistoryCheckpoint> {
  await tx.run(sql`UPDATE local_recovery_checkpoint SET descriptor=descriptor WHERE 0`);
  await requireStorage(tx);
  const before = await protectedReceipt(tx),
    expected = await catalogReceipt(tx);
  const { workspaceId, deviceId, epochId, checkpointId } = owned.local.identity;
  const key: LocalRecoveryCheckpointKey = { workspaceId, deviceId, epochId, checkpointId };
  const missing: (typeof catalogs)[number][] = [];
  for (const entry of catalogs) {
    const existing = await entry.read(tx, key);
    const wanted =
      entry.kind === "local"
        ? owned.local
        : { checkpoint: owned[entry.kind], localCheckpoint: owned.local };
    if (existing && !same(existing, wanted))
      throw new SharedRecoveryError(
        "Checkpoint registration conflicts with existing contents or source bindings",
      );
    if (!existing) missing.push(entry);
  }
  if (missing.length) {
    const timestamp = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(timestamp))
      throw new SharedRecoveryError("Checkpoint registration requires a finite timestamp");
    for (const entry of missing) {
      const values: Record<string, ReturnType<typeof sql>> = {
        workspace_id: sql`${workspaceId}`,
        device_id: sql`${deviceId}`,
        epoch_id: sql`${epochId}`,
        checkpoint_id: sql`${checkpointId}`,
        descriptor: sql`${JSON.stringify(owned[entry.kind])}`,
        ...(entry.kind === "local"
          ? {}
          : { local_descriptor: sql`${JSON.stringify(owned.local)}` }),
        created_at: sql`CAST(${String(timestamp)} AS INTEGER)`,
      };
      const names = columns(entry.table);
      const receipt = await tx.values(
        sql`SELECT ${sql.raw(captureRowSql(names))} FROM (SELECT ${sql.join(
          names.map((name) => sql`${values[name]} AS ${sql.identifier(name)}`),
          sql`, `,
        )})`,
      );
      expected[entry.table].push(String(receipt[0][0]));
      expected[entry.table].sort();
      await tx.run(
        sql`INSERT INTO main.${sql.identifier(entry.table)} (${sql.join(
          names.map((name) => sql.identifier(name)),
          sql`, `,
        )}) VALUES (${sql.join(
          names.map((name) => values[name]),
          sql`, `,
        )})`,
      );
      if (!same(await catalogReceipt(tx), expected))
        throw new SharedRecoveryError("Checkpoint registration changed catalog receipts");
    }
  }
  if (!same(await catalogReceipt(tx), expected) || !same(await protectedReceipt(tx), before))
    throw new SharedRecoveryError(
      "Checkpoint registration changed protected rows, schema or sequences",
    );
  return Object.freeze({ checkpoints: owned, changed: missing.length > 0 });
}
