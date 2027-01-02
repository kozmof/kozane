import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { sql } from "drizzle-orm";
import { expect, it, onTestFinished } from "vitest";
import { openDb } from "../../db/client.js";
import { withTx } from "../../db/tx.js";
import { databaseSignature } from "./file-signature.js";
import { readLiveDatabaseFile } from "./live-database-file.js";
import { workspaceChangeToken } from "./workspace-change-token.js";

function directory() {
  const path = mkdtempSync(join(tmpdir(), "kozane-live-file-"));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
const require = createRequire(import.meta.url);
const driver = createRequire(require.resolve("@libsql/client")).resolve("libsql");
/** Run one statement in another process and close its connection completely, as the CLI does. */
function otherProcess(path: string, statement: string): string {
  const script = `const D=require(process.argv[1]);const d=new D(process.argv[2]);
    if(/^SELECT/.test(process.argv[3]))console.log(d.prepare(process.argv[3]).all().map(r=>r.name).join());
    else d.exec(process.argv[3]);d.close()`;
  return execFileSync(process.execPath, ["-e", script, driver, path, statement], {
    encoding: "utf8",
    timeout: 30_000,
    killSignal: "SIGKILL",
  }).trim();
}

it("keeps server commits visible after a change check and a write from another process", async () => {
  const path = join(directory(), "test.db");
  const url = `file:${path}`;
  const setup = createClient({ url });
  await setup.executeMultiple("PRAGMA journal_mode=WAL; CREATE TABLE item(name TEXT)");
  setup.close();
  const { db, close } = await openDb(url);
  onTestFinished(close);
  const add = (name: string) => withTx(db, (tx) => tx.run(sql`INSERT INTO item VALUES(${name})`));
  await add("first");
  for (const name of ["second", "third"]) {
    workspaceChangeToken(db, url);
    databaseSignature(url);
    otherProcess(path, `INSERT INTO item VALUES('cli ${name}')`);
    expect(existsSync(`${path}-wal`)).toBe(true);
    await add(name);
  }
  expect(otherProcess(path, "SELECT name FROM item ORDER BY rowid")).toBe(
    "first,cli second,second,cli third,third",
  );
});
it("reads a replaced file and reports a missing one", () => {
  const root = directory();
  const path = join(root, "file");
  expect(readLiveDatabaseFile(path, 4)).toBeNull();
  writeFileSync(path, "first");
  expect(readLiveDatabaseFile(path, 4)?.toString()).toBe("firs");
  writeFileSync(path, "changed");
  expect(readLiveDatabaseFile(path, 20)?.toString()).toBe("changed");
  writeFileSync(join(root, "next"), "second");
  renameSync(join(root, "next"), path);
  expect(readLiveDatabaseFile(path, 4)?.toString()).toBe("seco");
  rmSync(path);
  expect(readLiveDatabaseFile(path, 4)).toBeNull();
});
