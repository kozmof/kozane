/** Prepare shared action input and separate local rows without opening a database. */
import {
  prepareSharedImportInput,
  sharedImportAssetNames,
  type ActionInputsV3,
} from "@kozane/core";
import { TABLES, type JsonObject, type TableName } from "./format.js";
import { parseDump } from "./parse.js";
import { validateDumpRefs, validateDumpPaths } from "./validate.js";
import type { ImportDbJsonOptions } from "./import.js";

export interface PreparedDbJsonActionImport {
  readonly contractVersion: 3;
  readonly kind: "system.import";
  readonly input: ActionInputsV3["system.import"];
  readonly requiredImages: readonly string[];
  readonly localTables: readonly {
    readonly name: TableName;
    readonly columns: readonly string[];
    readonly rows: readonly Readonly<JsonObject>[];
  }[];
  readonly counts: Readonly<Record<TableName, number>>;
}

/** Only input belongs in the shared action. Local rows require a separate host-owned write path. */
export function prepareDbJsonActionImport(
  input: unknown,
  options: ImportDbJsonOptions = {},
): PreparedDbJsonActionImport {
  const allowAbsolutePaths = options.allowAbsolutePaths === true;
  const dump = parseDump(input, { allowMissingCardTimestamps: true });
  validateDumpRefs(dump.tables);
  validateDumpPaths(dump.tables, { allowAbsolutePaths });
  const shared = prepareSharedImportInput(dump.tables);
  const localTables = TABLES.filter(({ name }) => !Object.hasOwn(shared.body.tables, name)).map(
    (table) =>
      Object.freeze({
        name: table.name,
        columns: Object.freeze([...table.columns]),
        rows: Object.freeze(
          dump.tables[table.name].map((row) =>
            Object.freeze(Object.fromEntries(table.columns.map((column) => [column, row[column]]))),
          ),
        ),
      }),
  );
  return Object.freeze({
    contractVersion: 3,
    kind: "system.import",
    input: shared,
    requiredImages: sharedImportAssetNames(shared),
    localTables: Object.freeze(localTables),
    counts: Object.freeze(
      Object.fromEntries(TABLES.map(({ name }) => [name, dump.tables[name].length])) as Record<
        TableName,
        number
      >,
    ),
  });
}
