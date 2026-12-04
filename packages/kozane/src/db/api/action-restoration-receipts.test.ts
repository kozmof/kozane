import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { captureApplicationRows } from "../../test-utils/action-capture.js";
import {
  fixture,
  createDatabase,
  localEvidence,
  exactState,
  protectedChanges,
  emptyMarker,
} from "../../test-utils/action-restoration-fixture.js";

const boundaries = [
  ["deletion", "AFTER DELETE ON card", "(SELECT mode FROM capture_context)='restore'"],
  ["loading", "AFTER INSERT ON card", "(SELECT mode FROM capture_context)='restore'"],
  ["selection", "AFTER INSERT ON capture_selection", "1"],
  [
    "marker cleanup",
    "AFTER UPDATE OF mode ON capture_context",
    "NEW.mode='record' AND OLD.mode='restore'",
  ],
] as const;
for (const [boundary, event, condition] of boundaries) {
  it.each(protectedChanges)(
    `rolls back ${boundary} changes to %s and permits a clean retry`,
    async (_name, mutation) => {
      const f = await fixture();
      await f.capture.restore(createDatabase, ["inventory"]);
      await localEvidence(f.db);
      await f.db.run(
        sql.raw(
          `CREATE TRIGGER restore_receipt_change ${event} WHEN ${condition} BEGIN ${mutation}; END`,
        ),
      );
      const before = await exactState(f.db);
      await expect(f.capture.restore(createDatabase, ["inventory"])).rejects.toThrow(
        "Restoration changed protected history or local metadata",
      );
      expect(await exactState(f.db)).toEqual(before);
      await f.db.run(sql`DROP TRIGGER restore_receipt_change`);
      await f.capture.restore(createDatabase, []);
      expect(await captureApplicationRows(f.db)).toEqual(f.capture.baseline);
      expect(await f.capture.marker()).toEqual(emptyMarker);
      await f.capture.verify();
    },
  );
}
