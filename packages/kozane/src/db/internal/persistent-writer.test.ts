/** The change mark that lets one kept connection reuse verified state. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { expect, it, onTestFinished } from "vitest";
import {
  createDatabaseAdapter,
  withTx,
  type DB,
  type DatabaseHandle,
  type PersistentWriter,
  type Tx,
} from "../../../../core/src/database.js";
import {
  keepCommitted,
  persistentWriter,
  recallCommitted,
  rememberCommitted,
} from "../../../../core/src/persistent-writer.js";
import { openDb } from "../client.js";

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "kozane-writer-"));
  const url = `file:${join(directory, "test.db")}`;
  const writer = await openDb(url);
  const other = await openDb(url);
  onTestFinished(() => {
    writer.close();
    other.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await other.db.run(sql`CREATE TABLE item(name TEXT)`);
  const db = writer.db as unknown as DB;
  const observe = () =>
    withTx(db, async (tx) => {
      const { connection, mark } = persistentWriter(tx)!;
      const [data, changes, schema] = mark.split(":").map(Number);
      return { connection, data, changes, schema };
    });
  return { db, other: other.db, observe };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const insert = (tx: Pick<Tx, "run">) => tx.run(sql`INSERT INTO item VALUES('a'),('b')`);

it.each([
  ["nothing", async () => {}, []],
  ["its own commit", (f: Fixture) => withTx(f.db, insert), ["changes"]],
  ["a commit from another connection", (f: Fixture) => insert(f.other), ["data"]],
  [
    "a schema change from another connection",
    (f: Fixture) => f.other.run(sql`CREATE TABLE extra(a)`),
    ["data", "schema"],
  ],
  [
    "its own schema change",
    (f: Fixture) => withTx(f.db, (tx) => tx.run(sql`CREATE TABLE extra(a)`)),
    ["schema"],
  ],
] as [string, (f: Fixture) => Promise<unknown>, string[]][])(
  "moves the mark after %s",
  async (_name, change, moved) => {
    const f = await fixture();
    const before = await f.observe();
    await change(f);
    const after = await f.observe();
    expect(after.connection).toBe(before.connection);
    for (const part of moved) expect(after[part as "data"], part).not.toBe(before[part as "data"]);
    for (const part of ["data", "changes", "schema"].filter((name) => !moved.includes(name)))
      expect(after[part as "data"], part).toBe(before[part as "data"]);
  },
);

it("offers another connection after a rollback and runs callbacks only after a commit", async () => {
  const f = await fixture();
  const before = await f.observe();
  const calls: string[] = [];
  await expect(
    withTx(f.db, async (tx) => {
      persistentWriter(tx)!.afterCommit(() => calls.push("rolled back"));
      throw new Error("stop");
    }),
  ).rejects.toThrow("stop");
  expect(calls).toEqual([]);
  expect((await f.observe()).connection).not.toBe(before.connection);
  await withTx(f.db, async (tx) => {
    persistentWriter(tx)!.afterCommit(() => calls.push("committed"));
    await insert(tx);
    expect(calls).toEqual([]);
  });
  expect(calls).toEqual(["committed"]);
});

it("offers no writer by default and refuses an incomplete one", async () => {
  const f = await fixture();
  const adapter = (writer?: unknown) =>
    createDatabaseAdapter(new Proxy(f.db as DatabaseHandle, {}), {
      write: (operation) => withTx(f.db, (tx) => operation(tx, writer as PersistentWriter)),
      read: (operation) => withTx(f.db, (tx) => operation(tx)),
    });
  await withTx(adapter(), async (tx) => expect(persistentWriter(tx)).toBeUndefined());
  for (const writer of [{}, { connection: {} }, { connection: null, afterCommit: () => {} }])
    await expect(withTx(adapter(writer), async () => {})).rejects.toThrow("persistent writer");
});

const key = {};
/** Remember a value, run one write, and return what the next transaction can recall. */
async function recalled(f: Fixture, change: (tx: Tx) => Promise<unknown>) {
  await withTx(f.db, (tx) => rememberCommitted(tx, key, () => "value"));
  await withTx(f.db, change);
  return withTx(f.db, (tx) => recallCommitted<string>(tx, key));
}

it("recalls a value only while nothing else is written", async () => {
  const f = await fixture();
  expect(await recalled(f, async () => {})).toBe("value");
  expect(await recalled(f, insert)).toBeUndefined();
  await insert(f.other);
  expect(await withTx(f.db, (tx) => recallCommitted(tx, key))).toBeUndefined();
  await withTx(f.db, async (tx) => {
    await rememberCommitted(tx, key, () => "value");
    // The value belongs to this transaction until it commits.
    expect(await recallCommitted(tx, key)).toBeUndefined();
  });
  await withTx(f.db, async (tx) => {
    await insert(tx);
    expect(await recallCommitted(tx, key)).toBeUndefined();
  });
});

it("ignores a value when a write follows or interrupts its read", async () => {
  const f = await fixture();
  for (const remember of [
    async (tx: Tx) => {
      await rememberCommitted(tx, key, () => "value");
      await insert(tx);
    },
    (tx: Tx) =>
      rememberCommitted(tx, key, async () => {
        await insert(tx);
        return "value";
      }),
  ]) {
    await withTx(f.db, remember);
    expect(await withTx(f.db, (tx) => recallCommitted(tx, key))).toBeUndefined();
  }
});

it("keeps a value only when the declared rows are the whole change", async () => {
  const f = await fixture();
  const keep = (rows: number) => async (tx: Tx) => {
    await insert(tx);
    await keepCommitted(tx, rows);
  };
  expect(await recalled(f, keep(2))).toBe("value");
  for (const rows of [0, 1, 3]) expect(await recalled(f, keep(rows))).toBeUndefined();
  expect(
    await recalled(f, async (tx) => {
      await keep(2)(tx);
      await insert(tx);
    }),
  ).toBeUndefined();
  expect(
    await recalled(f, async (tx) => {
      await tx.run(sql`CREATE TABLE extra(a)`);
      await keep(2)(tx);
    }),
  ).toBeUndefined();
  // A value that was already out of date stays unusable.
  await withTx(f.db, (tx) => rememberCommitted(tx, key, () => "value"));
  await withTx(f.db, insert);
  await withTx(f.db, keep(2));
  expect(await withTx(f.db, (tx) => recallCommitted(tx, key))).toBeUndefined();
});
