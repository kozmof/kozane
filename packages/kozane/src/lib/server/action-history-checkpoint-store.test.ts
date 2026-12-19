import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  databaseFailureKind,
  withTx,
  withReadTx,
  type DB,
  type DatabaseHandle,
} from "@kozane/core/database";
import {
  rememberActionHistoryCheckpoint,
  inspectSharedRecoveryActionCheckpoint,
} from "@kozane/core/recovery";
import { openDb } from "../../db/client.js";
import { migrateNodeDatabase } from "../../db/tx.js";
import { actionHistoryCheckpointFixture } from "../../test-utils/action-history-checkpoint.js";

let root: string | undefined;
const handles: Awaited<ReturnType<typeof openDb>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const handle of handles.splice(0)) handle.close();
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
});
async function fixture() {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  const { checkpoints } = await actionHistoryCheckpointFixture();
  root = await fs.mkdtemp(join(tmpdir(), "kozane-checkpoint-registration-"));
  const url = `file:${join(root, "catalog.sqlite")}`,
    writer = await openDb(url);
  handles.push(writer);
  await migrateNodeDatabase(writer.db, { migrationsFolder: resolve("drizzle") });
  const reader = await openDb(url);
  handles.push(reader);
  return { checkpoints, writer, reader, url };
}
async function counts(db: DB) {
  return withReadTx(db, async (tx) => {
    const row = (
      await tx.values(
        sql`SELECT (SELECT count(*) FROM local_recovery_checkpoint),(SELECT count(*) FROM local_recovery_shared_history),(SELECT count(*) FROM local_recovery_executions),(SELECT count(*) FROM local_recovery_actions)`,
      )
    )[0];
    return [0, 1, 2, 3].map((n) => Number(row[n]));
  });
}
it("exposes the complete descriptor chain to another connection only after the owning commit", async () => {
  const f = await fixture();
  let boundaries = 0;
  const db = createDatabaseAdapter(new Proxy(f.writer.db, {}), {
    read: (work) => withReadTx(f.writer.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.writer.db, async (tx) => {
        boundaries++;
        const result = await work(tx);
        expect(await counts(f.reader.db)).toEqual([0, 0, 0, 0]);
        return result;
      }),
  });
  expect((await rememberActionHistoryCheckpoint(db, f.checkpoints)).changed).toBe(true);
  expect(boundaries).toBe(1);
  expect(await counts(f.reader.db)).toEqual([1, 1, 1, 1]);
  const reopened = await openDb(f.url);
  handles.push(reopened);
  const { schemaId: _, ...key } = f.checkpoints.local.identity;
  expect(await inspectSharedRecoveryActionCheckpoint(reopened.db, key)).toEqual({
    checkpoint: f.checkpoints.actions,
    localCheckpoint: f.checkpoints.local,
  });
  expect((await rememberActionHistoryCheckpoint(reopened.db, f.checkpoints)).changed).toBe(false);
});
it("keeps every catalog absent after a failed commit and registers once on a fresh connection", async () => {
  const f = await fixture();
  const db = createDatabaseAdapter(new Proxy(f.writer.db, {}), {
    read: (work) => withReadTx(f.writer.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.writer.db, async (tx) => {
        const result = await work(tx);
        await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
        await tx.run(
          sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
        return result;
      }),
  });
  await expect(rememberActionHistoryCheckpoint(db, f.checkpoints)).rejects.toThrow();
  expect(await counts(f.reader.db)).toEqual([0, 0, 0, 0]);
  const reopened = await openDb(f.url);
  handles.push(reopened);
  expect((await rememberActionHistoryCheckpoint(reopened.db, f.checkpoints)).changed).toBe(true);
  expect(await counts(f.reader.db)).toEqual([1, 1, 1, 1]);
  expect((await rememberActionHistoryCheckpoint(reopened.db, f.checkpoints)).changed).toBe(false);
});

it("retains one complete chain through native contention and a fresh matching retry", async () => {
  const f = await fixture();
  const results = await Promise.allSettled([
    rememberActionHistoryCheckpoint(f.writer.db, f.checkpoints),
    rememberActionHistoryCheckpoint(f.reader.db, f.checkpoints),
  ]);
  const completed = results.filter((result) => result.status === "fulfilled");
  expect(completed.length).toBeGreaterThanOrEqual(1);
  expect(completed.filter((result) => result.value.changed)).toHaveLength(1);
  for (const result of results)
    if (result.status === "rejected") expect(databaseFailureKind(result.reason)).toBe("transient");
  expect(await counts(f.reader.db)).toEqual([1, 1, 1, 1]);
  expect((await rememberActionHistoryCheckpoint(f.reader.db, f.checkpoints)).changed).toBe(false);
  const { schemaId: _, ...key } = f.checkpoints.local.identity;
  expect(await inspectSharedRecoveryActionCheckpoint(f.reader.db, key)).toEqual({
    checkpoint: f.checkpoints.actions,
    localCheckpoint: f.checkpoints.local,
  });
});
