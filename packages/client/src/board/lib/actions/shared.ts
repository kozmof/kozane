import type { GlueRel } from "@kozane/core";
import { readArray, readFiniteNumber, readString } from "../response.js";

/** Optimistic-update helpers shared by the board's action modules. */

/**
 * Restore removed rows unless they already reappeared. Append them because canvas stacking
 * follows layer and zIndex rather than array position.
 */
export function reinsert<T extends { id: string }>(current: T[], removed: T[]): T[] {
  const present = new Set(current.map(({ id }) => id));
  return [...current, ...removed.filter(({ id }) => !present.has(id))];
}

export function reinsertGlueRels(current: GlueRel[], removed: GlueRel[]): GlueRel[] {
  const present = new Set(current.map(({ cardId }) => cardId));
  return [...current, ...removed.filter(({ cardId }) => !present.has(cardId))];
}

/**
 * Read the stacking lookup returned by a layer move. If absent or invalid, preserve existing
 * card zIndex values.
 */
export function readStacking(parsed: unknown): Map<string, number> {
  const stacking = readArray(parsed, "stacking");
  if (!stacking) return new Map();
  return new Map(
    stacking.flatMap((entry) => {
      const cardId = readString(entry, "cardId");
      const zIndex = readFiniteNumber(entry, "zIndex");
      return cardId !== undefined && zIndex !== undefined ? [[cardId, zIndex] as const] : [];
    }),
  );
}
