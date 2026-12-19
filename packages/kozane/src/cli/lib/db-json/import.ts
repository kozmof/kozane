/** Replacing a workspace database's rows with a JSON dump. */
import { openServiceDb as openDb } from "../../../lib/server/service-database.js";
import type { TableName } from "./format.js";
import { prepareManagedDbJsonImport, type ManagedDbJsonImportResult } from "./managed-import.js";

export type ImportDbJsonOptions = {
  /**
   * Accept taskspaces stored with absolute paths. The server reads and writes files in a
   * taskspace's directory, so an export from elsewhere could otherwise expose any directory
   * on this machine to the board.
   */
  allowAbsolutePaths?: boolean;
  /** Compose repair with enrolled imports. Legacy CLI imports retain separate repair. */
  repair?: "inventories";
};

export async function importDbJson(
  dbUrl: string,
  input: unknown,
  options: ImportDbJsonOptions = {},
): Promise<Record<TableName, number>> {
  return { ...(await importDbJsonWithResult(dbUrl, input, options)).counts };
}

export async function importDbJsonWithResult(
  dbUrl: string,
  input: unknown,
  options: ImportDbJsonOptions = {},
): Promise<ManagedDbJsonImportResult> {
  const execute = prepareManagedDbJsonImport(input, options);
  const { db, close } = await openDb(dbUrl);

  try {
    return await execute(db);
  } finally {
    close();
  }
}
