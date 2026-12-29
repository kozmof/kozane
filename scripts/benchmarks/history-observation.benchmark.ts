/** Compare exact receipt verification strategies using fresh SQL on every boundary. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { it } from "vitest";
import { sql } from "drizzle-orm";
import { withReadTx, withTx } from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../packages/kozane/src/test-utils/db.js";
import {
  observeActionHistoryReceipt,
  readActionHistoryReceipt,
} from "../../packages/core/src/actions/history-writer.js";

const samples = Number(process.env.KOZANE_BENCHMARK_SAMPLES ?? 5);
const sizes = (process.env.KOZANE_BENCHMARK_EFFECTS ?? "100,2000,6000").split(",").map(Number);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
assert.ok(sizes.every((size) => Number.isSafeInteger(size) && size > 0));
const results: object[] = [];
const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

for (const effects of sizes)
  it(`compares six fresh history observations over ${effects} effects`, async () => {
    const db = await createTestDB();
    await withTx(db, async (tx) => {
      await tx.run(
        sql`INSERT INTO action(seq,id,root_id,parent_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES(9007199254740993,'root','root',NULL,'benchmark',1,'{}','{}','benchmark','device','epoch',${migrations.at(-1)!.idx})`,
      );
      await tx.run(
        sql`INSERT INTO action_effect_set(id,root_id,source) VALUES('set','root','origin')`,
      );
      await tx.run(
        sql`INSERT INTO action_execution(effect_set_id,action_id,parent_id,kind,contract_ver,execution_ord,input,generated) VALUES('set','root',NULL,'benchmark',1,0,'{}','{}')`,
      );
      const content = "e\u0301\0🪁" + "payload".repeat(64);
      for (let offset = 0; offset < effects; offset += 200) {
        const batch = Array.from({ length: Math.min(200, effects - offset) }, (_, index) => {
          const ord = offset + index;
          const key = JSON.stringify({ id: ["text", `row-${ord}`] });
          const before = JSON.stringify({ id: ["text", `row-${ord}`], name: ["text", content] });
          const after = JSON.stringify({
            id: ["text", `row-${ord}`],
            name: ["text", content + " updated"],
          });
          return sql`('set','root','root',${ord},'namespace','U',${key},${before},${after})`;
        });
        await tx.run(
          sql`INSERT INTO action_effect(effect_set_id,root_id,action_id,ord,tbl,op,row_key,before_image,after_image) VALUES ${sql.join(batch, sql`,`)}`,
        );
      }
      await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id='set'`);
    });
    const observations: { strategy: string; elapsedMs: number; cpuMs: number; queries: number }[] =
      [];
    for (let sample = 0; sample < samples; sample++) {
      const strategies = sample % 2 ? ["observed", "canonical"] : ["canonical", "observed"];
      for (const strategy of strategies) {
        await globalThis.gc?.({ type: "major", execution: "async" });
        let queries = 0;
        const cpu = process.cpuUsage(),
          started = performance.now();
        await withReadTx(db, async (tx) => {
          const measured = {
            ...tx,
            values: <T extends unknown[]>(...args: Parameters<typeof tx.values>) => {
              queries++;
              return tx.values<T>(...args);
            },
          };
          if (strategy === "canonical") {
            const expected = JSON.stringify(await readActionHistoryReceipt(measured));
            for (let boundary = 0; boundary < 5; boundary++)
              assert.equal(JSON.stringify(await readActionHistoryReceipt(measured)), expected);
          } else {
            const matches = await observeActionHistoryReceipt(measured);
            for (let boundary = 0; boundary < 5; boundary++) assert.equal(await matches(), true);
          }
        });
        const elapsedMs = performance.now() - started,
          usage = process.cpuUsage(cpu);
        assert.equal(queries, 6);
        observations.push({
          strategy,
          elapsedMs,
          cpuMs: (usage.user + usage.system) / 1000,
          queries,
        });
      }
    }
    const receipt = await withReadTx(db, readActionHistoryReceipt);
    assert.equal(receipt.action_effect.length, effects);
    assert.equal(
      (await db.values(sql`SELECT CAST(seq AS TEXT) FROM action WHERE id='root'`))[0][0],
      "9007199254740993",
    );
    const result = {
      effects,
      mediansMs: Object.fromEntries(
        ["canonical", "observed"].map((strategy) => [
          strategy,
          median(
            observations
              .filter((sample) => sample.strategy === strategy)
              .map((sample) => sample.elapsedMs),
          ),
        ]),
      ),
      observations,
    };
    results.push(result);
    console.log(JSON.stringify(result));
    if (process.env.KOZANE_BENCHMARK_OUTPUT) {
      const output = resolve(process.env.KOZANE_BENCHMARK_OUTPUT);
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(
        output,
        JSON.stringify({ node: process.version, samples, results }, null, 2) + "\n",
      );
    }
  });
