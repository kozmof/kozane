import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { withTx } from "../../../../core/src/database.js";
import { installActionWorkspaceRestorationInTx as install } from "../../../../core/src/actions/workspace-maintenance.js";
import { afterStatement } from "../../test-utils/workspace-maintenance-fixture.js";
import { captureApplicationRows } from "../../test-utils/action-tables.js";
import {
  fixture,
  createDatabase,
  localEvidence,
  exactState,
  protectedChanges,
  emptyMarker,
} from "../../test-utils/action-restoration-fixture.js";

const boundaries = [
  ["deletion", /^DELETE FROM (?:main\.)?["`]?card["`]?\b/i],
  ["loading", /^INSERT INTO (?:main\.)?["`]?card["`]?\s/i],
  ["selection", /^INSERT INTO action_workspace_selection/i],
  ["marker cleanup", /^UPDATE action_context SET mode='record'/i],
] as const;
for (const [boundary, pattern] of boundaries) {
  it.each(protectedChanges)(
    `rolls back ${boundary} changes to %s and permits a clean retry`,
    async (_name, mutation) => {
      const f = await fixture();
      await localEvidence(f.db);
      const request = await f.capture.prepareRestore(createDatabase, ["inventory"]);
      const before = await exactState(f.db);
      let injected = false;
      const wrapped = afterStatement(f.db, async (statement, tx) => {
        if (injected || !pattern.test(statement)) return;
        injected = true;
        await tx.run(sql.raw(mutation));
      });
      await expect(withTx(wrapped, (tx) => install(tx, request))).rejects.toThrow();
      expect(injected).toBe(true);
      expect(await exactState(f.db)).toEqual(before);
      await withTx(f.db, (tx) => install(tx, request));
      expect(await captureApplicationRows(f.db)).toEqual(f.afterInventory);
      expect(await f.capture.marker()).toEqual(emptyMarker);
      await f.capture.verify();
    },
  );
}
