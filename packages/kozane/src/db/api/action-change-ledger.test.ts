import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { withTx, type Tx } from "../../../../core/src/database.js";
import { createChangeLedger } from "../../../../core/src/actions/change-ledger.js";
import { originHistoryWriterFixture as fixture } from "../../test-utils/action-history-writer.js";

async function ledgerCase(
  work: (tx: Tx, ledger: ReturnType<typeof createChangeLedger>) => unknown,
) {
  const { db } = await fixture();
  const complete = vi.fn(async () => {});
  await withTx(db, async (tx) => {
    const ledger = createChangeLedger();
    await ledger.start(tx);
    await work(tx, ledger);
    await ledger.verify(tx, complete);
  });
  return complete;
}
const migration = sql`UPDATE __drizzle_migrations SET id=99 WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)`;

it("skips complete reads only while every change is accounted for", async () => {
  expect(await ledgerCase(() => {})).not.toHaveBeenCalled();
  expect(
    await ledgerCase(async (tx, ledger) => {
      ledger.count();
      await tx.run(sql`UPDATE namespace SET name='Declared' WHERE id='n'`);
    }),
  ).not.toHaveBeenCalled();
});

it.each([
  ["an undeclared row", sql`UPDATE namespace SET name='Undeclared' WHERE id='n'`],
  ["an unchanged value", sql`UPDATE namespace SET name=name WHERE id='n'`],
  ["migration history", migration],
  ["a schema change", sql`DROP TRIGGER kozane_action_capture_namespace_U`],
])("reads everything again after %s", async (_name, statement) => {
  expect(await ledgerCase((tx) => tx.run(statement))).toHaveBeenCalledTimes(1);
});

it("counts foreign-key and trigger writes and refuses a declared write that never happened", async () => {
  expect(
    await ledgerCase(async (tx, ledger) => {
      // One declared delete also removes its dependent rows.
      ledger.count();
      await tx.run(sql`DELETE FROM namespace WHERE id='n'`);
    }),
  ).toHaveBeenCalledTimes(1);
  expect(await ledgerCase((_tx, ledger) => ledger.count())).toHaveBeenCalledTimes(1);
});

it("honours a forced read and keeps no verified mark after a failed one", async () => {
  const { db } = await fixture();
  await withTx(db, async (tx) => {
    const ledger = createChangeLedger(),
      complete = vi.fn(async () => {});
    await ledger.start(tx);
    await ledger.verify(tx, complete, true);
    expect(complete).toHaveBeenCalledTimes(1);
    await expect(
      ledger.verify(
        tx,
        async () => {
          throw new Error("refused");
        },
        true,
      ),
    ).rejects.toThrow("refused");
    await ledger.verify(tx, complete);
    expect(complete).toHaveBeenCalledTimes(2);
    await ledger.verify(tx, complete);
    expect(complete).toHaveBeenCalledTimes(2);
  });
});
