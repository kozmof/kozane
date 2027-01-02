import { expect, it } from "vitest";
import { createTestDB } from "../../test-utils/db.js";
import { nodeCommitRevision, withTx, withReadTx } from "../tx.js";
import { namespaceTable } from "../schema.js";
import { sql } from "drizzle-orm";

it("recovers from deferred commit failures without advancing the revision or retaining a lock", async () => {
  const db = await createTestDB();
  await db.run(
    sql`CREATE TABLE deferred_failure(namespace_id TEXT REFERENCES namespace(id) DEFERRABLE INITIALLY DEFERRED)`,
  );
  const before = nodeCommitRevision(db);
  await expect(
    withTx(db, async (tx) => {
      await tx.insert(namespaceTable).values({ id: "rolled-back", name: "Uncommitted" });
      await tx.run(sql`INSERT INTO deferred_failure VALUES('missing')`);
    }),
  ).rejects.toBeInstanceOf(Error);
  expect(nodeCommitRevision(db)).toEqual(before);
  expect(await db.select().from(namespaceTable)).toEqual([]);
  expect(await db.all(sql`SELECT * FROM deferred_failure`)).toEqual([]);
  await withTx(db, (tx) =>
    tx.insert(namespaceTable).values({ id: "committed", name: "Committed" }),
  );
  expect(nodeCommitRevision(db).revision).toBe(before.revision + 1);
  expect(await db.select({ id: namespaceTable.id }).from(namespaceTable)).toEqual([
    { id: "committed" },
  ]);
});
it("keeps the revision after a commit that changed nothing", async () => {
  const db = await createTestDB();
  const before = nodeCommitRevision(db);
  await withTx(db, (tx) => tx.select().from(namespaceTable));
  await withTx(db, (tx) => tx.run(sql`UPDATE namespace SET name='x' WHERE 0`));
  expect(nodeCommitRevision(db)).toEqual(before);
  await withTx(db, (tx) => tx.run(sql`CREATE TABLE extra(a)`));
  expect(nodeCommitRevision(db).revision).toBe(before.revision + 1);
});
it("advances once per outer commit and for standalone writes, preserving read/rollback stamps", async () => {
  const db = await createTestDB();
  const initial = nodeCommitRevision(db);
  await withReadTx(db, (tx) => tx.select().from(namespaceTable));
  expect(nodeCommitRevision(db)).toEqual(initial);
  await withTx(db, async (tx) => {
    await tx.insert(namespaceTable).values({ name: "one" });
    await tx.insert(namespaceTable).values({ name: "two" });
  });
  expect(nodeCommitRevision(db).revision).toBe(initial.revision + 1);
  const committed = nodeCommitRevision(db);
  await expect(
    withTx(db, async (tx) => {
      await tx.insert(namespaceTable).values({ name: "rollback" });
      throw new Error("rollback");
    }),
  ).rejects.toThrow("rollback");
  expect(nodeCommitRevision(db)).toEqual(committed);
  await db.insert(namespaceTable).values({ name: "standalone" });
  expect(nodeCommitRevision(db).revision).toBe(committed.revision + 1);
});

import { createServiceContext } from "../../services/context.js";
import { create as createManagedNamespace } from "../../services/namespaces.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import { cardTable, layerTable, partitionTable } from "../schema.js";

it("counts namespace initialization and composed service writes once per outer commit", async () => {
  const db = await createTestDB();
  const context = createServiceContext();
  const history = bindCapturedServiceFixture(db);
  await history.initialize();
  const before = nodeCommitRevision(db).revision;
  const namespace = await createManagedNamespace(db, context, { name: "Initialized" });
  expect(nodeCommitRevision(db).revision).toBe(before + 1);
  expect(await db.select().from(layerTable)).toHaveLength(1);
  const [partition] = await db.select().from(partitionTable);
  const created = await history.compose(context, {}, async (actions) => {
    const one = await actions.dispatch(["one"], "cards.create", {
      args: { namespaceId: namespace.id },
      body: { partitionId: partition.id, content: "One" },
    });
    const two = await actions.dispatch(["two"], "cards.create", {
      args: { namespaceId: namespace.id },
      body: { partitionId: partition.id, content: "Two" },
    });
    expect(nodeCommitRevision(db).revision).toBe(before + 1);
    return [one, two];
  });
  expect(created.result).toHaveLength(2);
  expect(await db.select().from(cardTable)).toHaveLength(2);
  expect(nodeCommitRevision(db).revision).toBe(before + 2);
  expect(history.groups).toHaveLength(2);
  await history.verify();
});
it("keeps the revision unchanged when a composed service write rolls back", async () => {
  const db = await createTestDB();
  const context = createServiceContext();
  const history = bindCapturedServiceFixture(db);
  const namespace = await createManagedNamespace(db, context, { name: "Rollback" });
  const [partition] = await db.select().from(partitionTable);
  const before = nodeCommitRevision(db);
  await expect(
    history.compose(context, {}, async (actions) => {
      await actions.dispatch(["one"], "cards.create", {
        args: { namespaceId: namespace.id },
        body: { partitionId: partition.id, content: "Uncommitted" },
      });
      await actions.dispatch(["refused"], "cards.create", {
        args: { namespaceId: namespace.id },
        body: { partitionId: "missing", content: "Refused" },
      });
    }),
  ).rejects.toThrow("Partition not found in namespace");
  expect(nodeCommitRevision(db)).toEqual(before);
  expect(await db.select().from(cardTable)).toEqual([]);
  expect(history.groups).toHaveLength(1);
  await history.verify();
});

it("counts a captured namespace root once after enrollment", async () => {
  const db = await createTestDB(),
    capture = bindCapturedServiceFixture(db);
  await capture.initialize();
  const before = nodeCommitRevision(db).revision;
  await createManagedNamespace(db, createServiceContext(), { name: "Captured" });
  expect(nodeCommitRevision(db).revision).toBe(before + 1);
  expect(capture.groups).toHaveLength(1);
  await capture.verify();
});
