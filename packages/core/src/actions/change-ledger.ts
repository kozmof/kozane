/** Prove from SQLite's own counters that a write transaction changed nothing unaccounted for. */
import { sql } from "drizzle-orm";
import type { Tx } from "../database.js";

/** Each captured change writes its shared row, one buffered effect and the effect counter. */
const CHANGES_PER_EFFECT = 3n;

interface ChangeMark {
  readonly schema: string;
  readonly changes: bigint;
  readonly effects: bigint;
}
const integer = (value: unknown): value is string =>
  typeof value === "string" && /^(?:0|[1-9][0-9]*)$/.test(value);

/**
 * total_changes() counts every row written by this connection, including trigger and
 * foreign-key writes. schema_version moves on every schema change. The owning transaction
 * excludes other writers, so equal marks mean equal contents.
 */
async function readMark(tx: Tx): Promise<ChangeMark | null> {
  const rows = await tx.values(sql`SELECT CAST(total_changes() AS TEXT),
    (SELECT CAST(schema_version AS TEXT) FROM pragma_schema_version),
    CAST(coalesce((SELECT next_ord FROM main.kozane_action_capture_context WHERE singleton=1),0) AS TEXT)`);
  const [changes, schema, effects] = Array.from(rows[0] ?? []) as unknown[];
  return integer(changes) && integer(schema) && integer(effects)
    ? { changes: BigInt(changes), schema, effects: BigInt(effects) }
    : null;
}

/**
 * Tracks one capture attempt. A mismatch is not a failure. It only means the caller must
 * read the protected rows again. Ignored or suppressed writes can leave slack in the count,
 * so callers must still complete one unconditional read before publishing.
 */
export function createChangeLedger() {
  let verified: ChangeMark | null = null;
  let expected = 0n;
  return Object.freeze({
    /** Mark the state that the caller is about to read and retain as its expectation. */
    async start(tx: Tx): Promise<void> {
      verified = await readMark(tx);
      expected = 0n;
    },
    /** Declare one row written by the capture owner itself. */
    count() {
      expected++;
    },
    /** Run the complete verification unless every change since the last one is accounted for. */
    async verify(tx: Tx, complete: () => Promise<void>, force = false): Promise<void> {
      // Observe before reading so a later write can never be attributed to this mark.
      const mark = await readMark(tx);
      if (
        !force &&
        mark &&
        verified &&
        mark.schema === verified.schema &&
        mark.effects >= verified.effects &&
        mark.changes - verified.changes ===
          expected + CHANGES_PER_EFFECT * (mark.effects - verified.effects)
      )
        return;
      verified = null;
      await complete();
      verified = mark;
      expected = 0n;
    },
  });
}
