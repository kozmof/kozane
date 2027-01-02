/** Run with scripts/benchmark-row-codec.config.ts. Fixture preparation is excluded. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { it } from "vitest";
import {
  parseTaggedRow,
  taggedRowKey,
  taggedRowsEqual,
} from "../../packages/core/src/actions/row-codec.js";
import {
  createRowProjection,
  type ProjectionEffect,
} from "../../packages/core/src/actions/projection.js";

const samples = Number(process.env.KOZANE_BENCHMARK_SAMPLES ?? 5);
assert.ok(Number.isSafeInteger(samples) && samples > 0);

it("measures raw row parsing, owned row reuse and projection updates", () => {
  const raw = Array.from({ length: 2000 }, (_, index) => ({
    id: ["text", String(index)],
    integer: ["integer", "9007199254740993"],
    real: ["real", "3ff8000000000001"],
    text: ["text", "\ufeffe\u0301\0🪁"],
    blob: ["blob", "00ff80"],
    empty: ["null"],
  }));
  const owned = raw.map((row) => parseTaggedRow(row));
  const results: object[] = [];
  function measure(name: string, detail: object, operation: () => unknown) {
    const warm = JSON.stringify(operation());
    const observations = [];
    for (let sample = 0; sample < samples; sample++) {
      globalThis.gc?.();
      const started = performance.now(),
        cpu = process.cpuUsage();
      const result = operation();
      const elapsedMs = performance.now() - started,
        usage = process.cpuUsage(cpu);
      observations.push({ elapsedMs, cpuMs: (usage.user + usage.system) / 1000 });
      assert.equal(JSON.stringify(result), warm);
    }
    const ordered = observations.map(({ elapsedMs }) => elapsedMs).sort((a, b) => a - b);
    results.push({
      name,
      ...detail,
      medianMs: ordered[Math.floor(ordered.length / 2)],
      content: {
        sha256: createHash("sha256").update(warm).digest("hex"),
        byteLength: Buffer.byteLength(warm),
      },
      observations,
    });
  }
  measure("parse-raw-rows", { rows: raw.length, columns: 6 }, () =>
    raw.map((row) => parseTaggedRow(row)),
  );
  measure("parse-owned-rows", { rows: owned.length, columns: 6, passes: 10 }, () => {
    let result = owned;
    for (let pass = 0; pass < 10; pass++) result = result.map((row) => parseTaggedRow(row));
    return result;
  });
  measure("compare-and-key-owned-rows", { rows: owned.length, passes: 10 }, () => {
    let total = 0;
    for (let pass = 0; pass < 10; pass++)
      for (const row of owned) {
        assert.ok(taggedRowsEqual(row, row));
        total += taggedRowKey(row).length;
      }
    return total;
  });
  for (const tableCount of [1, 12]) {
    const tables = Array.from({ length: tableCount }, (_, index) => ({
      name: `table_${index}`,
      columns: ["id", "value"],
      primaryKey: ["id"],
    }));
    const baseline = createRowProjection(
      tables,
      tables.flatMap(({ name }) =>
        Array.from({ length: 1000 }, (_, index) => ({
          table: name,
          row: { id: ["text", String(index)] as const, value: ["integer", "0"] as const },
        })),
      ),
    );
    const effects: ProjectionEffect[][] = Array.from({ length: 200 }, (_, index) => [
      {
        ord: 0,
        table: "table_0",
        key: { id: ["text", "0"] },
        op: "U",
        before: { id: ["text", "0"], value: ["integer", String(index)] },
        after: { id: ["text", "0"], value: ["integer", String(index + 1)] },
      },
    ]);
    measure(
      "projection-updates",
      { tables: tableCount, rowsPerTable: 1000, effectSets: 200 },
      () => {
        let projection = baseline;
        for (const set of effects) projection = projection.apply(set);
        assert.deepEqual(projection.rows("table_0")[0].value, ["integer", "200"]);
        assert.deepEqual(baseline.rows("table_0")[0].value, ["integer", "0"]);
        return tables.map(({ name }) => ({ name, rows: projection.rows(name) }));
      },
    );
  }
  console.log(JSON.stringify(results));
  const output = process.env.KOZANE_BENCHMARK_OUTPUT;
  if (output) {
    mkdirSync(dirname(resolve(output)), { recursive: true });
    writeFileSync(
      output,
      JSON.stringify(
        { node: process.version, platform: process.platform, samples, results },
        null,
        2,
      ) + "\n",
    );
  }
});
