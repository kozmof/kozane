/** Stage shared JSON imports while retaining the destination's device-local state. */
import type { DB } from "../../../db/database.js";
import {
  stageSharedImportImages,
  type StagedSharedImportImages,
} from "../../../lib/server/shared-import-images.js";
import { prepareDbJsonActionImport } from "./action-import.js";
import type { ImportDbJsonOptions } from "./import.js";
import type { TableName } from "./format.js";

export interface StagedDbJsonSharedActionImport extends StagedSharedImportImages {
  readonly localPolicy: "preserve-existing";
  readonly sharedCounts: Readonly<Partial<Record<TableName, number>>>;
  readonly ignoredLocalCounts: Readonly<Partial<Record<TableName, number>>>;
}

/** Preparation and protection only. Execute input through capture and publish its image handoff separately. */
export async function stageDbJsonSharedActionImport(options: {
  readonly db: DB;
  readonly root: string;
  readonly id: string;
  readonly input: unknown;
  readonly catalog?: unknown;
  readonly importOptions?: ImportDbJsonOptions;
}): Promise<StagedDbJsonSharedActionImport> {
  const { db, root, id, input, catalog, importOptions } = options;
  const prepared = prepareDbJsonActionImport(input, importOptions);
  const sharedCounts = Object.freeze(
    Object.fromEntries(
      Object.entries(prepared.input.body.tables).map(([name, rows]) => [name, rows.length]),
    ),
  );
  const ignoredLocalCounts = Object.freeze(
    Object.fromEntries(prepared.localTables.map(({ name, rows }) => [name, rows.length])),
  );
  const staged = await stageSharedImportImages({
    db,
    root,
    id,
    tables: prepared.input.body.tables,
    catalog,
  });
  return Object.freeze({
    ...staged,
    localPolicy: "preserve-existing",
    sharedCounts,
    ignoredLocalCounts,
  });
}
