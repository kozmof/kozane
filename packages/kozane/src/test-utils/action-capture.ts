/** Test-only integration fixture. These tables and triggers are not the production log schema. */
import { sql } from "drizzle-orm";
import { withReadTx, withTx, type DB, type Tx, type ReadTx } from "../../../core/src/database.js";
import {
  configureActionConnection,
  verifyActionConnection,
} from "../../../core/src/actions/connection.js";
import {
  captureRowSql,
  decodeCapturedRow,
  installationInsert,
} from "../../../core/src/actions/sql-codec.js";
import {
  createRowProjection,
  type ProjectionEffect,
  type ProjectionRow,
} from "../../../core/src/actions/projection.js";
import { ROW_ENCODING_VERSION, parseTaggedRow } from "../../../core/src/actions/row-codec.js";
import {
  baselineAssetNames,
  effectAssetNames,
  parseAssetManifest,
  selectAssetManifest,
  mergeAssetManifests,
  verifyAssetManifest,
  type AssetManifest,
  type ReadAsset,
} from "../../../core/src/actions/asset-manifest.js";
import type {
  ActionExecutionRecord,
  ActionGroupResult,
} from "../../../core/src/actions/execution.js";

import { capturedTables, captureApplicationRows } from "./action-tables.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../core/src/actions/local-tables.js";
export { capturedTables, captureApplicationRows } from "./action-tables.js";
import { validateApplicationProjection, installationStatement } from "./action-validation.js";
import { createRestorationPlan } from "../../../core/src/actions/restoration-plan.js";
import { canonicalSchemaManifest } from "../../../core/src/generated/schema-manifest.js";
import {
  installCaptureEpochPrototype,
  rememberCaptureGuards,
  requireCaptureEpochRecordMode,
  prototypeMigrationAuthority,
  prototypeNoTransition,
} from "./action-epochs.js";

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
type Handle = DB | Tx | ReadTx;
const noAssets: AssetManifest = Object.freeze({ version: 1, entries: Object.freeze([]) });
/** Trusted host hook. Publish only local ownership bookkeeping in the capture transaction. */
export type CaptureAssetPublisher = (
  tx: Tx,
  publication:
    | { readonly kind: "baseline"; readonly manifest: AssetManifest }
    | { readonly kind: "effect-set"; readonly id: string; readonly manifest: AssetManifest },
) => Promise<void>;

/** Read tagged receipt rows without converting SQL integers through driver numbers. */
async function capturedTableRows(tx: Tx | ReadTx, name: string) {
  const columns = (await tx.values(sql.raw(`PRAGMA main.table_info(${quote(name)})`))).map(
    (column) => String(column[1]),
  );
  if (!columns.length) throw Error(`Missing capture receipt table: ${name}`);
  return (await tx.values(sql.raw(`SELECT ${captureRowSql(columns)} FROM main.${quote(name)}`)))
    .map((value) => JSON.stringify(decodeCapturedRow(String(value[0]))))
    .sort();
}
async function captureStateReceipt(
  tx: Tx | ReadTx,
  excluded: readonly string[] = [],
  includeRows = true,
) {
  const schema = await tx.values(
    sql`SELECT 'main',type,name,tbl_name,sql FROM main.sqlite_schema
        UNION ALL SELECT 'temp',type,name,tbl_name,sql FROM sqlite_temp_schema
        ORDER BY 1,2,3`,
  );
  const tables = await tx.values(
    sql`SELECT name FROM main.sqlite_schema WHERE type='table' AND name GLOB 'capture_*' ORDER BY name`,
  );
  const history: Record<string, string[]> = {};
  for (const row of tables) {
    const name = String(row[0]);
    if (!excluded.includes(name)) history[name] = await capturedTableRows(tx, name);
  }
  const sequence = await tx.values(
    sql.raw(
      `SELECT ${captureRowSql(["name", "seq"])} FROM main.sqlite_sequence WHERE name='capture_run'`,
    ),
  );
  return JSON.stringify({
    schema: schema.map((row) => Array.from(row)),
    history,
    sequence: sequence.map((row) => decodeCapturedRow(String(row[0]))),
    migrations: await capturedTableRows(tx, "__drizzle_migrations"),
    rows: includeRows ? await captureApplicationRows(tx) : undefined,
  });
}
/** Preserve local values opaquely, including unsupported TEXT bytes and non-finite observations. */
async function localRestorationReceipt(tx: Tx) {
  const result: Record<string, string[]> = {};
  const bits = new DataView(new ArrayBuffer(8));
  for (const name of [...localTableNames, ...recoveryDestinationTableNames]) {
    const columns = (await tx.values(sql.raw(`PRAGMA main.table_info(${quote(name)})`))).map(
      (row) => quote(String(row[1])),
    );
    if (!columns.length) throw Error(`Missing local restoration table: ${name}`);
    const values = await tx.values(
      sql.raw(
        `SELECT json_array(${columns.flatMap((column) => [`typeof(${column})`, `hex(${column})`]).join(",")}),${columns.map((column) => `CASE WHEN typeof(${column})='real' THEN ${column} ELSE NULL END`).join(",")} FROM main.${quote(name)}`,
      ),
    );
    result[name] = values
      .map((row) => {
        const fields = Array.from(row);
        if (fields.length !== columns.length + 1 || typeof fields[0] !== "string")
          throw Error("Unreadable local restoration receipt");
        return JSON.stringify(
          fields.map((value, index) => {
            if (index === 0 || value === null) return value;
            if (typeof value !== "number") throw Error("Unreadable local REAL observation");
            bits.setFloat64(0, value);
            return bits.getBigUint64(0).toString(16).padStart(16, "0");
          }),
        );
      })
      .sort();
  }
  return JSON.stringify(result);
}
async function publishCaptureAssets(
  tx: Tx,
  publisher: CaptureAssetPublisher | undefined,
  publication: Parameters<CaptureAssetPublisher>[1],
) {
  if (!publisher) return;
  const receipt = await captureStateReceipt(tx);
  await publisher(tx, publication);
  await verifyActionConnection((statement) => tx.values(sql.raw(statement)));
  if ((await captureStateReceipt(tx)) !== receipt)
    throw Error("Capture state changed during asset publication");
}
function attachment(value: unknown, required: readonly string[]) {
  const parsed = parseAssetManifest(value);
  const selected = selectAssetManifest(parsed, required);
  if (selected.entries.length !== parsed.entries.length)
    throw new Error("Asset manifest has extra entries");
  return selected;
}
async function storedBaseline(db: Handle) {
  const rows = await db
    .select({
      encoding: sql<number>`row_encoding_ver`,
      rows: sql<string>`rows`,
      assets: sql<string>`asset_manifest`,
    })
    .from(sql`capture_baseline`);
  if (rows.length !== 1 || rows[0].encoding !== ROW_ENCODING_VERSION)
    throw new Error("Missing baseline or unsupported baseline row encoding");
  const input = JSON.parse(rows[0].rows);
  if (!Array.isArray(input)) throw new Error("Invalid stored baseline rows");
  const baseline: readonly ProjectionRow[] = Object.freeze(
    input.map((entry) => {
      if (
        !entry ||
        typeof entry.table !== "string" ||
        Object.keys(entry).length !== 2 ||
        !Object.hasOwn(entry, "row")
      )
        throw new Error("Invalid stored baseline row");
      return Object.freeze({ table: entry.table, row: parseTaggedRow(entry.row) });
    }),
  );
  createRowProjection(capturedTables, baseline);
  const assets = attachment(JSON.parse(rows[0].assets), baselineAssetNames(baseline));
  return { baseline, assets, recorded: rows[0] };
}
export interface CapturedEffect extends ProjectionEffect {
  readonly actionId: string;
  readonly executionOrd: number;
}
async function effects(db: Handle, runId: string): Promise<CapturedEffect[]> {
  const rows = await db
    .select({
      ord: sql<number>`ord`,
      table: sql<string>`tbl`,
      op: sql<"I" | "U" | "D">`op`,
      key: sql<string>`row_key`,
      before: sql<string | null>`before_image`,
      after: sql<string | null>`after_image`,
      actionId: sql<string>`action_id`,
      executionOrd: sql<number>`execution_ord`,
    })
    .from(sql`capture_effect`)
    .where(sql`run_id=${runId}`)
    .orderBy(sql`ord`);
  return rows.map((row) => ({
    ord: row.ord,
    table: row.table,
    op: row.op,
    key: decodeCapturedRow(row.key),
    before: row.before === null ? null : decodeCapturedRow(row.before),
    after: row.after === null ? null : decodeCapturedRow(row.after),
    actionId: row.actionId,
    executionOrd: row.executionOrd,
  }));
}
async function marker(db: Handle) {
  return db
    .select({
      mode: sql<string>`mode`,
      runId: sql<string | null>`run_id`,
      actionId: sql<string | null>`action_id`,
      executionOrd: sql<number | null>`execution_ord`,
      nextEffectOrd: sql<number>`next_effect_ord`,
    })
    .from(sql`capture_context`);
}
async function runs(db: Handle) {
  return db
    .select({
      id: sql<string>`id`,
      rootId: sql<string>`root_id`,
      contractVersion: sql<number>`contract_ver`,
      complete: sql<number>`complete`,
      invocation: sql<string | null>`invocation`,
      generated: sql<string | null>`generated`,
      assets: sql<string | null>`asset_manifest`,
    })
    .from(sql`capture_run`)
    .where(sql`epoch_id=(SELECT epoch_id FROM capture_epoch WHERE singleton=1)`)
    .orderBy(sql`seq`);
}
async function executions(db: Handle, runId: string) {
  return db
    .select({
      id: sql<string>`action_id`,
      parentId: sql<string | null>`parent_id`,
      kind: sql<string>`kind`,
      contractVersion: sql<number>`contract_ver`,
      executionOrd: sql<number>`execution_ord`,
      input: sql<string>`input`,
      generated: sql<string | null>`generated`,
    })
    .from(sql`capture_execution`)
    .where(sql`run_id=${runId}`)
    .orderBy(sql`execution_ord`);
}
function empty(context: Awaited<ReturnType<typeof marker>>): boolean {
  return (
    context.length === 1 &&
    context[0].mode === "record" &&
    context[0].runId === null &&
    context[0].actionId === null &&
    context[0].executionOrd === null &&
    context[0].nextEffectOrd === 0
  );
}

export async function installCapturePrototype(
  db: DB,
  catalog: AssetManifest = noAssets,
  publishAssets?: CaptureAssetPublisher,
) {
  const staged = parseAssetManifest(catalog);
  await withTx(db, (tx) => installCapturePrototypeInTx(tx, staged, publishAssets));
  return openCapturePrototype(db, staged, publishAssets);
}

/** Test-only schema installation inside a caller-owned initialization transaction. */
export async function installCapturePrototypeInTx(
  tx: Tx,
  catalog: AssetManifest = noAssets,
  publishAssets?: CaptureAssetPublisher,
) {
  const staged = parseAssetManifest(catalog);
  await configureActionConnection((statement) => tx.values(sql.raw(statement)));
  const baseline = await captureApplicationRows(tx);
  const assets = selectAssetManifest(staged, baselineAssetNames(baseline));
  await tx.run(
    sql`CREATE TABLE capture_baseline(singleton INTEGER PRIMARY KEY CHECK(singleton=1),row_encoding_ver INTEGER NOT NULL,rows TEXT NOT NULL,asset_manifest TEXT NOT NULL)`,
  );
  await tx.run(
    sql`INSERT INTO capture_baseline VALUES(1,${ROW_ENCODING_VERSION},${JSON.stringify(baseline)},${JSON.stringify(assets)})`,
  );
  await tx.run(
    sql`CREATE TABLE capture_context(singleton INTEGER PRIMARY KEY CHECK(singleton=1),mode TEXT NOT NULL DEFAULT 'record' CHECK(mode IN ('record','restore','migrate')),run_id TEXT,action_id TEXT,execution_ord INTEGER,next_effect_ord INTEGER NOT NULL DEFAULT 0)`,
  );
  await tx.run(sql`INSERT INTO capture_context(singleton) VALUES(1)`);
  await tx.run(
    sql`CREATE TABLE capture_run(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,epoch_id TEXT NOT NULL,root_id TEXT NOT NULL,contract_ver INTEGER NOT NULL,complete INTEGER NOT NULL DEFAULT 0,invocation TEXT,generated TEXT,asset_manifest TEXT,CHECK(complete=0 OR (complete=1 AND invocation IS NOT NULL AND generated IS NOT NULL AND asset_manifest IS NOT NULL)))`,
  );
  await tx.run(
    sql`CREATE TABLE capture_execution(run_id TEXT NOT NULL,action_id TEXT NOT NULL,parent_id TEXT,kind TEXT NOT NULL,contract_ver INTEGER NOT NULL,execution_ord INTEGER NOT NULL,input TEXT NOT NULL,generated TEXT,PRIMARY KEY(run_id,action_id),UNIQUE(run_id,execution_ord))`,
  );
  await tx.run(
    sql`CREATE TABLE capture_effect(run_id TEXT NOT NULL,ord INTEGER NOT NULL,action_id TEXT NOT NULL,execution_ord INTEGER NOT NULL,tbl TEXT NOT NULL,op TEXT NOT NULL,row_key TEXT NOT NULL,before_image TEXT,after_image TEXT,PRIMARY KEY(run_id,ord))`,
  );
  await tx.run(
    sql`CREATE TABLE capture_selection(position INTEGER PRIMARY KEY,run_id TEXT NOT NULL UNIQUE REFERENCES capture_run(id))`,
  );
  await installCaptureEpochPrototype(tx);
  // Gate only the canonical mutating triggers in this test database. Validation
  // triggers stay active during restoration, including the inventory pair check.
  for (const name of ["card_inventory_clear_slot", "card_stamp_missing_timestamps"]) {
    const [trigger] = await tx
      .select({ definition: sql<string>`sql` })
      .from(sql`sqlite_schema`)
      .where(sql`type='trigger' AND name=${name}`);
    const gated = trigger?.definition.replace(
      /WHEN\s+([\s\S]+?)\s+BEGIN/i,
      "WHEN ($1) AND (SELECT mode FROM capture_context WHERE singleton=1)<>'restore' BEGIN",
    );
    if (!gated || gated === trigger.definition)
      throw new Error("Missing expected mutating trigger");
    await tx.run(sql.raw(`DROP TRIGGER ${quote(name)}`));
    await tx.run(sql.raw(gated));
  }
  for (const table of capturedTables) {
    for (const [op, event] of [
      ["I", "INSERT"],
      ["U", "UPDATE"],
      ["D", "DELETE"],
    ] as const) {
      const valid = `((${prototypeNoTransition}) AND (EXISTS(SELECT 1 FROM capture_context c JOIN capture_run r ON r.id=c.run_id AND r.complete=0 JOIN capture_execution e ON e.run_id=c.run_id AND e.action_id=c.action_id AND e.execution_ord=c.execution_ord AND e.contract_ver=r.contract_ver JOIN capture_epoch epoch ON epoch.epoch_id=r.epoch_id WHERE c.singleton=1 AND c.mode='record') OR EXISTS(SELECT 1 FROM capture_context WHERE singleton=1 AND mode='restore' AND run_id IS NULL AND action_id IS NULL AND execution_ord IS NULL AND next_effect_ord=0))) OR (${prototypeMigrationAuthority})`;
      const source = op === "D" ? "OLD" : "NEW";
      const before = op === "I" ? "NULL" : captureRowSql(table.columns, "OLD");
      const after = op === "D" ? "NULL" : captureRowSql(table.columns, "NEW");
      const changedKey = table.primaryKey
        .map((key) => `OLD.${quote(key)} IS NOT NEW.${quote(key)}`)
        .join(" OR ");
      await tx.run(
        sql.raw(`CREATE TRIGGER ${quote(`capture_${table.name}_${op}`)} BEFORE ${event} ON ${quote(table.name)} BEGIN
          SELECT CASE WHEN NOT (${valid}) THEN RAISE(ABORT,'unstamped capture prototype write') END;
          ${op === "U" ? `SELECT CASE WHEN ${changedKey} THEN RAISE(ABORT,'capture prototype primary key changed') END;` : ""}
          INSERT INTO capture_effect SELECT run_id,next_effect_ord,action_id,execution_ord,'${table.name.replaceAll("'", "''")}','${op}',${captureRowSql(table.primaryKey, source)},${before},${after} FROM capture_context WHERE singleton=1 AND mode='record';
          UPDATE capture_context SET next_effect_ord=next_effect_ord+1 WHERE singleton=1 AND mode='record';
        END`),
      );
    }
  }
  await rememberCaptureGuards(tx);
  await publishCaptureAssets(tx, publishAssets, { kind: "baseline", manifest: assets });
}

/** Reopen persisted test history without reinstalling capture guards or allocating a baseline. */
export async function openCapturePrototype(
  db: DB,
  catalog: AssetManifest = noAssets,
  publishAssets?: CaptureAssetPublisher,
) {
  const staged = parseAssetManifest(catalog);
  const initial = await withReadTx(db, (tx) => storedBaseline(tx));

  async function selection(db: Handle) {
    return (
      await db
        .select({ id: sql<string>`run_id` })
        .from(sql`capture_selection`)
        .orderBy(sql`position`)
    ).map(({ id }) => id);
  }
  async function reconstruct(db: Handle, selected: readonly string[]) {
    const baseline = await storedBaseline(db);
    let projection = createRowProjection(capturedTables, baseline.baseline);
    const allRuns = await runs(db);
    const history = new Map(allRuns.map((run) => [run.id, run]));
    const manifests = [baseline.assets];
    const records = [];
    if (new Set(selected).size !== selected.length)
      throw new Error("Duplicate selected capture run");
    for (const id of selected) {
      const run = history.get(id);
      if (run?.complete !== 1 || !run.invocation || !run.assets)
        throw new Error("Missing or incomplete selected capture run");
      const captured = await effects(db, id);
      const entries = await executions(db, id);
      const assets = attachment(
        JSON.parse(run.assets),
        effectAssetNames(
          [
            JSON.parse(run.invocation),
            ...entries.map((entry) => {
              if (!entry.generated) throw new Error("Incomplete capture execution");
              return {
                ...entry,
                input: JSON.parse(entry.input),
                generated: JSON.parse(entry.generated),
              };
            }),
          ],
          captured,
        ),
      );
      manifests.push(assets);
      records.push({ run, captured, entries });
      projection = projection.apply(captured);
    }
    const assets = mergeAssetManifests(manifests);
    return {
      projection,
      assets,
      stamp: JSON.stringify({
        baseline: baseline.recorded,
        allRuns,
        selected: await selection(db),
        records,
      }),
    };
  }
  async function verify(db: Handle) {
    const { projection } = await reconstruct(db, await selection(db));
    const loaded = await captureApplicationRows(db);
    for (const table of capturedTables)
      projection.verifyInstalledRows(
        table.name,
        loaded.filter((row) => row.table === table.name).map((row) => row.row),
      );
    return projection;
  }

  function hooks(runId: string, catalog: AssetManifest = staged) {
    const catalogSnapshot = parseAssetManifest(catalog);
    return {
      enter: async (tx: Tx, entry: Omit<ActionExecutionRecord, "generated">) => {
        const context = await marker(tx);
        if (entry.parentId === null) {
          await requireCaptureEpochRecordMode(tx);
          if (!empty(context)) throw new Error("Capture root requires an empty marker");
          await tx.run(
            sql`INSERT INTO capture_run(id,epoch_id,root_id,contract_ver) SELECT ${runId},epoch_id,${entry.id},${entry.contractVersion} FROM capture_epoch WHERE singleton=1`,
          );
        } else if (
          context.length !== 1 ||
          context[0].mode !== "record" ||
          context[0].runId !== runId ||
          context[0].actionId !== entry.parentId
        ) {
          throw new Error("Capture child marker does not match its parent");
        }
        await tx.run(
          sql`INSERT INTO capture_execution(run_id,action_id,parent_id,kind,contract_ver,execution_ord,input) VALUES(${runId},${entry.id},${entry.parentId},${entry.kind},${entry.contractVersion},${entry.executionOrd},${JSON.stringify(entry.input)})`,
        );
        await tx.run(
          sql`UPDATE capture_context SET run_id=${runId},action_id=${entry.id},execution_ord=${entry.executionOrd} WHERE singleton=1`,
        );
      },
      leave: async (tx: Tx, actionId: string, parentId: string | null) => {
        const context = await marker(tx);
        if (
          context.length !== 1 ||
          context[0].mode !== "record" ||
          context[0].runId !== runId ||
          context[0].actionId !== actionId
        )
          throw new Error("Capture leave marker does not match the action");
        if (parentId === null) {
          await tx.run(
            sql`UPDATE capture_context SET run_id=NULL,action_id=NULL,execution_ord=NULL,next_effect_ord=0 WHERE singleton=1`,
          );
        } else {
          const [parent] = await tx
            .select({ ord: sql<number>`execution_ord` })
            .from(sql`capture_execution`)
            .where(sql`run_id=${runId} AND action_id=${parentId}`);
          if (!parent) throw new Error("Capture parent execution is missing");
          await tx.run(
            sql`UPDATE capture_context SET action_id=${parentId},execution_ord=${parent.ord} WHERE singleton=1`,
          );
        }
      },
      complete: async (tx: Tx, group: ActionGroupResult) => {
        if (!empty(await marker(tx)))
          throw new Error("Capture completion requires an empty marker");
        const captured = await effects(tx, runId);
        for (const [index, effect] of captured.entries()) {
          if (effect.ord !== index) throw new Error("Capture effect counter is discontinuous");
          await tx.run(
            sql`UPDATE capture_effect SET row_key=${JSON.stringify(effect.key)},before_image=${effect.before === null ? null : JSON.stringify(effect.before)},after_image=${effect.after === null ? null : JSON.stringify(effect.after)} WHERE run_id=${runId} AND ord=${effect.ord}`,
          );
        }
        if ((await executions(tx, runId)).length !== group.executions.length)
          throw new Error("Capture execution count differs from the scope");
        for (const entry of group.executions) {
          await tx.run(
            sql`UPDATE capture_execution SET input=${JSON.stringify(entry.input)},generated=${JSON.stringify(entry.generated)} WHERE run_id=${runId} AND action_id=${entry.id}`,
          );
        }
        const assets = selectAssetManifest(
          catalogSnapshot,
          effectAssetNames([group.invocation, ...group.executions], captured),
        );
        const baseline = await storedBaseline(tx);
        const retained = (await runs(tx))
          .filter((run) => run.complete === 1)
          .map((run) => {
            if (!run.assets) throw new Error("Completed capture run has no asset manifest");
            return parseAssetManifest(JSON.parse(run.assets));
          });
        mergeAssetManifests([baseline.assets, ...retained, assets]);
        await tx.run(
          sql`UPDATE capture_run SET complete=1,invocation=${JSON.stringify(group.invocation)},generated=${JSON.stringify(group.generated)},asset_manifest=${JSON.stringify(assets)} WHERE id=${runId}`,
        );
        await tx.run(
          sql`INSERT INTO capture_selection(position,run_id) SELECT coalesce(max(position)+1,0),${runId} FROM capture_selection`,
        );
        await verify(tx);
        await publishCaptureAssets(tx, publishAssets, {
          kind: "effect-set",
          id: runId,
          manifest: assets,
        });
      },
    };
  }
  return {
    baseline: initial.baseline,
    baselineManifest: initial.assets,
    hooks,
    effects: (runId: string) => effects(db, runId),
    executions: (runId: string) => executions(db, runId),
    runs: () => runs(db),
    marker: () => marker(db),
    selection: () => selection(db),
    restore: async (
      createDatabase: () => Promise<DB>,
      runIds: readonly string[],
      readAsset: ReadAsset = async () => {
        throw new Error("Asset reader is required for restoration");
      },
    ) => {
      const selected = [...runIds];
      const prepared = await withReadTx(db, async (tx) => ({
        ...(await reconstruct(tx, selected)),
        receipt: await captureStateReceipt(tx, [], false),
      }));
      // Host reads and transfers belong outside SQLite transactions. Staging pins remain a separate gate.
      await verifyAssetManifest(
        prepared.assets,
        prepared.assets.entries.map((entry) => entry.name),
        readAsset,
      );
      const plan = createRestorationPlan(
        canonicalSchemaManifest,
        capturedTables.map(({ name }) => name),
      );
      await withTx(db, async (tx) => {
        await configureActionConnection((query) => tx.values(sql.raw(query)));
        await requireCaptureEpochRecordMode(tx);
        if (!empty(await marker(tx)))
          throw new Error("Restoration requires an empty record marker");
        const current = await reconstruct(tx, selected);
        if (
          current.stamp !== prepared.stamp ||
          (await captureStateReceipt(tx, [], false)) !== prepared.receipt
        )
          throw new Error("Capture history changed while staging restoration assets");
        const { projection } = current;
        const source = await captureStateReceipt(tx);
        const local = await localRestorationReceipt(tx);
        const protectedState = await captureStateReceipt(
          tx,
          ["capture_context", "capture_selection"],
          false,
        );
        await validateApplicationProjection(async () => {
          const validation = await createDatabase();
          if (validation === db) throw Error("Restoration validation requires a separate database");
          return validation;
        }, projection);
        if (
          (await captureStateReceipt(tx)) !== source ||
          (await localRestorationReceipt(tx)) !== local
        )
          throw Error("Capture state changed during restoration validation");
        await verifyActionConnection((query) => tx.values(sql.raw(query)));
        await tx.run(sql`UPDATE capture_context SET mode='restore' WHERE singleton=1`);
        for (const name of plan.deleteOrder) await tx.run(sql.raw(`DELETE FROM ${quote(name)}`));
        for (const { name } of plan.loadOrder)
          for (const row of projection.rows(name))
            await tx.run(installationStatement(installationInsert(name, row)));
        if ((await tx.values(sql`PRAGMA foreign_key_check`)).length)
          throw new Error("Restoration foreign-key check failed");
        await tx.run(sql`DELETE FROM capture_selection`);
        for (const [index, id] of selected.entries())
          await tx.run(sql`INSERT INTO capture_selection VALUES(${index},${id})`);
        await verify(tx);
        await tx.run(sql`UPDATE capture_context SET mode='record' WHERE singleton=1`);
        if (!empty(await marker(tx))) throw new Error("Restoration marker cleanup failed");
        const loaded = await captureApplicationRows(tx);
        for (const table of capturedTables)
          projection.verifyInstalledRows(
            table.name,
            loaded.filter((row) => row.table === table.name).map((row) => row.row),
          );
        const expectedSelection = selected
          .map((id, index) =>
            JSON.stringify({ position: ["integer", String(index)], run_id: ["text", id] }),
          )
          .sort();
        if (
          JSON.stringify(await capturedTableRows(tx, "capture_selection")) !==
          JSON.stringify(expectedSelection)
        )
          throw Error("Restoration selection changed during installation");
        if (
          (await captureStateReceipt(tx, ["capture_context", "capture_selection"], false)) !==
            protectedState ||
          (await localRestorationReceipt(tx)) !== local
        )
          throw Error("Restoration changed protected history or local metadata");
        await verifyActionConnection((query) => tx.values(sql.raw(query)));
      });
    },
    verify: () => withReadTx(db, (tx) => verify(tx)),
  };
}
