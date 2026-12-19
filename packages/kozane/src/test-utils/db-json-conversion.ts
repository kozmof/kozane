/** Exercise retained unenrolled conversion primitives without opening a shipping service connection. */
import { openDb } from "../db/client.js";
import { prepareManagedDbJsonImport } from "../cli/lib/db-json/managed-import.js";
import type { ImportDbJsonOptions } from "../cli/lib/db-json/import.js";

export async function importFixtureDbJson(
  url: string,
  input: unknown,
  options: ImportDbJsonOptions = {},
) {
  const execute = prepareManagedDbJsonImport(input, options);
  const opened = await openDb(url);
  try {
    return { ...(await execute(opened.db)).counts };
  } finally {
    opened.close();
  }
}
