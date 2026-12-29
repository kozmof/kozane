/** Build core, then run node --expose-gc --import tsx scripts/benchmark-action-history.ts. */
import { getHeapStatistics } from "node:v8";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createClient, type Client, type Transaction } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sql } from "drizzle-orm";
import * as schema from "../packages/kozane/src/db/schema.js";
import { brandDb, migrateNodeDatabase } from "../packages/kozane/src/db/tx.js";
// Use the built production modules so Node adapters and readers share one core instance.
import {
  createRowProjection,
  type ProjectionEffect,
} from "../packages/core/dist/packages/core/src/actions/projection.js";
import { defineActionRegistry } from "../packages/core/dist/packages/core/src/actions/registry.js";
import {
  createActionBindings,
  runActionGroup,
  createActionHistoryCaptureHooks,
  enrollEmptyActionWorkspace,
} from "@kozane/core/actions";
import { readActionWorkspaceMaterialization } from "@kozane/core/recovery";
import { migrations } from "@kozane/core/migrations";
import type { Tx } from "@kozane/core/database";

const options = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, value] = arg.split("=");
    assert.ok(["--roots", "--samples", "--output"].includes(key) && value, `Invalid option ${arg}`);
    return [key, value] as const;
  }),
);
const sizes = (options.get("--roots") ?? "10,100")
  .split(",")
  .map(Number)
  .sort((a, b) => a - b);
const samples = Number(options.get("--samples") ?? 5);
assert.ok(sizes.length && sizes.every((n) => Number.isSafeInteger(n) && n > 0));
assert.ok(Number.isSafeInteger(samples) && samples > 0);
let queries = 0;
function counted<T extends Client | Transaction>(target: T): T {
  return new Proxy(target, {
    get(object, property) {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== "function") return value;
      if (property === "execute" || property === "batch")
        return (...args: unknown[]) => {
          queries += property === "batch" ? (args[0] as unknown[]).length : 1;
          return Reflect.apply(value, object, args);
        };
      if (property === "transaction")
        return async (...args: unknown[]) =>
          counted((await Reflect.apply(value, object, args)) as Transaction);
      return value.bind(object);
    },
  });
}
const results: object[] = [];
async function measure(name: string, detail: object, operation: () => unknown | Promise<unknown>) {
  const observations = [];
  for (let n = 0; n < samples; n++) {
    globalThis.gc?.();
    queries = 0;
    const cpu = process.cpuUsage(),
      started = performance.now();
    await operation();
    const elapsedMs = performance.now() - started;
    const usage = process.cpuUsage(cpu);
    const heapUsed = getHeapStatistics().used_heap_size;
    observations.push({
      elapsedMs,
      cpuMs: (usage.user + usage.system) / 1000,
      queries,
      heapUsed,
      processPeakRssKiB: process.resourceUsage().maxRSS,
    });
  }
  const ordered = observations.map(({ elapsedMs }) => elapsedMs).sort((a, b) => a - b);
  const result = {
    name,
    ...detail,
    medianMs: ordered[Math.floor(ordered.length / 2)],
    observations,
  };
  results.push(result);
  console.log(JSON.stringify(result));
}

// Construction is outside timing. Each sample starts from the same immutable projection.
for (const tableCount of [1, 12]) {
  const tables = Array.from({ length: tableCount }, (_, n) => ({
    name: `table_${n}`,
    columns: ["id", "value"],
    primaryKey: ["id"],
  }));
  const baseline = createRowProjection(
    tables,
    tables.flatMap(({ name }) =>
      Array.from({ length: 1000 }, (_, n) => ({
        table: name,
        row: { id: ["text", String(n)] as const, value: ["integer", "0"] as const },
      })),
    ),
  );
  const sets: ProjectionEffect[][] = Array.from({ length: 200 }, (_, n) => [
    {
      ord: 0,
      table: "table_0",
      key: { id: ["text", "0"] },
      op: "U",
      before: { id: ["text", "0"], value: ["integer", String(n)] },
      after: { id: ["text", "0"], value: ["integer", String(n + 1)] },
    },
  ]);
  const replay = () => {
    let projection = baseline;
    for (const effects of sets) projection = projection.apply(effects);
    assert.deepEqual(projection.rows("table_0")[0].value, ["integer", "200"]);
    assert.deepEqual(baseline.rows("table_0")[0].value, ["integer", "0"]);
  };
  replay();
  await measure("projection", { tables: tableCount, rowsPerTable: 1000, effectSets: 200 }, replay);
}

const root = mkdtempSync(join(tmpdir(), "kozane-history-benchmark-"));
const client = createClient({ url: `file:${join(root, "db.sqlite")}` });
try {
  const db = brandDb(drizzle(counted(client), { schema }));
  await migrateNodeDatabase(db, { migrationsFolder: resolve("drizzle") });
  const identity = { workspaceId: "workspace", deviceId: "device", epochId: "epoch" };
  await enrollEmptyActionWorkspace(db, identity);
  const schemaVersion = migrations.at(-1)!.idx;
  const registry = defineActionRegistry<{ edit: { name: string } }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [schemaVersion],
    definitions: {
      edit: {
        eligibility: "syncable",
        prepare: (input) => input as { name: string },
        replay: ({ name }, { context }) =>
          context.db.run(
            name === "Name 1"
              ? sql`INSERT INTO namespace(id,name) VALUES('benchmark',${name})`
              : sql`UPDATE namespace SET name=${name} WHERE id='benchmark'`,
          ),
      },
    },
  });
  let sequence = 0;
  async function edit() {
    const n = ++sequence;
    return runActionGroup({
      db,
      registry,
      schemaVersion,
      invocation: {
        id: `root-${n}`,
        kind: "edit",
        contractVersion: 1,
        input: { name: `Name ${n}` },
      },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected allocation");
        },
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: (_frame, tx) => ({ db: tx }),
      ...createActionHistoryCaptureHooks({
        ...identity,
        id: `set-${n}`,
        source: "origin",
        hlc: `${n}:0`,
        schemaVersion,
      }),
    });
  }
  for (const size of sizes) {
    while (sequence < size) {
      await edit();
      if (sequence % 25 === 0) console.error(`Prepared ${sequence} captured roots`);
    }
    const roots = sequence;
    await measure("materialization", { roots }, async () => {
      const selection = await readActionWorkspaceMaterialization(db, identity);
      assert.equal(selection.effectSets.length, roots);
    });
    const storage = await client.execute(`SELECT
      sum(length(CAST(descriptor AS BLOB))) AS context_bytes,
      (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size) AS database_bytes
      FROM action_workspace_run_context`);
    await measure(
      "captured-edit",
      {
        rootsBeforeFirstSample: roots,
        contextBytes: Number(storage.rows[0].context_bytes),
        databaseBytes: Number(storage.rows[0].database_bytes),
      },
      async () => {
        const group = await edit();
        assert.equal(group.invocation.id, `root-${sequence}`);
      },
    );
    const stored = await client.execute("SELECT name FROM namespace WHERE id='benchmark'");
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0].name, `Name ${sequence}`);
  }
} finally {
  client.close();
  globalThis.gc?.();
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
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
        cpu: cpus()[0]?.model,
        samples,
        results,
      },
      null,
      2,
    ) + "\n",
  );
}
