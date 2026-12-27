import { withTx } from "@kozane/core/database";
// Measures the private kernel in an adapter transaction. Earlier reports include the removed DB wrapper.
import { repairInventoriesInTx } from "../packages/core/dist/packages/core/src/api/internal/inventory-repair.js";
/** Build core, then run with node --expose-gc --import tsx. Preparation is excluded. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import { findInventoryConflicts } from "../packages/core/dist/packages/core/src/api/inventory.js";
import { benchmarkDatabase } from "./benchmarks/native-database.js";

const options = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, value] = arg.split("=");
    assert.ok(["--samples", "--output"].includes(key) && value, `Invalid option ${arg}`);
    return [key, value] as const;
  }),
);
const samples = Number(options.get("--samples") ?? 3);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const inventoryRepairMeasurement = "private-kernel-adapter-transaction";
const results = [];
for (const [inventories, cardsPerInventory, canvasCards] of [
  [1000, 8, 0],
  [10000, 8, 0],
  [100, 800, 0],
  [1, 10000, 0],
  [10000, 0, 0],
  [2, 8, 100000],
]) {
  const observations = [];
  let countQueryPlan: string[] = [];
  for (let sample = 0; sample < samples; sample++) {
    let measuring = false,
      footprintQueries = 0,
      footprintRowsRead = 0,
      largestFootprintRead = 0,
      sampledHeap = 0;
    const observeMemory = () => {
      sampledHeap = Math.max(sampledHeap, getHeapStatistics().used_heap_size);
    };
    const opened = await benchmarkDatabase((statement, rows) => {
      if (!measuring) return;
      observeMemory();
      if (statement.includes("substr(")) {
        footprintQueries++;
        footprintRowsRead += rows;
        largestFootprintRead = Math.max(largestFootprintRead, rows);
      }
    });
    try {
      await opened.client.execute("INSERT INTO namespace(id,name) VALUES('n','Benchmark')");
      await opened.client.execute(
        "INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)",
      );
      await opened.client.execute(
        "INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)",
      );
      await opened.client.execute({
        sql: `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n+1 < ?)
          INSERT INTO inventory(id,namespace_id,name)
          SELECT 'inventory-'||n,'n','Inventory' FROM seq`,
        args: [inventories],
      });
      const storedCards = inventories * cardsPerInventory;
      if (storedCards) {
        await opened.client.execute({
          sql: `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n+1 < ?)
            INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,created_at,updated_at)
            SELECT 'stored-'||n,'p','l',?,'inventory-'||CAST(n / ? AS INTEGER),(n % ?) * 100,1,1 FROM seq`,
          args: [storedCards, "x".repeat(100), cardsPerInventory, cardsPerInventory],
        });
      }
      if (canvasCards) {
        await opened.client.execute({
          sql: `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n+1 < ?)
            INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at)
            SELECT 'canvas-'||n,'p','l','Canvas',1,1 FROM seq`,
          args: [canvasCards],
        });
      }
      countQueryPlan = (
        await opened.client.execute(`EXPLAIN QUERY PLAN
          SELECT id,(SELECT count(*) FROM card WHERE card.inventory_id=inventory.id)
          FROM inventory`)
      ).rows.map((row) => String(row.detail));
      globalThis.gc?.();
      const before = getHeapStatistics().used_heap_size;
      sampledHeap = before;
      opened.reset();
      const cpu = process.cpuUsage();
      const started = performance.now();
      measuring = true;
      const timer = setInterval(observeMemory, 2);
      let repaired;
      try {
        repaired = await withTx(opened.db, (tx) => repairInventoriesInTx({ db: tx }));
        observeMemory();
      } finally {
        clearInterval(timer);
        measuring = false;
      }
      const elapsedMs = performance.now() - started;
      const usage = process.cpuUsage(cpu);
      observations.push({
        elapsedMs,
        cpuMs: (usage.user + usage.system) / 1000,
        statements: opened.counters.statements,
        footprintQueries,
        footprintRowsRead,
        largestFootprintRead,
        sampledHeapGrowthBytes: sampledHeap - before,
      });
      assert.deepEqual(repaired, { moved: [], unglued: [], cleared: [] });
      assert.equal(footprintRowsRead, storedCards);
      assert.deepEqual(await findInventoryConflicts({ db: opened.db }), {
        overlapping: [],
        glued: [],
        halfPlaced: [],
      });
      assert.equal(
        (await opened.client.execute("SELECT count(*) AS n FROM card")).rows[0].n,
        storedCards + canvasCards,
      );
    } finally {
      opened.close();
    }
  }
  const result = {
    inventories,
    cardsPerInventory,
    canvasCards,
    countQueryPlan,
    medianMs: median(observations.map((sample) => sample.elapsedMs)),
    medianSampledHeapGrowthBytes: median(
      observations.map((sample) => sample.sampledHeapGrowthBytes),
    ),
    observations,
  };
  results.push(result);
  console.log(JSON.stringify({ inventoryRepairMeasurement, ...result }));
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
