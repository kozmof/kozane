/** Replacing a workspace database's rows with a JSON dump. */
import { openDb } from "../../../db/client.js";
import type { TableName } from "./format.js";
import { prepareDbJsonImportAction } from "./import-action.js";

export type ImportDbJsonOptions = {
  /**
   * Accept taskspaces stored with absolute paths. The server reads and writes files in a
   * taskspace's directory, so an export from elsewhere could otherwise expose any directory
   * on this machine to the board.
   */
  allowAbsolutePaths?: boolean;
};

export async function importDbJson(
  dbUrl: string,
  input: unknown,
  options: ImportDbJsonOptions = {},
): Promise<Record<TableName, number>> {
  const execute = prepareDbJsonImportAction({ input, importOptions: options });
  const { db, close } = await openDb(dbUrl);

  try {
    return { ...(await execute(db)).counts };
  } finally {
    close();
  }
}
