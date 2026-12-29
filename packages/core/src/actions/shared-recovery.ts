/** Shared reconstruction, isolated validation and trusted transaction loading. */
import { sql } from "drizzle-orm";
import { withTx, type DB, type Tx, type ReadTx } from "../database.js";
import { migrations } from "../generated/migrations.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { compareSchemaManifests } from "../migrations/schema.js";
import { readSchemaManifest } from "../migrations/schema-reader.js";
import { validateMigrationHistory } from "../migrations/history.js";
import { configureActionConnection, verifyActionConnection } from "./connection.js";
import { localTableNames, recoveryDestinationTableNames } from "./local-tables.js";
import { actionHistoryTableNames } from "./history-tables.js";
import { hasEmptyActionHistory } from "./history-storage.js";
import { populatedTables } from "./table-presence.js";
import { createRestorationPlan } from "./restoration-plan.js";
import { isActionIdentity } from "./identity.js";
import { createRowProjection, type ProjectionEffect } from "./projection.js";
import { parseTaggedRow, taggedRowKey, ROW_ENCODING_VERSION, type TaggedRow } from "./row-codec.js";
import {
  captureRowSql,
  decodeCapturedRow,
  installationInsertBatches,
  type InstallationValue,
} from "./sql-codec.js";

export const SHARED_RECOVERY_PROJECTION_VERSION = 1;
export interface SharedRecoveryProjection {
  readonly version: typeof SHARED_RECOVERY_PROJECTION_VERSION;
  readonly rowEncodingVersion: typeof ROW_ENCODING_VERSION;
  readonly schemaId: string;
  readonly tables: readonly { readonly name: string; readonly rows: readonly TaggedRow[] }[];
}
/** Expected counts come from completed retained records, independently of received effect arrays. */
export interface SharedRecoverySelection {
  readonly baselineId: string;
  readonly effectSets: readonly { readonly id: string; readonly effectCount: number }[];
}
export type SharedRecoveryEffect = ProjectionEffect;
export interface SharedRecoveryHistory {
  readonly baseline: { readonly id: string; readonly projection: SharedRecoveryProjection };
  readonly effectSets: readonly {
    readonly id: string;
    readonly effects: readonly SharedRecoveryEffect[];
  }[];
}
export class SharedRecoveryError extends Error {
  override readonly name = "SharedRecoveryError";
}
const applicationTables = canonicalSchemaManifest.filter(
  (entry) =>
    entry.type === "table" &&
    entry.name !== "__drizzle_migrations" &&
    !actionHistoryTableNames.includes(entry.name),
);
export const sharedRecoveryPlan = createRestorationPlan(
  canonicalSchemaManifest,
  applicationTables
    .filter(
      (entry) =>
        !localTableNames.includes(entry.name) &&
        !recoveryDestinationTableNames.includes(entry.name),
    )
    .map(({ name }) => name),
);
const plan = sharedRecoveryPlan;
const sharedTables = new Set(plan.loadOrder.map(({ name }) => name));
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function fields(input: unknown, names: readonly string[]) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    Reflect.ownKeys(input).length !== names.length
  )
    throw new SharedRecoveryError("Invalid shared recovery object");
  return Object.fromEntries(
    names.map((name) => {
      const field = Object.getOwnPropertyDescriptor(input, name);
      if (!field || !("value" in field) || !field.enumerable)
        throw new SharedRecoveryError("Shared recovery requires plain data fields");
      return [name, field.value];
    }),
  );
}
function array(input: unknown): unknown[] {
  if (!Array.isArray(input) || Reflect.ownKeys(input).length !== input.length + 1)
    throw new SharedRecoveryError("Invalid shared recovery array");
  return Array.from({ length: input.length }, (_, index) => {
    const field = Object.getOwnPropertyDescriptor(input, String(index));
    if (!field || !("value" in field) || !field.enumerable)
      throw new SharedRecoveryError("Shared recovery requires plain array entries");
    return field.value;
  });
}
function canonicalRow(input: unknown): TaggedRow {
  const parsed = parseTaggedRow(input);
  return Object.freeze(
    Object.fromEntries(
      Object.keys(parsed)
        .sort()
        .map((column) => [column, parsed[column]]),
    ),
  );
}

/** Complete shared table coverage is mandatory. Device-local tables never belong to this projection. */
export function parseSharedRecoveryProjection(input: unknown): SharedRecoveryProjection {
  const value = fields(input, ["version", "rowEncodingVersion", "schemaId", "tables"]);
  if (
    value.version !== SHARED_RECOVERY_PROJECTION_VERSION ||
    value.rowEncodingVersion !== ROW_ENCODING_VERSION ||
    value.schemaId !== migrations.at(-1)!.id
  )
    throw new SharedRecoveryError("Unsupported shared recovery schema or encoding");
  const tables = new Map<string, readonly TaggedRow[]>();
  for (const entry of array(value.tables)) {
    const table = fields(entry, ["name", "rows"]);
    if (typeof table.name !== "string" || !sharedTables.has(table.name) || tables.has(table.name))
      throw new SharedRecoveryError("Unknown or duplicate shared recovery table");
    tables.set(table.name, array(table.rows).map(canonicalRow));
  }
  if (tables.size !== plan.loadOrder.length)
    throw new SharedRecoveryError("Incomplete shared recovery tables");
  const projection = createRowProjection(
    plan.loadOrder,
    [...tables].flatMap(([table, rows]) => rows.map((row) => ({ table, row }))),
  );
  return Object.freeze({
    version: SHARED_RECOVERY_PROJECTION_VERSION,
    rowEncodingVersion: ROW_ENCODING_VERSION,
    schemaId: migrations.at(-1)!.id,
    tables: Object.freeze(
      plan.loadOrder.map((table) => {
        const rows = projection.rows(table.name).map((row) => {
          if (table.primaryKey.some((column) => row[column][0] === "null"))
            throw new SharedRecoveryError("Shared recovery primary key is NULL");
          return {
            row,
            key: taggedRowKey(
              Object.fromEntries(table.primaryKey.map((column) => [column, row[column]])),
            ),
          };
        });
        rows.sort((a, b) => compare(a.key, b.key));
        return Object.freeze({ name: table.name, rows: Object.freeze(rows.map(({ row }) => row)) });
      }),
    ),
  });
}

function historyId(input: unknown): string {
  if (!isActionIdentity(input))
    throw new SharedRecoveryError("Invalid shared recovery history identity");
  return input;
}
export function parseSharedRecoverySelection(input: unknown): SharedRecoverySelection {
  const value = fields(input, ["baselineId", "effectSets"]);
  const seen = new Set<string>();
  const effectSets = array(value.effectSets).map((input) => {
    const entry = fields(input, ["id", "effectCount"]);
    const id = historyId(entry.id);
    if (seen.has(id))
      throw new SharedRecoveryError("Duplicate selected shared recovery effect set");
    if (!Number.isSafeInteger(entry.effectCount) || (entry.effectCount as number) < 0)
      throw new SharedRecoveryError("Invalid expected shared recovery effect count");
    seen.add(id);
    return Object.freeze({ id, effectCount: entry.effectCount as number });
  });
  return Object.freeze({
    baselineId: historyId(value.baselineId),
    effectSets: Object.freeze(effectSets),
  });
}

/** Internal owned history view for reconstruction and content binding. */
export function prepareSharedRecoveryHistory(input: unknown, expected: SharedRecoverySelection) {
  const selected = parseSharedRecoverySelection(expected);
  const value = fields(input, ["baseline", "effectSets"]);
  const baseline = fields(value.baseline, ["id", "projection"]);
  if (historyId(baseline.id) !== selected.baselineId)
    throw new SharedRecoveryError("Shared recovery baseline selection mismatch");
  const initial = parseSharedRecoveryProjection(baseline.projection);
  const counts = new Map(selected.effectSets.map((entry) => [entry.id, entry.effectCount]));
  const sets = new Map<string, readonly ProjectionEffect[]>();
  for (const input of array(value.effectSets)) {
    const entry = fields(input, ["id", "effects"]);
    const id = historyId(entry.id);
    if (!counts.has(id) || sets.has(id))
      throw new SharedRecoveryError("Unselected or duplicate shared recovery effect set");
    const effects = array(entry.effects);
    if (effects.length !== counts.get(id))
      throw new SharedRecoveryError("Shared recovery effect count mismatch");
    sets.set(
      id,
      Object.freeze(
        effects.map((input, index): ProjectionEffect => {
          const effect = fields(input, ["ord", "table", "key", "op", "before", "after"]);
          if (effect.ord !== index)
            throw new SharedRecoveryError(
              "Shared recovery effects require consecutive ordinals from zero",
            );
          const table = plan.loadOrder.find((table) => table.name === effect.table);
          if (!table || !["I", "U", "D"].includes(effect.op as string))
            throw new SharedRecoveryError("Invalid shared recovery effect table or operation");
          const key = canonicalRow(effect.key);
          if (table.primaryKey.some((column) => key[column]?.[0] === "null"))
            throw new SharedRecoveryError("Shared recovery effect primary key is NULL");
          return Object.freeze({
            ord: index,
            table: table.name,
            key,
            op: effect.op as "I" | "U" | "D",
            before: effect.before === null ? null : canonicalRow(effect.before),
            after: effect.after === null ? null : canonicalRow(effect.after),
          });
        }),
      ),
    );
  }
  if (sets.size !== selected.effectSets.length)
    throw new SharedRecoveryError("Missing selected shared recovery effect set");
  const projection = createRowProjection(
    plan.loadOrder,
    initial.tables.flatMap((table) => table.rows.map((row) => ({ table: table.name, row }))),
  ).applyGroups(selected.effectSets.map(({ id }) => sets.get(id)!));
  return Object.freeze({
    history: Object.freeze({
      baseline: Object.freeze({ id: selected.baselineId, projection: initial }),
      effectSets: Object.freeze(
        selected.effectSets.map(({ id }) => Object.freeze({ id, effects: sets.get(id)! })),
      ),
    }),
    selection: selected,
    projection: parseSharedRecoveryProjection({
      ...initial,
      tables: plan.loadOrder.map(({ name }) => ({ name, rows: projection.rows(name) })),
    }),
  });
}

/** Pure reconstruction. The trusted host owns identity, completeness and retention of the selected records. */
export function reconstructSharedRecoveryProjection(
  input: unknown,
  expected: SharedRecoverySelection,
): SharedRecoveryProjection {
  return prepareSharedRecoveryHistory(input, expected).projection;
}
function statement(value: InstallationValue) {
  const parts = value.sql.split("?");
  if (parts.length !== value.args.length + 1)
    throw new SharedRecoveryError("Invalid shared recovery installation statement");
  return sql.join(
    parts.flatMap((part, index) =>
      index === 0 ? [sql.raw(part)] : [sql`${value.args[index - 1]}`, sql.raw(part)],
    ),
    sql``,
  );
}

/** The trusted factory owns a separate empty database and its disposal. All temporary changes roll back. */
export async function validateSharedRecoveryProjection(
  createDatabase: () => Promise<DB>,
  input: unknown,
): Promise<SharedRecoveryProjection> {
  const snapshot = parseSharedRecoveryProjection(input);
  const db = await createDatabase();
  await withTx(db, async (tx) => {
    const execute = (query: string) => tx.values(sql.raw(query));
    await configureActionConnection(execute);
    if ((await tx.values(sql`SELECT 1 FROM sqlite_temp_schema LIMIT 1`)).length)
      throw new SharedRecoveryError("Shared recovery validation refuses temporary schema objects");
    const actual = await readSchemaManifest(async (query) =>
      (await execute(query)).map((row) => Array.from(row)),
    );
    if (!compareSchemaManifests(actual).matches)
      throw new SharedRecoveryError("Shared recovery validation requires the canonical schema");
    const history = await tx.values(
      sql`SELECT hash,typeof(created_at),CAST(created_at AS TEXT) FROM main.__drizzle_migrations ORDER BY created_at`,
    );
    validateMigrationHistory(
      history.map((row) => ({ hash: row[0], created_at: row[1] === "integer" ? row[2] : null })),
      "complete",
    );
    if (!(await hasEmptyActionHistory(tx)))
      throw new SharedRecoveryError("Shared recovery validation requires empty history");
    if ((await populatedTables(tx, applicationTables)).size)
      throw new SharedRecoveryError("Shared recovery validation requires an empty database");
    await tx.run(sql`SAVEPOINT shared_recovery_validation`);
    try {
      await writeSharedRecoveryProjection(tx, snapshot);
      await verifyActionConnection(execute);
    } finally {
      await tx.run(sql`ROLLBACK TO shared_recovery_validation`);
      await tx.run(sql`RELEASE shared_recovery_validation`);
    }
  });
  return snapshot;
}

/** Internal exact read-back after staging and receipt publication. */
export async function verifySharedRecoveryProjection(
  tx: Tx | ReadTx,
  snapshot: SharedRecoveryProjection,
) {
  const execute = (query: string) => tx.values(sql.raw(query));
  const target = createRowProjection(
    plan.loadOrder,
    snapshot.tables.flatMap((table) => table.rows.map((row) => ({ table: table.name, row }))),
  );
  if ((await execute("PRAGMA foreign_key_check")).length)
    throw new SharedRecoveryError("Shared recovery validation foreign-key check failed");
  if (
    (
      await execute(
        "SELECT 1 FROM card WHERE (inventory_id IS NULL) <> (inventory_slot IS NULL) LIMIT 1",
      )
    ).length
  )
    throw new SharedRecoveryError("Shared recovery validation inventory pair invariant failed");
  const populated = await populatedTables(tx, plan.loadOrder);
  for (const table of plan.loadOrder) {
    const loaded = populated.has(table.name)
      ? await execute(`SELECT ${captureRowSql(table.columns)} FROM ${quote(table.name)}`)
      : [];
    target.verifyInstalledRows(
      table.name,
      loaded.map((row) => {
        if (typeof row[0] !== "string")
          throw new SharedRecoveryError("Shared recovery validation did not return a row image");
        return decodeCapturedRow(row[0]);
      }),
    );
  }
}

/** Caller owns the canonical transaction and rolls back any failed load. */
export async function writeSharedRecoveryProjection(tx: Tx, snapshot: SharedRecoveryProjection) {
  return loadSharedRecoveryProjection(tx, snapshot, false);
}

/** Trusted caller owns restore admission and rolls back the complete replacement on failure. */
export async function replaceSharedRecoveryProjectionInTx(tx: Tx, input: unknown) {
  const snapshot = parseSharedRecoveryProjection(input);
  if (
    !(
      await tx.values(
        sql`SELECT 1 FROM action_context c JOIN action_workspace_boundary b ON b.singleton=c.singleton JOIN action_workspace_transition t ON t.id=b.transition_id WHERE c.mode='restore' AND c.root_id IS NULL AND c.action_id IS NULL AND c.effect_set_id IS NULL AND b.mode='restore' AND t.state='prepared' AND json_extract(t.request,'$.kind')='restore'`,
      )
    ).length
  )
    throw new SharedRecoveryError(
      "Shared replacement requires its owning prepared workspace restoration",
    );
  return loadSharedRecoveryProjection(tx, snapshot, true);
}
async function loadSharedRecoveryProjection(
  tx: Tx,
  snapshot: SharedRecoveryProjection,
  replace: boolean,
) {
  const target = createRowProjection(
    plan.loadOrder,
    snapshot.tables.flatMap((table) => table.rows.map((row) => ({ table: table.name, row }))),
  );
  const triggers: string[] = [];
  for (const name of ["card_inventory_clear_slot", "card_stamp_missing_timestamps"]) {
    const rows = await tx.values(
      sql`SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=${name}`,
    );
    if (rows.length !== 1 || typeof rows[0][0] !== "string")
      throw new SharedRecoveryError("Missing shared installation business trigger");
    triggers.push(rows[0][0]);
    await tx.run(sql.raw(`DROP TRIGGER ${quote(name)}`));
  }
  if (replace)
    for (const name of plan.deleteOrder) await tx.run(sql`DELETE FROM ${sql.identifier(name)}`);
  for (const table of plan.loadOrder)
    for (const batch of installationInsertBatches(table.name, target.rows(table.name)))
      await tx.run(statement(batch));
  for (const trigger of triggers) await tx.run(sql.raw(trigger));
  await verifySharedRecoveryProjection(tx, snapshot);
}
