import { expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { captureApplicationRows, openCapturePrototype } from "../../test-utils/action-capture.js";
import {
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type Tx,
  type DatabaseHandle,
} from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import * as tables from "../../../../core/src/schema.js";
import { getTaskspace, getAllTaskspaceLocalMetadata } from "../../../../core/src/api/taskspace.js";
import {
  fixture,
  createDatabase,
  localEvidence,
  exactState,
  protectedChanges,
  emptyMarker,
  imageBytes,
} from "../../test-utils/action-restoration-fixture.js";

it("refuses the live database as the restoration validator before opening a nested boundary", async () => {
  const f = await fixture();
  const before = await exactState(f.db);
  const create = vi.fn(async () => f.db);
  await expect(f.capture.restore(create, ["inventory"])).rejects.toThrow(
    "Restoration validation requires a separate database",
  );
  expect(create).toHaveBeenCalledOnce();
  expect(await exactState(f.db)).toEqual(before);
  await f.capture.restore(createDatabase, ["inventory"]);
  await f.capture.verify();
});

it("restores selected complete groups into populated rows without new effects, actions, clocks or timestamp normalization", async () => {
  const f = await fixture();
  const history = await f.history();
  await f.capture.restore(createDatabase, []);
  expect(await captureApplicationRows(f.db)).toEqual(f.capture.baseline);
  expect(await f.capture.selection()).toEqual([]);
  expect(await f.capture.marker()).toEqual(emptyMarker);
  await f.capture.verify();
  await f.capture.restore(createDatabase, ["inventory"]);
  expect(await captureApplicationRows(f.db)).toEqual(f.afterInventory);
  expect(await f.capture.selection()).toEqual(["inventory"]);
  await f.capture.restore(createDatabase, ["inventory", "namespace"]);
  expect(await captureApplicationRows(f.db)).toEqual(f.afterNamespace);
  expect(await f.capture.selection()).toEqual(["inventory", "namespace"]);
  expect(await f.history()).toEqual(history);
  expect(await f.capture.marker()).toEqual(emptyMarker);
  expect(f.allocateId).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
  expect(f.recover).not.toHaveBeenCalled();
  await expect(f.db.run(sql`DELETE FROM scope WHERE id='s'`)).rejects.toBeInstanceOf(Error);
  await f.capture.verify();
});

it("preserves current local metadata for present and absent taskspaces through shared restoration", async () => {
  const f = await fixture();
  expect(await getTaskspace({ db: f.db, taskspaceId: "t" })).toBeUndefined();
  await f.db
    .update(tables.taskspaceLocalTable)
    .set({ path: "local/changed", lastSeenAt: new Date(9000) })
    .where(eq(tables.taskspaceLocalTable.taskspaceId, "t"));
  const local = await getAllTaskspaceLocalMetadata({ db: f.db });
  await f.db.insert(tables.localFileOperationTable).values({
    id: "pending-local",
    kind: "taskspace.claim",
    version: 1,
    taskspaceId: "absent",
    namespaceId: "absent-namespace",
    path: "local/pending",
    pathKind: "workspace_relative",
    state: "pending",
    intent: "{}",
    createdAt: new Date(1000),
  });
  await f.db.insert(tables.localFileOperationTable).values({
    id: "pending-file",
    kind: "taskspace.file",
    version: 1,
    taskspaceId: "absent",
    namespaceId: "absent-namespace",
    path: "local/pending.txt",
    pathKind: "workspace_relative",
    state: "pending",
    intent: "{}",
    createdAt: new Date(1000),
  });
  await f.db.insert(tables.localFileOperationTable).values({
    id: "pending-directory",
    kind: "taskspace.directory",
    version: 1,
    taskspaceId: "absent",
    namespaceId: "absent-namespace",
    path: "local/directory",
    pathKind: "workspace_relative",
    state: "pending",
    intent: "{}",
    createdAt: new Date(1000),
  });
  await f.db.insert(tables.localFileOperationTable).values({
    id: "abandoned-local",
    kind: "taskspace.directory",
    version: 1,
    taskspaceId: "absent",
    namespaceId: "absent-namespace",
    path: "local/reviewed",
    pathKind: "workspace_relative",
    state: "abandoned",
    intent: "{}",
    error: "Original failure",
    createdAt: new Date(1000),
    abandonedAt: new Date(2000),
    abandonReason: "Reviewed evidence",
  });
  const operations = await f.db.select().from(tables.localFileOperationTable);
  await f.capture.restore(createDatabase, []);
  expect(await getTaskspace({ db: f.db, taskspaceId: "t" })).toMatchObject({
    path: "local/changed",
    lastSeenAt: new Date(9000),
  });
  expect(await getTaskspace({ db: f.db, taskspaceId: "absent" })).toBeUndefined();
  expect(await getAllTaskspaceLocalMetadata({ db: f.db })).toEqual(local);
  await f.capture.restore(createDatabase, ["inventory", "namespace"]);
  expect(await getTaskspace({ db: f.db, taskspaceId: "t" })).toBeUndefined();
  expect(await getAllTaskspaceLocalMetadata({ db: f.db })).toEqual(local);
  await f.capture.verify();
  expect(await f.db.select().from(tables.localFileOperationTable)).toEqual(operations);
});

it("records new actions after restoration against the selected state while retaining unselected origin history", async () => {
  const f = await fixture();
  const history = await f.history();
  await f.capture.restore(createDatabase, ["inventory"]);
  await f.run("rename", "namespaces.rename", {
    args: { namespaceId: "n" },
    body: { name: "After restore" },
  });
  expect(await f.capture.selection()).toEqual(["inventory", "rename"]);
  expect((await f.capture.runs()).map(({ id }) => id)).toEqual([
    "inventory",
    "namespace",
    "rename",
  ]);
  expect(await f.capture.effects("namespace")).toEqual(history.namespace.effects);
  expect((await f.capture.runs())[1]).toEqual(history.runs[1]);
  await f.capture.verify();
  await f.capture.restore(createDatabase, []);
  await f.capture.restore(createDatabase, ["inventory", "rename"]);
  expect((await f.db.select().from(tables.namespaceTable))[0].name).toBe("After restore");
  expect(await f.capture.marker()).toEqual(emptyMarker);
});

it.each([["missing"], ["inventory", "inventory"], ["namespace"], ["namespace", "inventory"]])(
  "refuses invalid history selection %j before changing application rows or markers",
  async (...selected) => {
    const f = await fixture();
    const history = await f.history();
    const createValidation = vi.fn(createDatabase);
    await expect(f.capture.restore(createValidation, selected)).rejects.toBeInstanceOf(Error);
    expect(createValidation).not.toHaveBeenCalled();
    expect(await captureApplicationRows(f.db)).toEqual(f.afterNamespace);
    expect(await f.capture.selection()).toEqual(["inventory", "namespace"]);
    expect(await f.history()).toEqual(history);
    expect(await f.capture.marker()).toEqual(emptyMarker);
  },
);

it.each([
  ["selection removal", "DELETE FROM capture_selection"],
  ["selection position", "UPDATE capture_selection SET position=position+10"],
] as const)("refuses %s after marker cleanup", async (_name, mutation) => {
  const f = await fixture();
  await f.db.run(
    sql.raw(
      `CREATE TRIGGER restore_selection_change AFTER UPDATE OF mode ON capture_context WHEN NEW.mode='record' AND OLD.mode='restore' BEGIN ${mutation}; END`,
    ),
  );
  const before = await exactState(f.db);
  await expect(f.capture.restore(createDatabase, ["inventory"])).rejects.toThrow(
    "Restoration selection changed",
  );
  expect(await exactState(f.db)).toEqual(before);
});

it("checks final rows after marker cleanup even if a trigger restores an empty context", async () => {
  const f = await fixture();
  await f.db.run(
    sql`CREATE TRIGGER restore_final_rows AFTER UPDATE OF mode ON capture_context WHEN NEW.mode='record' AND OLD.mode='restore' AND EXISTS(SELECT 1 FROM namespace WHERE name<>'Unrecorded') BEGIN UPDATE capture_context SET mode='restore'; UPDATE namespace SET name='Unrecorded'; UPDATE capture_context SET mode='record'; END`,
  );
  const before = await exactState(f.db);
  await expect(f.capture.restore(createDatabase, ["inventory"])).rejects.toThrow(
    "Installed row differs from projection",
  );
  expect(await exactState(f.db)).toEqual(before);
});

it.each([
  ...protectedChanges,
  ["guard removal", "DROP TRIGGER capture_namespace_I"],
  [
    "temporary shadow",
    "CREATE TEMP TABLE capture_context(singleton,mode,run_id,action_id,execution_ord,next_effect_ord)",
  ],
  ["shared rows", "UPDATE scope SET name='changed' WHERE id='s'"],
] as const)(
  "refuses a validation callback changing %s before deleting live rows",
  async (_name, mutation) => {
    const f = await fixture();
    await localEvidence(f.db);
    let active: Tx | undefined;
    const wrapped = createDatabaseAdapter(new Proxy(f.db, {}), {
      write: (work) =>
        withTx(f.db, async (tx) => {
          active = tx;
          try {
            return await work(tx);
          } finally {
            active = undefined;
          }
        }),
      read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    });
    const capture = await openCapturePrototype(wrapped);
    const before = await exactState(f.db);
    const validation = async () => {
      if (_name === "shared rows")
        await active!.run(sql`UPDATE capture_context SET mode='restore'`);
      await active!.run(sql.raw(mutation));
      return createDatabase();
    };
    await expect(capture.restore(validation, ["inventory"])).rejects.toThrow(
      "Capture state changed during restoration validation",
    );
    expect(await exactState(f.db)).toEqual(before);
  },
);

it.each([
  ["unsafe integer", "9007199254740993", "9007199254740994"],
  ["adjacent REAL", "1.0000000000000002", "1.0000000000000004"],
  ["storage class", "7", "X'37'"],
  ["invalid TEXT bytes", "CAST(X'ff00' AS TEXT)", "CAST(X'ff01' AS TEXT)"],
  ["blob", "X'610062'", "X'610063'"],
  ["infinity", "CAST('1e999' AS REAL)", "CAST('-1e999' AS REAL)"],
] as const)(
  "preserves opaque %s observations and refuses cleanup changes",
  async (_name, original, changed) => {
    const f = await fixture();
    await f.db.run(
      sql.raw(`UPDATE taskspace_local SET last_seen_at=${original} WHERE taskspace_id='absent'`),
    );
    await f.capture.restore(createDatabase, ["inventory"]);
    const read = () =>
      f.db.values(
        sql.raw(
          `SELECT typeof(last_seen_at),hex(last_seen_at),last_seen_at IS ${original} FROM taskspace_local WHERE taskspace_id='absent'`,
        ),
      );
    const expected = (await read()).map((row) => Array.from(row));
    expect(expected[0][2]).toBe(1);
    await f.db.run(
      sql.raw(
        `CREATE TRIGGER restore_opaque_change AFTER UPDATE OF mode ON capture_context WHEN NEW.mode='record' AND OLD.mode='restore' BEGIN UPDATE taskspace_local SET last_seen_at=${changed} WHERE taskspace_id='absent'; END`,
      ),
    );
    await expect(f.capture.restore(createDatabase, [])).rejects.toThrow(
      "Restoration changed protected history or local metadata",
    );
    expect((await read()).map((row) => Array.from(row))).toEqual(expected);
  },
);

it("preserves local changes committed while restoration image bytes are being read", async () => {
  const f = await fixture(true);
  let calls = 0;
  await f.capture.restore(createDatabase, [], async () => {
    calls++;
    await f.db.run(
      sql`UPDATE taskspace_local SET path='latest/attachment',last_seen_at=9007199254740993 WHERE taskspace_id='absent'`,
    );
    return imageBytes;
  });
  expect(calls).toBe(1);
  expect(
    Array.from(
      (
        await f.db.values(
          sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id='absent'`,
        )
      )[0],
    ),
  ).toEqual(["latest/attachment", "9007199254740993"]);
});

it("preserves existing image protection, pending journals and empty destination authority", async () => {
  const f = await fixture();
  await localEvidence(f.db);
  const before = await exactState(f.db);
  await f.capture.restore(createDatabase, ["inventory"]);
  const after = await exactState(f.db);
  for (const name of [...localTableNames, ...recoveryDestinationTableNames, "__drizzle_migrations"])
    expect(after.rows[name]).toEqual(before.rows[name]);
  expect(after.schema).toEqual(before.schema);
  expect(await captureApplicationRows(f.db)).toEqual(f.afterInventory);
});

it("refuses prototype restoration over staged recovery authority without changing evidence", async () => {
  const f = await fixture();
  await localEvidence(f.db, true);
  const before = await exactState(f.db);
  await expect(f.capture.restore(createDatabase, ["inventory"])).rejects.toThrow();
  expect(await exactState(f.db)).toEqual(before);
});

it("refuses unselected history changes while restoration images are staged", async () => {
  const f = await fixture(true);
  const validate = vi.fn(createDatabase);
  await expect(
    f.capture.restore(validate, [], async () => {
      await f.db.run(sql`UPDATE capture_execution SET kind='changed' WHERE run_id='namespace'`);
      return imageBytes;
    }),
  ).rejects.toThrow("Capture history changed while staging restoration assets");
  expect(validate).not.toHaveBeenCalled();
  expect(await captureApplicationRows(f.db)).toEqual(f.afterNamespace);
  expect(await f.capture.selection()).toEqual(["inventory", "namespace"]);
});

it("leaves the destination untouched if isolated validation refuses a projection", async () => {
  const f = await fixture();
  const history = await f.history();
  const invalid = await createDatabase();
  await invalid.run(sql`DROP TRIGGER card_inventory_pair_insert`);
  await expect(f.capture.restore(async () => invalid, [])).rejects.toThrow("canonical schema");
  expect(await captureApplicationRows(f.db)).toEqual(f.afterNamespace);
  expect(await f.capture.selection()).toEqual(["inventory", "namespace"]);
  expect(await f.history()).toEqual(history);
  expect(await f.capture.marker()).toEqual(emptyMarker);
});

it.each([
  {
    name: "SQL error",
    statement: sql`CREATE TRIGGER restore_failure AFTER INSERT ON card WHEN (SELECT mode FROM capture_context)='restore' BEGIN SELECT RAISE(ABORT,'restore failed'); END`,
  },
  {
    name: "read-back mismatch",
    statement: sql`CREATE TRIGGER restore_failure AFTER INSERT ON card WHEN (SELECT mode FROM capture_context)='restore' BEGIN UPDATE card SET pos_x=123 WHERE id=NEW.id; END`,
  },
])(
  "rolls back partial installation, selection and restore context after $name",
  async ({ statement }) => {
    const f = await fixture();
    await f.capture.restore(createDatabase, ["inventory"]);
    const history = await f.history();
    await f.db.run(statement);
    await expect(f.capture.restore(createDatabase, [])).rejects.toBeInstanceOf(Error);
    expect(await captureApplicationRows(f.db)).toEqual(f.afterInventory);
    expect(await f.capture.selection()).toEqual(["inventory"]);
    expect(await f.history()).toEqual(history);
    expect(await f.capture.marker()).toEqual(emptyMarker);
    await expect(f.db.run(sql`UPDATE card SET pos_x=1 WHERE id='c'`)).rejects.toBeInstanceOf(Error);
    await f.db.run(sql`DROP TRIGGER restore_failure`);
    await f.capture.restore(createDatabase, []);
    expect(await captureApplicationRows(f.db)).toEqual(f.capture.baseline);
    await f.capture.verify();
  },
);
