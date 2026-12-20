/** Exercise retained unenrolled conversion primitives without opening a shipping service connection. */
import { openDb } from "../db/client.js";
import { prepareDbJsonImportAction } from "../cli/lib/db-json/import-action.js";
import type { ImportDbJsonOptions } from "../cli/lib/db-json/import.js";

export async function importFixtureDbJson(
  url: string,
  input: unknown,
  options: ImportDbJsonOptions = {},
) {
  const execute = prepareDbJsonImportAction({ input, importOptions: options });
  const opened = await openDb(url);
  try {
    return { ...(await execute(opened.db)).counts };
  } finally {
    opened.close();
  }
}
