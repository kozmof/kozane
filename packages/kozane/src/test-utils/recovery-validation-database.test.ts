import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createNativeValidationDatabaseFactory } from "./native-validation-factory.js";
import { afterAll, expect, it, onTestFinished } from "vitest";
import { sql } from "drizzle-orm";
import { migrations } from "@kozane/core/migrations";
import { withTx } from "@kozane/core/database";
import { createRecoveryValidationFactory } from "./recovery-validation-database.js";
import { createTestWorkspace } from "./workspace.js";
import { recoveryWorkspace } from "./recovery-workspace.js";
import { createTestDB } from "./db.js";

const create = createRecoveryValidationFactory();
const root = mkdtempSync(join(tmpdir(), "kozane-worker-validation-template-"));
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
for (const { kind, create: open } of [
  { kind: "suite", create },
  { kind: "subprocess", create: createNativeValidationDatabaseFactory(root) },
]) {
  it(`${kind} creates isolated canonical databases without carrying application writes into later copies`, async () => {
    const first = await open(),
      second = await open();
    onTestFinished(() => first.close());
    onTestFinished(() => second.close());
    const schema = async (db: typeof first.db) =>
      (await db.values(sql`SELECT type,name,sql FROM sqlite_schema ORDER BY type,name`)).map(
        (row) => Array.from(row),
      );
    expect(await schema(first.db)).toEqual(await schema(second.db));
    const records = await second.db.values(
      sql`SELECT hash,CAST(created_at AS TEXT) FROM __drizzle_migrations ORDER BY created_at`,
    );
    expect(records.map((row) => Array.from(row))).toEqual(
      migrations.map((record) => [record.hash, String(record.when)]),
    );
    await withTx(first.db, async (tx) => {
      await tx.run(sql`INSERT INTO namespace VALUES('first','Private',1)`);
    });
    expect(await second.db.values(sql`SELECT * FROM namespace`)).toEqual([]);
    first.close();
    const third = await open();
    onTestFinished(() => third.close());
    expect(await third.db.values(sql`SELECT * FROM namespace`)).toEqual([]);
    expect(await schema(third.db)).toEqual(await schema(second.db));
  });

  it(`${kind} preserves required connection flags and timestamp admission in every copy`, async () => {
    const opened = await open();
    onTestFinished(opened.close);
    for (const pragma of ["foreign_keys", "recursive_triggers"])
      expect(Number((await opened.db.values(sql.raw(`PRAGMA ${pragma}`)))[0][0])).toBe(1);
    await opened.db.run(sql`INSERT INTO namespace VALUES('n','Namespace',1)`);
    await opened.db.run(
      sql`INSERT INTO partition(id,namespace_id,name) VALUES('p','n','Partition')`,
    );
    await opened.db.run(sql`INSERT INTO layer(id,namespace_id,name) VALUES('l','n','Layer')`);
    await expect(
      opened.db.run(
        sql`INSERT INTO card(id,partition_id,layer_id,content) VALUES('c','p','l','Invalid timestamps')`,
      ),
    ).rejects.toThrow();
    expect(await opened.db.values(sql`SELECT * FROM card`)).toEqual([]);
  });
}

it("removes the workspace after the database finalizer has removed its file", async () => {
  onTestFinished(() => {
    expect(existsSync(directory)).toBe(false);
  });
  const directory = createTestWorkspace("kozane-finalization-");
  const path = join(directory, "db.sqlite");
  onTestFinished(() => {
    expect(existsSync(directory)).toBe(true);
    expect(existsSync(path)).toBe(false);
  });
  await createTestDB(path);
  expect(existsSync(path)).toBe(true);
});

let preparations = 0;
const restore = recoveryWorkspace("kozane-restore-fixture-", async (directory, db) => {
  preparations++;
  await db.run(sql`INSERT INTO namespace VALUES('source','Saved',1)`);
  mkdirSync(join(directory, ".kozane"));
  writeFileSync(join(directory, ".kozane", "checkpoint"), "saved");
  return { manifest: { entries: ["saved"] } };
});
it("isolates database rows, saved files and nested payloads across recovery workspaces", async () => {
  const first = await restore();
  await first.db.run(sql`UPDATE namespace SET name = 'Changed'`);
  writeFileSync(join(first.root, ".kozane", "checkpoint"), "changed");
  first.manifest.entries.length = 0;
  const next = await restore();
  expect(preparations).toBe(1);
  expect(next.root).not.toBe(first.root);
  expect((await next.db.values(sql`SELECT name FROM namespace`)).map((row) => row[0])).toEqual([
    "Saved",
  ]);
  expect(readFileSync(join(next.root, ".kozane", "checkpoint"), "utf8")).toBe("saved");
  expect(next.manifest.entries).toEqual(["saved"]);
});
