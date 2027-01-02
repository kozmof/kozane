import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, type Client } from "@libsql/client";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { onTestFinished, expect, it, vi } from "vitest";
import { openDb } from "../client.js";
import * as schema from "../schema.js";
import { brandDb, closeNodeDatabase, nodeCommitRevision, withReadTx, withTx } from "../tx.js";
import type { DB, Tx } from "../tx.js";

async function table(path: string, journal = "WAL") {
  const client = createClient({ url: `file:${path}` });
  await client.executeMultiple(
    `PRAGMA journal_mode=${journal}; CREATE TABLE item(name TEXT UNIQUE)`,
  );
  client.close();
}
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "kozane-kept-"));
  const path = join(directory, "test.db");
  await table(path);
  const { db, close } = await openDb(`file:${path}`);
  onTestFinished(() => {
    close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { db, close, path, directory };
}
/** Count opened connections, and use a short timeout for locked databases. */
async function counted() {
  const { path } = await fixture();
  const url = `file:${path}`;
  const opened: Client[] = [];
  const db = brandDb(drizzle(createClient({ url, timeout: 50 }), { schema }), undefined, {
    open: async () => {
      const client = createClient({ url, timeout: 50 });
      opened.push(client);
      return client;
    },
    file: () => path,
  });
  onTestFinished(() => closeNodeDatabase(db));
  return { db, opened, url };
}
const add = (db: DB | Tx, name: string) => db.run(sql`INSERT INTO item VALUES(${name})`);
const names = async (db: DB) =>
  (await db.values(sql`SELECT name FROM item ORDER BY rowid`)).map((row) => row[0]);
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

it("runs overlapping transactions and standalone writes in request order", async () => {
  const { db } = await fixture();
  const start = performance.now();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const writes: PromiseLike<unknown>[] = [
    withTx(db, async (tx) => {
      await add(tx, "one");
      await held;
      await add(tx, "two");
    }),
  ];
  await pause();
  writes.push(add(db, "three").then(() => {}));
  await pause();
  writes.push(withTx(db, (tx) => add(tx, "four")));
  await pause();
  expect(await names(db)).toEqual([]);
  release();
  await Promise.all(writes);
  expect(await names(db)).toEqual(["one", "two", "three", "four"]);
  expect(performance.now() - start).toBeLessThan(2_000);
});
it("continues with the next write after one fails", async () => {
  const { db } = await fixture();
  const failed = withTx(db, async (tx) => {
    await add(tx, "lost");
    throw new Error("refused");
  });
  const next = withTx(db, (tx) => add(tx, "kept"));
  await expect(failed).rejects.toThrow("refused");
  await next;
  expect(await names(db)).toEqual(["kept"]);
});
it("refuses a write nested in a write at once and leaves the outer write usable", async () => {
  const { db } = await fixture();
  const { db: other } = await fixture();
  const start = performance.now();
  const refused = "cannot start inside another write";
  await withTx(db, async (tx) => {
    await expect(withTx(db, async () => {})).rejects.toThrow(refused);
    // Drizzle wraps the failure of a standalone statement.
    await expect(add(db, "standalone")).rejects.toMatchObject({
      cause: { message: expect.stringContaining(refused) },
    });
    await expect(
      db.run(sql`WITH i(name) AS (VALUES('with')) INSERT INTO item SELECT name FROM i`),
    ).rejects.toMatchObject({ cause: { message: expect.stringContaining(refused) } });
    // Another handle in between does not hide the enclosing write.
    await withTx(other, async () => {
      await expect(withTx(db, async () => {})).rejects.toThrow(refused);
    });
    await add(tx, "outer");
  });
  expect(performance.now() - start).toBeLessThan(2_000);
  expect(await names(db)).toEqual(["outer"]);
});
it("lets work started by a finished write open its own write", async () => {
  const { db } = await fixture();
  let later: Promise<unknown> | undefined;
  await withTx(db, async () => {
    later = pause().then(() => withTx(db, (tx) => add(tx, "later")));
  });
  await later;
  expect(await names(db)).toEqual(["later"]);
});
it("shows only committed rows to reads during a write", async () => {
  const { db } = await fixture();
  await withTx(db, async (tx) => {
    await add(tx, "pending");
    expect(await names(db)).toEqual([]);
    expect(await db.values(sql`WITH i AS (SELECT name FROM item) SELECT * FROM i`)).toEqual([]);
    await withReadTx(db, async (outer) => {
      expect(await outer.values(sql`SELECT name FROM item`)).toEqual([]);
      // The kept connection is busy, so this read opens another one.
      await withReadTx(db, async (inner) => {
        expect(await inner.values(sql`SELECT name FROM item`)).toEqual([]);
      });
    });
  });
  expect(await names(db)).toEqual(["pending"]);
});
it("keeps one connection for writes and one for reads until a statement fails", async () => {
  const { db, opened } = await counted();
  for (const name of ["a", "b", "c"]) {
    await withTx(db, (tx) => add(tx, name));
    await withReadTx(db, (tx) => tx.values(sql`SELECT 1`));
  }
  expect(opened).toHaveLength(2);
  const revision = nodeCommitRevision(db).revision;
  await withTx(db, async (tx) => {
    await expect(add(tx, "a")).rejects.toThrow();
    await add(tx, "d");
  });
  expect(nodeCommitRevision(db).revision).toBe(revision + 1);
  await withTx(db, (tx) => add(tx, "e"));
  expect(opened).toHaveLength(3);
  expect(opened.map(({ closed }) => closed)).toEqual([true, false, false]);
  expect(await names(db)).toEqual(["a", "b", "c", "d", "e"]);
});
it("refuses statements issued after their transaction ended", async () => {
  const { db } = await fixture();
  let leaked!: Tx;
  await withTx(db, async (tx) => {
    leaked = tx;
  });
  const closed = { cause: { code: "TRANSACTION_CLOSED" } };
  await expect(add(leaked, "late")).rejects.toMatchObject(closed);
  await withTx(db, async (tx) => {
    await add(tx, "current");
    await expect(add(leaked, "late")).rejects.toMatchObject(closed);
  });
  expect(await names(db)).toEqual(["current"]);
});
it.each(["INSERT OR ROLLBACK INTO item VALUES('taken')", "ROLLBACK", "COMMIT"])(
  "refuses later statements after %s ends the transaction",
  async (statement) => {
    const { db } = await fixture();
    await add(db, "taken");
    await expect(
      withTx(db, async (tx) => {
        const ending = tx.run(sql.raw(statement)).catch(() => {});
        // Both statements are already issued when the first one ends the transaction.
        await Promise.all([ending, add(tx, "escaped")]);
      }),
    ).rejects.toThrow();
    expect(await names(db)).toEqual(["taken"]);
    await withTx(db, (tx) => add(tx, "next"));
    expect(await names(db)).toEqual(["taken", "next"]);
  },
);
it("recovers after another process releases its lock", async () => {
  const { db, opened, url } = await counted();
  await withTx(db, (tx) => add(tx, "before"));
  const holder = createClient({ url });
  onTestFinished(() => holder.close());
  const lock = await holder.transaction("write");
  await expect(withTx(db, (tx) => add(tx, "blocked"))).rejects.toMatchObject({
    name: "UnavailableError",
  });
  await lock.rollback();
  await withTx(db, (tx) => add(tx, "after"));
  expect(await names(db)).toEqual(["before", "after"]);
  expect(opened).toHaveLength(2);
});
it("refuses further work after a rollback fails", async () => {
  const { db, opened } = await counted();
  await withTx(db, (tx) => add(tx, "kept"));
  const execute = opened[0].execute.bind(opened[0]);
  vi.spyOn(opened[0], "execute").mockImplementation((async (statement: string) => {
    if (statement === "ROLLBACK") throw new Error("rollback failed");
    return execute(statement);
  }) as Client["execute"]);
  await expect(
    withTx(db, async () => {
      throw new Error("operation failed");
    }),
  ).rejects.toMatchObject({ name: "UnavailableError" });
  expect(opened[0].closed).toBe(true);
  await expect(withTx(db, async () => {})).rejects.toThrow("Database connection is unavailable");
  await expect(withReadTx(db, async () => {})).rejects.toThrow(
    "Database connection is unavailable",
  );
});
it("finishes running and queued writes after the handle closes", async () => {
  const { db, close, path } = await fixture();
  let started!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  const first = withTx(db, async (tx) => {
    await add(tx, "running");
    started();
    await pause();
    await add(tx, "still running");
  });
  const queued = withTx(db, (tx) => add(tx, "queued"));
  await running;
  close();
  await Promise.all([first, queued]);
  const { db: reopened, close: closeReopened } = await openDb(`file:${path}`);
  expect(await names(reopened)).toEqual(["running", "still running", "queued"]);
  closeReopened();
});
it("moves to a replaced database file and leaves its new sidecar files alone", async () => {
  const { db, path, directory } = await fixture();
  await withTx(db, (tx) => add(tx, "old"));
  await withReadTx(db, (tx) => tx.values(sql`SELECT 1`));
  const staged = join(directory, "staged.db");
  await table(staged, "DELETE");
  // Restoration renames a self-contained file into place, then removes the old sidecar files.
  renameSync(staged, path);
  for (const suffix of ["-wal", "-shm"]) rmSync(path + suffix, { force: true });
  await withTx(db, (tx) => add(tx, "new"));
  const read = await withReadTx(db, (tx) => tx.values(sql`SELECT name FROM item`));
  expect(read.map((row) => row[0])).toEqual(["new"]);
  const { db: other, close } = await openDb(`file:${path}`);
  expect(await names(other)).toEqual(["new"]);
  close();
});
