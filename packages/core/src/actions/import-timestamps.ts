import { ValidationError } from "../errors.js";
import { actionBindingPath, type ActionBindings } from "./bindings.js";

export interface ImportedCardTimestamps {
  readonly id: string;
  readonly created_at?: number;
  readonly updated_at?: number;
}

/**
 * One clock for the whole import. A binding per card would exceed the binding limits for a large
 * backup whose cards have no creation time.
 */
const importClockPath = actionBindingPath("clock", "card", "import");

/** Resolve import defaults separately from the original envelope. Never use this for exact restoration. */
export function resolveImportedCardTimestamps(
  card: ImportedCardTimestamps,
  bindings: ActionBindings,
): { created_at: number; updated_at: number } {
  if (
    !card ||
    typeof card !== "object" ||
    Array.isArray(card) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(card))
  )
    throw new ValidationError("Imported card timestamps require a plain record");
  const field = (name: keyof ImportedCardTimestamps): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(card, name);
    if (!descriptor) return undefined;
    if (!("value" in descriptor) || !descriptor.enumerable)
      throw new ValidationError("Imported card timestamps require plain data fields");
    return descriptor.value;
  };
  const id = field("id"),
    created = field("created_at"),
    updated = field("updated_at");
  if (!id || typeof id !== "string") throw new ValidationError("Imported card requires an ID");
  const timestamp = (value: unknown, column: "created_at" | "updated_at") => {
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isSafeInteger(value))
      throw new ValidationError(`Invalid imported card ${id}.${column}`);
    return value;
  };
  const suppliedCreated = timestamp(created, "created_at"),
    suppliedUpdated = timestamp(updated, "updated_at");
  const created_at =
    suppliedCreated === undefined || suppliedCreated === 0
      ? bindings.clock(importClockPath)
      : suppliedCreated;
  if (created_at === 0)
    throw new ValidationError(`Imported card ${id} requires a nonzero timestamp`);
  const updated_at =
    suppliedUpdated === undefined || suppliedUpdated === 0 ? created_at : suppliedUpdated;
  return { created_at, updated_at };
}
