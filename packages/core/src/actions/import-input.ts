/** Project decoded export rows into the version 3 shared import envelope. */
import { ValidationError } from "../errors.js";
import { INPUT_MAX_NODES, prepareInput } from "../services/prepare-input.js";
import { actionContractsV3, type ActionInputsV3 } from "./contracts-v3.js";
import { prepareActionInputForContracts } from "./invocation.js";
import { effectAssetNames } from "./asset-manifest.js";
import { validateSharedImportTables, type SharedImportCell } from "./import-shared.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";

function record(input: unknown): asserts input is Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new ValidationError("Shared import preparation requires plain records");
}
function field(input: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(input, name);
  if (!descriptor) return undefined;
  if (!descriptor.enumerable || !("value" in descriptor))
    throw new ValidationError("Shared import preparation requires plain data fields");
  return descriptor.value;
}

/** Read only shared tables and their SQL columns. Local tables and extra row fields are not copied. */
export function prepareSharedImportInput(source: unknown): ActionInputsV3["system.import"] {
  record(source);
  const tables: Record<string, Record<string, SharedImportCell>[]> = {};
  // Bound projection itself before making the final JSON-compatible copy.
  let nodes = 4;
  const charge = () => {
    if (++nodes > INPUT_MAX_NODES)
      throw new ValidationError("Shared import input exceeds action limits");
  };
  for (const table of sharedRecoveryPlan.loadOrder) {
    charge();
    const input = field(source, table.name);
    if (!Array.isArray(input))
      throw new ValidationError(`Missing shared import table: ${table.name}`);
    const length: unknown = Object.getOwnPropertyDescriptor(input, "length")?.value;
    if (
      typeof length !== "number" ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > INPUT_MAX_NODES - nodes
    )
      throw new ValidationError("Shared import input exceeds action limits");
    const rows: Record<string, SharedImportCell>[] = [];
    for (let index = 0; index < length; index++) {
      charge();
      const original = field(input, String(index));
      record(original);
      const row: Record<string, SharedImportCell> = {};
      for (const column of table.columns) {
        const value = field(original, column);
        if (
          value === undefined &&
          table.name === "card" &&
          (column === "created_at" || column === "updated_at")
        )
          continue;
        if (
          value !== null &&
          typeof value !== "string" &&
          typeof value !== "number" &&
          typeof value !== "boolean"
        )
          throw new ValidationError(`Invalid shared import field: ${table.name}.${column}`);
        charge();
        row[column] = value;
      }
      rows.push(row);
    }
    tables[table.name] = rows;
  }
  const prepared = prepareInput({ args: {}, body: { tables } });
  validateSharedImportTables(prepared.body.tables);
  for (const rows of Object.values(prepared.body.tables)) {
    for (const row of rows) Object.freeze(row);
    Object.freeze(rows);
  }
  Object.freeze(prepared.body.tables);
  Object.freeze(prepared.body);
  Object.freeze(prepared.args);
  return Object.freeze(prepared);
}

/** Incoming input requirements only. Captured before-images add replaced-row requirements. */
export function sharedImportAssetNames(input: unknown): readonly string[] {
  const prepared = prepareActionInputForContracts("system.import", input, actionContractsV3);
  return effectAssetNames([prepared], []);
}
