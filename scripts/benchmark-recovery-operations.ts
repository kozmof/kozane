// Measures the private kernel in an adapter transaction. Earlier reports include the removed DB wrapper.
import { repairInventoriesInTx } from "../packages/core/dist/packages/core/src/api/internal/inventory-repair.js";
/** Build core, then run with node --expose-gc --import tsx. Preparation is never timed. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { sql } from "drizzle-orm";
import { withReadTx, withTx } from "@kozane/core/database";
import { benchmarkDatabase } from "./benchmarks/native-database.js";
import {
  sharedRecoveryPlan,
  parseSharedRecoveryProjection,
  writeSharedRecoveryProjection,
} from "../packages/core/dist/packages/core/src/actions/shared-recovery.js";
import {
  captureRowSql,
  decodeCapturedRow,
} from "../packages/core/dist/packages/core/src/actions/sql-codec.js";
import { migrations } from "@kozane/core/migrations";
import { findInventoryConflicts } from "../packages/core/dist/packages/core/src/api/inventory.js";

const options = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, value] = arg.split("=");
    assert.ok(["--samples", "--output"].includes(key) && value, `Invalid option ${arg}`);
    return [key, value] as const;
  }),
);
const samples = Number(options.get("--samples") ?? 5);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const inventoryRepairMeasurement = "private-kernel-adapter-transaction";
const results: object[] = [];
type Database = Awaited<ReturnType<typeof benchmarkDatabase>>;
async function board(opened: Database) {
  await opened.db.run(sql`INSERT INTO namespace(id,name) VALUES('n','Benchmark')`);
  await opened.db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)`,
  );
  await opened.db.run(
    sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)`,
  );
}
async function measure(
  name: string,
  prepare: () => Promise<{
    opened: Database;
    run: () => Promise<unknown>;
    verify: () => Promise<void>;
  }>,
) {
  const observations = [];
  for (let n = 0; n < samples; n++) {
    const { opened, run, verify } = await prepare();
    try {
      globalThis.gc?.();
      opened.reset();
      const cpu = process.cpuUsage(),
        started = performance.now();
      await run();
      const elapsedMs = performance.now() - started,
        usage = process.cpuUsage(cpu);
      observations.push({
        elapsedMs,
        cpuMs: (usage.user + usage.system) / 1000,
        statements: opened.counters.statements,
      });
      await verify();
    } finally {
      opened.close();
    }
  }
  const result = { name, medianMs: median(observations.map((s) => s.elapsedMs)), observations };
  results.push(result);
  console.log(JSON.stringify({ inventoryRepairMeasurement, ...result }));
}
for (const count of [1000, 10000]) {
  const source = await benchmarkDatabase();
  try {
    await board(source);
    const ids = JSON.stringify(Array.from({ length: count }, (_, n) => n));
    await source.db.run(sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at)
      SELECT 'card-'||value,'p','l','Text'||char(0)||'🪁',1,1 FROM json_each(${ids})`);
    const snapshot = await withReadTx(source.db, async (tx) => {
      const tables = [];
      for (const table of sharedRecoveryPlan.loadOrder) {
        const rows = await tx.values(
          sql`SELECT ${sql.raw(captureRowSql(table.columns))} FROM ${sql.identifier(table.name)}`,
        );
        tables.push({
          name: table.name,
          rows: rows.map((row) => decodeCapturedRow(String(row[0]))),
        });
      }
      return parseSharedRecoveryProjection({
        version: 1,
        rowEncodingVersion: 1,
        schemaId: migrations.at(-1)!.id,
        tables,
      });
    });
    await measure(`restore-${count}-cards`, async () => {
      const opened = await benchmarkDatabase();
      return {
        opened,
        run: () => withTx(opened.db, (tx) => writeSharedRecoveryProjection(tx, snapshot)),
        verify: async () => {
          assert.equal(
            (await opened.client.execute("SELECT count(*) AS n FROM card")).rows[0].n,
            count,
          );
        },
      };
    });
  } finally {
    source.close();
  }
}
for (const [count, overlap] of [
  [100, true],
  [1000, false],
] as const) {
  await measure(`repair-${count}-inventories-${overlap ? "overlap" : "clean"}`, async () => {
    const opened = await benchmarkDatabase();
    await board(opened);
    await opened.db.run(sql`INSERT INTO inventory(id,namespace_id,name)
      SELECT 'inventory-'||value,'n','Inventory' FROM json_each(${JSON.stringify(Array.from({ length: count }, (_, n) => n))})`);
    const cards = Array.from({ length: count * 8 }, (_, n) => ({
      id: `card-${n}`,
      inventory: `inventory-${Math.floor(n / 8)}`,
      slot: (n % 8) * (overlap ? 1 : 100),
    }));
    await opened.db
      .run(sql`INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,created_at,updated_at)
      SELECT json_extract(value,'$.id'),'p','l',${"x".repeat(100)},json_extract(value,'$.inventory'),json_extract(value,'$.slot'),1,1
      FROM json_each(${JSON.stringify(cards)})`);
    return {
      opened,
      run: () => withTx(opened.db, (tx) => repairInventoriesInTx({ db: tx })),
      verify: async () => {
        const conflicts = await findInventoryConflicts({ db: opened.db });
        assert.deepEqual(conflicts, { overlapping: [], glued: [], halfPlaced: [] });
      },
    };
  });
}
const output = options.get("--output");
if (output) {
  mkdirSync(dirname(resolve(output)), { recursive: true });
  writeFileSync(
    output,
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        samples,
        inventoryRepairMeasurement,
        results,
      },
      null,
      2,
    ) + "\n",
  );
}
