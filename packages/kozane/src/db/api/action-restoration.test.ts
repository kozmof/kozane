import { installActionWorkspaceRestorationInTx as install } from "../../../../core/src/actions/workspace-maintenance.js";
import { afterStatement, failedCommit } from "../../test-utils/workspace-maintenance-fixture.js";
import { expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { captureApplicationRows } from "../../test-utils/captured-workspace.js";
import { withTx } from "../../../../core/src/database.js";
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
    "Workspace validation requires a separate database",
  );
  expect(create).toHaveBeenCalledOnce();
  expect((await exactState(f.db)).rows.card).toEqual(before.rows.card);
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
  ["selection removal", "DELETE FROM action_workspace_selection"],
  ["selection position", "UPDATE action_workspace_selection SET position=position+10"],
  ["shared rows", "UPDATE namespace SET name='Unrecorded'"],
] as const)("refuses %s after restore marker cleanup", async (_name, mutation) => {
  const f = await fixture(),
    request = await f.capture.prepareRestore(createDatabase, ["inventory"]);
  const before = await exactState(f.db);
  let injected = false;
  const wrapped = afterStatement(f.db, async (statement, tx) => {
    if (injected || !/^UPDATE action_context SET mode='record'/.test(statement)) return;
    injected = true;
    await tx.run(sql.raw(mutation));
  });
  await expect(withTx(wrapped, (tx) => install(tx, request))).rejects.toThrow();
  expect(injected).toBe(true);
  expect(await exactState(f.db)).toEqual(before);
  await withTx(f.db, (tx) => install(tx, request));
  await f.capture.verify();
});

it.each(protectedChanges)(
  "preserves committed local changes and validates protected %s observations during preparation",
  async (_name, mutation) => {
    const f = await fixture();
    await localEvidence(f.db);
    const shared = await captureApplicationRows(f.db);
    const selection = await f.db.values(
      sql`SELECT * FROM action_workspace_selection ORDER BY position`,
    );
    const validation = async () => {
      await f.db.run(sql.raw(mutation));
      return createDatabase();
    };
    if (["local attachment", "pending journal", "image protection"].includes(_name)) {
      await f.capture.restore(validation, ["inventory"]);
      expect(await captureApplicationRows(f.db)).toEqual(f.afterInventory);
      if (_name === "local attachment")
        expect(
          (
            await f.db.values(sql`SELECT path FROM taskspace_local WHERE taskspace_id='absent'`)
          )[0][0],
        ).toBe("changed");
      if (_name === "pending journal")
        expect(
          (
            await f.db.values(
              sql`SELECT error FROM local_file_operation WHERE id='receipt-operation'`,
            )
          )[0][0],
        ).toBe("changed");
      if (_name === "image protection")
        expect(
          (
            await f.db.values(
              sql`SELECT CAST(created_at AS TEXT) FROM local_asset_manifest WHERE owner_id='receipt-owner'`,
            )
          )[0][0],
        ).toBe("9007199254740994");
      return;
    }
    await expect(f.capture.restore(validation, ["inventory"])).rejects.toThrow();
    expect(await captureApplicationRows(f.db)).toEqual(shared);
    expect(
      await f.db.values(sql`SELECT * FROM action_workspace_selection ORDER BY position`),
    ).toEqual(selection);
    expect(await f.capture.marker()).toEqual(emptyMarker);
    expect(
      (
        await f.db.values(
          sql`SELECT state FROM action_workspace_transition WHERE json_extract(request,'$.kind')='restore'`,
        )
      )[0][0],
    ).toBe("pending");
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
  "preserves opaque %s observations and rolls back cleanup changes",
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
    const before = (await read()).map((row) => Array.from(row));
    expect(before[0][2]).toBe(1);
    const request = await f.capture.prepareRestore(createDatabase, []);
    let injected = false;
    const wrapped = afterStatement(f.db, async (statement, tx) => {
      if (injected || !/^UPDATE action_context SET mode='record'/.test(statement)) return;
      injected = true;
      await tx.run(
        sql.raw(`UPDATE taskspace_local SET last_seen_at=${changed} WHERE taskspace_id='absent'`),
      );
    });
    await expect(withTx(wrapped, (tx) => install(tx, request))).rejects.toThrow();
    expect(injected).toBe(true);
    expect((await read()).map((row) => Array.from(row))).toEqual(before);
  },
);

it("preserves local changes committed before restoration staging while image bytes are verified", async () => {
  const f = await fixture(true);
  await f.db.run(
    sql`UPDATE taskspace_local SET path='latest/attachment',last_seen_at=9007199254740993 WHERE taskspace_id='absent'`,
  );
  const read = vi.fn(async () => imageBytes);
  await f.capture.restore(createDatabase, [], read);
  expect(read).toHaveBeenCalled();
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

it("preserves existing local metadata and recovery catalogs while retaining new restoration protection", async () => {
  const f = await fixture();
  await localEvidence(f.db);
  const before = await exactState(f.db);
  await f.capture.restore(createDatabase, ["inventory"]);
  const after = await exactState(f.db);
  for (const name of [
    ...localTableNames,
    ...recoveryDestinationTableNames,
    "__drizzle_migrations",
  ]) {
    if (name.startsWith("action_workspace_")) continue;
    if (name === "local_asset_manifest")
      expect(after.rows[name]).toEqual(expect.arrayContaining(before.rows[name]));
    else expect(after.rows[name]).toEqual(before.rows[name]);
  }
  expect(after.schema).toEqual(before.schema);
  expect(await captureApplicationRows(f.db)).toEqual(f.afterInventory);
});

it("refuses restoration over staged recovery authority without changing evidence", async () => {
  const f = await fixture();
  await localEvidence(f.db, true);
  const before = await exactState(f.db);
  await expect(f.capture.restore(createDatabase, ["inventory"])).rejects.toThrow();
  expect(await exactState(f.db)).toEqual(before);
});

it.each(["SQL error", "read-back mismatch", "commit failure"] as const)(
  "rolls back partial replacement and permits retry after %s",
  async (fault) => {
    const f = await fixture(),
      request = await f.capture.prepareRestore(createDatabase, ["inventory"]);
    const before = await exactState(f.db);
    let injected = false;
    const wrapped =
      fault === "commit failure"
        ? failedCommit(f.db)
        : afterStatement(f.db, async (statement, tx) => {
            if (injected || !/^INSERT INTO (?:main\.)?["`]?card["`]?\s/.test(statement)) return;
            injected = true;
            if (fault === "SQL error") throw Error("Restore failed");
            await tx.run(sql`UPDATE card SET pos_x=123 WHERE id='c'`);
          });
    await expect(withTx(wrapped, (tx) => install(tx, request))).rejects.toThrow();
    if (fault !== "commit failure") expect(injected).toBe(true);
    expect(await exactState(f.db)).toEqual(before);
    await withTx(f.db, (tx) => install(tx, request));
    expect(await captureApplicationRows(f.db)).toEqual(f.afterInventory);
    await f.capture.verify();
  },
);
