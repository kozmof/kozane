import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { applyMigrations, migrations, validateDatabaseSchema } from "@kozane/core/migrations";
import { openDb, type OpenedDb } from "../../db/client.js";
import { fileDbUrl } from "../../lib/db-url.js";
import { recoveryTestTimeouts } from "../../test-utils/recovery-test-timeouts.js";

vi.setConfig(recoveryTestTimeouts);
const roots: string[] = [];
const opened: OpenedDb[] = [];
afterEach(() => {
  for (const connection of opened.splice(0)) connection.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const corpus = resolve("tests/compatibility/corpus");
const fixtures = [
  "core-0.1.0-rc1-wasm",
  "core-0.1.0-rc2-libsql",
  "core-0.1.0-rc3-wasm-boundaries",
  "core-0.1.0-rc4-libsql-boundaries",
].flatMap((cohort) => {
  const manifest = JSON.parse(readFileSync(join(corpus, cohort, "manifest.json"), "utf8"));
  return (manifest.fixtures as { file: string }[]).map(({ file }) => ({ cohort, file }));
});
const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

it.each(fixtures)(
  "migrates a copy of $cohort/$file without losing released rows",
  async ({ cohort, file }) => {
    const original = join(corpus, cohort, file);
    const retained = digest(readFileSync(original));
    const root = mkdtempSync(join(tmpdir(), "kozane-released-upgrade-"));
    roots.push(root);
    const path = join(root, "workspace.sqlite");
    copyFileSync(original, path);
    const connection = await openDb(fileDbUrl(path));
    opened.push(connection);
    const db = connection.db;
    const values = async (query: ReturnType<typeof sql>) =>
      (await db.values(query)).map((row) => Array.from(row));
    const history = () =>
      values(sql`SELECT hash,created_at FROM __drizzle_migrations ORDER BY created_at`);
    const beforeHistory = await history();
    expect(beforeHistory).toEqual(
      migrations.filter(({ idx }) => idx <= 19).map(({ hash, when }) => [hash, when]),
    );
    const tables = await values(
      sql`SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name<>'__drizzle_migrations' ORDER BY name`,
    );
    const selections = await Promise.all(
      tables.map(async ([table]) => {
        const name = String(table);
        const columns = await values(sql.raw(`PRAGMA table_info(${quote(name)})`));
        return { name, columns: columns.map((column) => String(column[1])) };
      }),
    );
    const snapshot = async (migrated: boolean) => {
      const result: Record<string, { count: number; sha256: string }> = {};
      for (const { name, columns } of selections) {
        const local = name === "taskspace" && migrated;
        const expressions = columns.flatMap((column) => {
          const field = `${local && ["path", "path_kind", "last_seen_at"].includes(column) ? "l" : "t"}.${quote(column)}`;
          return [`typeof(${field})`, `hex(${field})`];
        });
        const data = await values(
          sql.raw(
            `SELECT json_array(${expressions.join(",")}) FROM ${quote(name)} t${local ? " LEFT JOIN taskspace_local l ON l.taskspace_id=t.id" : ""}`,
          ),
        );
        result[name] = {
          count: data.length,
          sha256: digest(data.map((row) => String(row[0])).sort()),
        };
      }
      return result;
    };
    const before = await snapshot(false);
    expect((await applyMigrations(db)).appliedIds).toEqual(
      migrations.filter(({ idx }) => idx > 19).map(({ id }) => id),
    );
    expect(await snapshot(true)).toEqual(before);
    expect((await history()).slice(0, beforeHistory.length)).toEqual(beforeHistory);
    expect((await validateDatabaseSchema(db)).matches).toBe(true);
    expect(await values(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(await values(sql`PRAGMA integrity_check`)).toEqual([["ok"]]);
    expect((await applyMigrations(db)).appliedIds).toEqual([]);
    expect(digest(readFileSync(original))).toBe(retained);
  },
);
