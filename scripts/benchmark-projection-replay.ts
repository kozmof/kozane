import assert from "node:assert/strict";
import {
  createRowProjection,
  type ProjectionEffect,
} from "../packages/core/src/actions/projection.js";
const schema = [{ name: "card", columns: ["id", "value"], primaryKey: ["id"] }];
const row = (id: number, value: number) =>
  ({ id: ["text", String(id)], value: ["integer", String(value)] }) as const;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
for (const growing of [false, true]) {
  const size = growing ? 0 : 10000;
  const count = growing ? 3000 : 500;
  const baseline = createRowProjection(
    schema,
    Array.from({ length: size }, (_, id) => ({ table: "card", row: row(id, 0) })),
  );
  const groups: ProjectionEffect[][] = Array.from({ length: count }, (_, i) => [
    {
      ord: 0,
      table: "card",
      key: { id: ["text", String(growing ? i : 0)] },
      op: growing ? "I" : "U",
      before: growing ? null : row(0, i),
      after: row(growing ? i : 0, growing ? 0 : i + 1),
    },
  ]);
  const run = (grouped: boolean) =>
    grouped ? baseline.applyGroups(groups) : groups.reduce((p, g) => p.apply(g), baseline);
  assert.deepEqual(run(true).rows("card"), run(false).rows("card"));
  const results = { sequential: [] as number[], grouped: [] as number[] };
  for (let sample = 0; sample < 5; sample++) {
    for (const grouped of sample % 2 ? [true, false] : [false, true]) {
      global.gc?.();
      const start = performance.now();
      const projection = run(grouped);
      const elapsed = performance.now() - start;
      assert.equal(projection.rows("card").length, growing ? count : size);
      if (!growing) assert.deepEqual(projection.rows("card")[0], row(0, count));
      assert.equal(baseline.rows("card").length, size);
      results[grouped ? "grouped" : "sequential"].push(elapsed);
    }
  }
  console.log(
    JSON.stringify({
      node: process.version,
      gcBeforeSamples: typeof global.gc === "function",
      workload: growing ? "growing inserts" : "sparse updates",
      rows: size,
      groups: count,
      samples: results,
      medianMs: { sequential: median(results.sequential), grouped: median(results.grouped) },
    }),
  );
}
