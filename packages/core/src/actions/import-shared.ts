/** Internal shared-row import machinery. Registry and CLI routing remain separate. */
import { sql } from "drizzle-orm";
import type { Tx } from "../database.js";
import { chunked } from "../constants/limits.js";
import { ValidationError } from "../errors.js";
import { prepareInput } from "../services/prepare-input.js";
import { IMPORT_INPUT_LIMITS } from "./input-limits.js";
import { requireActionAllocations } from "./allocations.js";
import type { ActionBindings } from "./bindings.js";
import { resolveImportedCardTimestamps, type ImportedCardTimestamps } from "./import-timestamps.js";
import { withActionService } from "./service-frame.js";
import { sharedRecoveryPlan } from "./shared-recovery.js";

type Cell = string | number | null;
type Row = Record<string, Cell>;
export type SharedImportCell = Cell | boolean;
export type SharedImportTables = Readonly<
  Record<string, readonly Readonly<Record<string, SharedImportCell>>[]>
>;
const plan = sharedRecoveryPlan;
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function prepareTables(input: unknown): Map<string, Row[]> {
  const copied = prepareInput(input, IMPORT_INPUT_LIMITS);
  if (
    !object(copied) ||
    Object.keys(copied).length !== plan.loadOrder.length ||
    plan.loadOrder.some(({ name }) => !Object.hasOwn(copied, name))
  )
    throw new ValidationError("Import requires a complete shared table map");
  const tables = new Map<string, Row[]>();
  for (const table of plan.loadOrder) {
    const inputRows = copied[table.name];
    if (!Array.isArray(inputRows))
      throw new ValidationError(`Import requires rows for ${table.name}`);
    const keys = new Set<string>();
    const rows = inputRows.map((inputRow: unknown) => {
      if (!object(inputRow)) throw new ValidationError(`Invalid import row in ${table.name}`);
      if (
        Object.keys(inputRow).some((column) => !table.columns.includes(column)) ||
        table.columns.some(
          (column) =>
            !Object.hasOwn(inputRow, column) &&
            !(table.name === "card" && (column === "created_at" || column === "updated_at")),
        )
      )
        throw new ValidationError(`Import requires explicit columns for ${table.name}`);
      const row: Row = {};
      for (const [column, value] of Object.entries(inputRow)) {
        if (
          table.name === "card" &&
          (column === "created_at" || column === "updated_at") &&
          (typeof value !== "number" || !Number.isSafeInteger(value))
        )
          throw new ValidationError(`Invalid imported card timestamp: ${column}`);
        if (
          value !== null &&
          typeof value !== "string" &&
          typeof value !== "number" &&
          typeof value !== "boolean"
        )
          throw new ValidationError(`Invalid import value for ${table.name}.${column}`);
        if (
          (typeof value === "number" &&
            (!Number.isFinite(value) ||
              (Number.isInteger(value) && !Number.isSafeInteger(value)))) ||
          (typeof value === "string" && !value.isWellFormed())
        )
          throw new ValidationError(`Unsupported import value for ${table.name}.${column}`);
        row[column] = typeof value === "boolean" ? Number(value) : value;
      }
      const identity = table.primaryKey.map((column) => {
        const value = row[column];
        if (typeof value !== "string" || !value.length)
          throw new ValidationError(`Import requires a string key for ${table.name}.${column}`);
        return value;
      });
      const key = JSON.stringify(identity);
      if (keys.has(key)) throw new ValidationError(`Duplicate import key in ${table.name}`);
      keys.add(key);
      return row;
    });
    tables.set(table.name, rows);
  }
  return tables;
}

/** Validate an owned copy without SQL, clock allocation or changing the original envelope. */
export function validateSharedImportTables(input: unknown): void {
  prepareTables(input);
}

/** Replace only shared rows through the owning action. This is intent execution, not restoration. */
export function importSharedRowsInTx(db: Tx, bindings: ActionBindings, input: unknown) {
  return withActionService(db, async () => {
    requireActionAllocations(db, bindings);
    const tables = prepareTables(input);
    // Own the entire batch before any clock source can change another caller-owned row.
    for (const row of tables.get("card")!)
      Object.assign(
        row,
        resolveImportedCardTimestamps(row as unknown as ImportedCardTimestamps, bindings),
      );
    for (const name of plan.deleteOrder)
      await db.run(sql`DELETE FROM main.${sql.identifier(name)}`);
    for (const table of plan.loadOrder) {
      const columns = sql.join(
        table.columns.map((column) => sql.identifier(column)),
        sql`, `,
      );
      for (const batch of chunked(tables.get(table.name)!, {
        columnsPerRow: table.columns.length,
      })) {
        const rows = batch.map(
          (row) =>
            sql`(${sql.join(
              table.columns.map((column) => sql`${row[column]}`),
              sql`, `,
            )})`,
        );
        await db.run(
          sql`INSERT INTO main.${sql.identifier(table.name)} (${columns}) VALUES ${sql.join(rows, sql`, `)}`,
        );
      }
    }
    return Object.freeze(
      Object.fromEntries(plan.loadOrder.map(({ name }) => [name, tables.get(name)!.length])),
    );
  });
}
