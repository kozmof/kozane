/** Destination schema and migration authority shared by the staging boundaries. */
import { sql } from "drizzle-orm";
import type { Tx, ReadTx } from "../database.js";
import { readSchemaManifest } from "../migrations/schema-reader.js";
import { compareSchemaManifests } from "../migrations/schema.js";
import { validateMigrationHistory } from "../migrations/history.js";
import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import { captureRowSql } from "./sql-codec.js";
import { populatedTables } from "./table-presence.js";
import { LocalRecoveryError } from "./local-recovery.js";
import type { LocalRecoveryIdentity } from "./local-recovery.js";
import { migrations } from "../generated/migrations.js";
type SchemaDefinition = readonly unknown[];
// The manifest is a pure function of these stored definitions. Each transaction reads the
// live definitions and reuses only the verdict for exactly equal contents.
let canonicalDefinitions: readonly SchemaDefinition[] | undefined;
// SQLite advances schema_version on every schema change and no other connection can change
// this snapshot, so one transaction needs to read unchanged definitions only once.
const canonicalVersions = new WeakMap<Tx | ReadTx, string>();
async function requireCanonicalSchema(tx: Tx | ReadTx) {
  const version = String(
    (await tx.values(sql`SELECT CAST(schema_version AS TEXT) FROM pragma_schema_version`))[0]?.[0],
  );
  if (canonicalVersions.get(tx) === version) return;
  canonicalVersions.delete(tx);
  await requireCanonicalDefinitions(tx);
  canonicalVersions.set(tx, version);
}
async function requireCanonicalDefinitions(tx: Tx | ReadTx) {
  const stored = (
    await tx.values(sql`SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY type,name`)
  ).map((row): SchemaDefinition => [row[0], row[1], row[2], row[3]]);
  const known = canonicalDefinitions;
  if (
    known?.length === stored.length &&
    stored.every((row, i) => row.every((field, j) => field === known[i][j]))
  )
    return;
  const actual = await readSchemaManifest(async (query) =>
    (await tx.values(sql.raw(query))).map((row) => Array.from(row)),
  );
  if (!compareSchemaManifests(actual).matches)
    throw new LocalRecoveryError("Recovery installation requires the canonical destination schema");
  canonicalDefinitions = stored;
}
export async function requireRecoveryDestinationSchema(tx: Tx | ReadTx) {
  if ((await tx.values(sql`SELECT 1 FROM sqlite_temp_schema LIMIT 1`)).length)
    throw new LocalRecoveryError("Recovery installation refuses temporary schema objects");
  await requireCanonicalSchema(tx);
  const history = await tx.values(
    sql`SELECT hash,typeof(created_at),CAST(created_at AS TEXT) FROM main.__drizzle_migrations ORDER BY created_at`,
  );
  validateMigrationHistory(
    history.map((row) => ({ hash: row[0], created_at: row[1] === "integer" ? row[2] : null })),
    "complete",
  );
}

/** Trusted staging owns a publication marker and restore mode for its exact row load. */
export async function withRecoveryInstallationScope<T>(
  tx: Tx,
  identity: LocalRecoveryIdentity,
  operation: () => Promise<T>,
  rootId = identity.checkpointId,
  effectSetId = identity.checkpointId,
): Promise<T> {
  const clear = await tx.values(
    sql`SELECT 1 FROM action_context WHERE singleton=1 AND mode='record' AND root_id IS NULL AND action_id IS NULL AND effect_set_id IS NULL AND next_ord=0 AND next_execution_ord=0`,
  );
  if (
    clear.length !== 1 ||
    (await tx.values(sql`SELECT 1 FROM action_capture_scope LIMIT 1`)).length
  )
    throw new LocalRecoveryError("Recovery installation requires clear owning markers");
  await tx.run(
    sql`INSERT INTO action_capture_scope(singleton,root_id,action_id,effect_set_id,device_id,epoch_id,schema_ver,phase) VALUES(1,${rootId},NULL,${effectSetId},${identity.deviceId},${identity.epochId},${migrations.at(-1)!.idx},'publication')`,
  );
  await tx.run(sql`UPDATE action_context SET mode='restore' WHERE singleton=1`);
  try {
    return await operation();
  } finally {
    await tx.run(sql`UPDATE action_context SET mode='record' WHERE singleton=1`);
    await tx.run(sql`DELETE FROM action_capture_scope WHERE singleton=1`);
  }
}

/** Capture protected metadata as provisional SQL images, including migration history. */
export async function captureRecoveryDestinationRows(tx: Tx, excluded: ReadonlySet<string>) {
  const result: Record<string, readonly string[]> = {};
  const tables = canonicalSchemaManifest.filter(
    (entry) => entry.type === "table" && !excluded.has(entry.name),
  );
  const populated = await populatedTables(tx, tables);
  for (const table of tables) {
    if (!populated.has(table.name)) {
      result[table.name] = [];
      continue;
    }
    const columns = table.columns!.map((column) => String(column[1]));
    const name = '"' + table.name.replaceAll('"', '""') + '"';
    result[table.name] = (await tx.values(sql.raw(`SELECT ${captureRowSql(columns)} FROM ${name}`)))
      .map((row) => {
        if (typeof row[0] !== "string")
          throw new LocalRecoveryError("Recovery installation did not return protected row images");
        return row[0];
      })
      .sort();
  }
  return result;
}
