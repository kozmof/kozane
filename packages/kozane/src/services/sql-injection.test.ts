import { createClient } from "@libsql/client";
import { expect, it, onTestFinished } from "vitest";
import {
  captureRowSql,
  decodeCapturedRow,
  installationInsert,
  installationInsertBatches,
} from "../../../core/src/actions/sql-codec.js";
import type { TaggedRow } from "../../../core/src/actions/row-codec.js";

const payloads = [
  `'); DROP TABLE sentinel; --`,
  `' OR 1=1 --`,
  `"; DELETE FROM sentinel; /*`,
  `? UNION SELECT secret FROM sentinel --`,
  `quote'"; -- /* */ 日本語\0tail`,
];

it.each(payloads)(
  "binds recovery TEXT payload %j in single and batched inserts",
  async (payload) => {
    const client = createClient({ url: ":memory:" });
    onTestFinished(() => client.close());
    await client.execute("CREATE TABLE sentinel(secret TEXT)");
    await client.execute("INSERT INTO sentinel VALUES ('retained')");
    await client.execute("CREATE TABLE restored(id TEXT PRIMARY KEY, content TEXT)");
    const row: TaggedRow = { id: ["text", "single"], content: ["text", payload] };
    const single = installationInsert("restored", row);
    expect(single.sql).not.toContain(payload);
    await client.execute({ sql: single.sql, args: [...single.args] });
    for (const batch of installationInsertBatches("restored", [
      { ...row, id: ["text", "batch-1"] },
      { ...row, id: ["text", "batch-2"] },
    ])) {
      expect(batch.sql).not.toContain(payload);
      await client.execute({ sql: batch.sql, args: [...batch.args] });
    }
    const captured = await client.execute(
      `SELECT ${captureRowSql(["id", "content"])} FROM restored`,
    );
    expect(captured.rows.map((row) => decodeCapturedRow(String(row[0])).content)).toEqual([
      ["text", payload],
      ["text", payload],
      ["text", payload],
    ]);
    expect((await client.execute("SELECT secret FROM sentinel")).rows.map((row) => row[0])).toEqual(
      ["retained"],
    );
  },
);

it("quotes SQL syntax in recovery table names, column names and capture JSON keys", async () => {
  const client = createClient({ url: ":memory:" });
  onTestFinished(() => client.close());
  await client.execute("CREATE TABLE sentinel(secret TEXT)");
  await client.execute("INSERT INTO sentinel VALUES ('retained')");
  // These literals define unusual but valid SQLite identifiers independently of the codec.
  await client.execute(`CREATE TABLE "restored""; DROP TABLE sentinel; --" (
    "value'""; DELETE FROM sentinel; --" TEXT)`);
  const table = `restored"; DROP TABLE sentinel; --`;
  const column = `value'"; DELETE FROM sentinel; --`;
  const row: TaggedRow = { [column]: ["text", "kept"] };
  const insert = installationInsert(table, row);
  await client.execute({ sql: insert.sql, args: [...insert.args] });
  const result = await client.execute(
    `SELECT ${captureRowSql([column])} FROM "restored""; DROP TABLE sentinel; --"`,
  );
  expect(decodeCapturedRow(String(result.rows[0][0]))).toEqual(row);
  expect((await client.execute("SELECT secret FROM sentinel")).rows[0][0]).toBe("retained");
});
