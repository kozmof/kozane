/** Measure complete receipt reads from fixed SQL history, without fixture construction. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import { it } from "vitest";
import { sql } from "drizzle-orm";
import { withReadTx, withTx } from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../packages/kozane/src/test-utils/db.js";
import { readActionHistoryReceipt } from "../../packages/core/src/actions/history-writer.js";

const samples = Number(process.env.KOZANE_BENCHMARK_SAMPLES ?? 5);
const sizes = (process.env.KOZANE_BENCHMARK_EFFECTS ?? "100,2000,6000").split(",").map(Number);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
assert.ok(sizes.every((size) => Number.isSafeInteger(size) && size > 0));
const results: object[] = [];
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
for (const effects of sizes)
  it(`measures three fresh receipt observations over ${effects} effects`, async () => {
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
          const ord = offset + index,
            id = `row-${ord}`;
          const key = JSON.stringify({ id: ["text", id] });
          const before = JSON.stringify({
            id: ["text", id],
            name: ["text", content],
            is_default: ["integer", "0"],
          });
          const after = JSON.stringify({
            id: ["text", id],
            name: ["text", content + " updated"],
            is_default: ["integer", "0"],
          });
          return sql`('set','root','root',${ord},'namespace','U',${key},${before},${after})`;
        });
        await tx.run(
          sql`INSERT INTO action_effect(effect_set_id,root_id,action_id,ord,tbl,op,row_key,before_image,after_image) VALUES ${sql.join(batch, sql`,`)}`,
        );
      }
      await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id='set'`);
    });
    const expected = await withReadTx(db, readActionHistoryReceipt),
      fingerprint = digest(expected);
    assert.equal(expected.action_effect.length, effects);
    const observations = [];
    for (let sample = 0; sample < samples; sample++) {
      await globalThis.gc?.({ type: "major", execution: "async" });
      let queries = 0;
      const memory = getHeapStatistics(),
        cpu = process.cpuUsage(),
        started = performance.now();
      const receipts = await withReadTx(db, async (tx) => {
        const measured = {
          ...tx,
          values: <T extends unknown[]>(...args: Parameters<typeof tx.values>) => {
            queries++;
            return tx.values<T>(...args);
          },
        };
        const received = [];
        for (let read = 0; read < 3; read++)
          received.push(await readActionHistoryReceipt(measured));
        return received;
      });
      const elapsedMs = performance.now() - started,
        usage = process.cpuUsage(cpu),
        after = getHeapStatistics();
      assert.equal(queries, 3);
      for (const receipt of receipts) assert.equal(digest(receipt), fingerprint);
      observations.push({
        elapsedMs,
        cpuMs: (usage.user + usage.system) / 1000,
        queries,
        heapDeltaMiB: (after.used_heap_size - memory.used_heap_size) / 1048576,
      });
    }
    assert.equal(
      (await db.values(sql`SELECT CAST(seq AS TEXT) FROM action WHERE id='root'`))[0][0],
      "9007199254740993",
    );
    assert.equal((await db.values(sql`SELECT count(*) FROM action_effect`))[0][0], effects);
    const ordered = observations.map((x) => x.elapsedMs).sort((a, b) => a - b);
    const result = {
      effects,
      reads: 3,
      medianMs: ordered[Math.floor(ordered.length / 2)],
      fingerprint,
      observations,
    };
    results.push(result);
    console.log(JSON.stringify(result));
    if (process.env.KOZANE_BENCHMARK_OUTPUT) {
      const path = resolve(process.env.KOZANE_BENCHMARK_OUTPUT);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ node: process.version, results }, null, 2) + "\n");
    }
  }, 120_000);
