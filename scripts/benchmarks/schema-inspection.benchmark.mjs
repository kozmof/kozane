/** Compare built core revisions with one driver and Node process. */
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";

const wasm = process.argv.includes("--wasm");
const roots = process.argv.slice(2).filter((argument) => argument !== "--wasm");
assert.ok(roots.length > 0, "Supply one or more repository roots with compiled core packages");
const sqlite = wasm ? await (await import("@sqlite.org/sqlite-wasm")).default() : undefined;
function open() {
  if (!sqlite) return createClient({ url: ":memory:" });
  const engine = new sqlite.oo1.DB(":memory:", "c");
  return {
    executeMultiple(statement) {
      engine.exec(statement);
    },
    execute(statement) {
      const rows = [];
      engine.exec({ sql: statement, rowMode: "array", resultRows: rows });
      return { rows };
    },
    close() {
      engine.close();
    },
  };
}
const observations = [];
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
for (const root of roots) {
  const base = join(resolve(root), "packages/core/dist/packages/core/src");
  const load = (path) => import(pathToFileURL(join(base, path)).href);
  const { migrations } = await load("generated/migrations.js");
  const { readSchemaManifest } = await load("migrations/schema-reader.js");
  const { compareSchemaManifests } = await load("migrations/schema.js");
  const { migrationHistoryTableSql } = await load("migrations/history-sql.js");
  const db = open();
  try {
    await db.executeMultiple(migrations.flatMap((record) => record.statements).join(";\n"));
    await db.execute(migrationHistoryTableSql);
    const query = async (statement) =>
      (await db.execute(statement)).rows.map((row) => Array.from(row));
    const read = [],
      comparison = [],
      total = [];
    for (let sample = 0; sample < 65; sample++) {
      const started = performance.now();
      const manifest = await readSchemaManifest(query);
      const readEnded = performance.now();
      const result = compareSchemaManifests(manifest);
      const ended = performance.now();
      assert.equal(result.matches, true, JSON.stringify(result));
      if (sample >= 5) {
        read.push(readEnded - started);
        comparison.push(ended - readEnded);
        total.push(ended - started);
      }
    }
    const manifest = await readSchemaManifest(query);
    observations.push({
      root: resolve(root),
      schemaVersion: migrations.at(-1).idx,
      objects: manifest.length,
      sqlTokens: manifest.reduce((count, object) => count + (object.sql?.length ?? 0), 0),
      samples: read.length,
      readMedianMs: median(read),
      comparisonMedianMs: median(comparison),
      totalMedianMs: median(total),
    });
  } finally {
    db.close();
  }
}
console.log(
  JSON.stringify(
    { node: process.version, driver: wasm ? "sqlite-wasm" : "libsql", observations },
    null,
    2,
  ),
);
