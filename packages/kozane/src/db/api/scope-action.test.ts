import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { BATCH_MAX, NAME_MAX, ValidationError } from "@kozane/core";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  withActionReplayTransaction,
  runActionGroup,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../test-utils/db.js";
import { captureApplicationRows } from "../../test-utils/action-tables.js";
import { captureHistoryWriterState } from "../../test-utils/action-history-writer.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import type { DB as SourceDB } from "../../../../core/src/database.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { prepareScopeAction } from "../scope-actions.js";
import * as service from "../../services/scopes.js";

const value = createServiceContext({ canvasWidth: 12000, canvasHeight: 9000 }),
  rect = { posX: 12345.6, posY: -40.6, width: 10.4, height: 200.6 };
const cases = [
  { kind: "scopes.create", input: { args: { namespaceId: "" }, body: { name: " New " } } },
  {
    kind: "scopes.rename",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: { name: " Renamed " } },
  },
  { kind: "scopes.remove", input: { args: { namespaceId: "n", scopeId: "scope" } } },
  {
    kind: "scopes.addMembers",
    input: {
      args: { namespaceId: "n", scopeId: "scope" },
      body: { cardIds: ["new-member", "stored"] },
    },
  },
  {
    kind: "scopes.removeMembers",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: { cardIds: ["member"] } },
  },
  {
    kind: "scopes.createArea",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: rect },
  },
  {
    kind: "scopes.updateArea",
    input: { args: { namespaceId: "n", scopeId: "scope", areaId: "area" }, body: rect },
  },
  {
    kind: "scopes.removeArea",
    input: { args: { namespaceId: "n", scopeId: "scope", areaId: "area" } },
  },
] as const;
type Case = { kind: (typeof cases)[number]["kind"]; input: unknown };
afterEach(() => vi.restoreAllMocks());
async function expectSqlRefusal(attempt: Promise<unknown>, message: string) {
  const failure = await attempt.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  expect(failure).toBeInstanceOf(Error);
  const messages: string[] = [];
  const seen = new Set<unknown>();
  for (let cause = failure; cause instanceof Error && !seen.has(cause); ) {
    seen.add(cause);
    messages.push(cause.message);
    cause = "cause" in cause ? cause.cause : undefined;
  }
  expect(messages.join("\n")).toContain(message);
}
function registry() {
  const recover = async () => {
    throw Error("Unexpected file recovery");
  };
  return createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
}
async function fixture(
  captured = true,
  noNamespaces = false,
  beforeCapture?: (db: SourceDB) => Promise<void>,
) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO scope(id,name) VALUES('scope','Scope'),('other-scope','Other'),('empty','Empty')`,
  );
  if (!noNamespaces) {
    await db.run(
      sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
    );
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1),('op','other','Other',1)`,
    );
    await db.run(
      sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('layer','n','Base',0,1),('foreign-layer','other','Other',0,1)`,
    );
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name,pos_x,pos_y) VALUES('tray','n','Tools',100,200)`,
    );
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,width,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at) VALUES('member','p','layer','Card',180,1,NULL,NULL,NULL,50,60,9007199254740993,9223372036854775807),('new-member','p','layer','Card',190,2,NULL,NULL,NULL,70,80,9007199254740993,9223372036854775807),('stored','p','layer','Card',NULL,3,'tray',0,NULL,90,100,9007199254740993,9223372036854775807),('foreign','op','foreign-layer','Card',NULL,4,NULL,NULL,NULL,110,120,9007199254740993,9223372036854775807)`,
    );
    await db.run(
      sql`INSERT INTO scope_rel VALUES('scope','member'),('scope','foreign'),('other-scope','new-member')`,
    );
    await db.run(
      sql`INSERT INTO scope_area(id,scope_id,namespace_id,pos_x,pos_y,width,height) VALUES('area','scope','n',10,20,300,400),('foreign-area','scope','other',30,40,500,600),('other-area','other-scope','n',50,60,700,800)`,
    );
    await db.run(sql`INSERT INTO glue VALUES('pair')`);
    await db.run(sql`INSERT INTO glue_rel VALUES('pair','member'),('pair','new-member')`);
    await db.run(sql`INSERT INTO warp(id,namespace_id,pos_x,pos_y) VALUES('warp','n',1,2)`);
  }
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached',${noNamespaces ? null : "n"},'scope','Attached',9007199254740993,9223372036854775807),('unplaced',NULL,'scope','Unplaced',9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/retained','absolute',9223372036854775807),('unplaced','local/global','workspace_relative',9007199254740993)`,
  );
  await beforeCapture?.(source);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "scope-replay") => history!.persistence(id);
  const options = (test: Case) => ({
    db,
    context: value,
    ...test,
  });
  const run = (test: Case) => prepareScopeAction(options(test))();
  const local = async () => {
    const result: Record<string, unknown[]> = {};
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      // Capture advances materialization. Full rollback snapshots retain these rows.
      if (["action_workspace_run_context", "action_workspace_selection"].includes(table)) continue;
      const columns = (await db.values(sql.raw(`PRAGMA main.table_info("${table}")`))).map((row) =>
        String(row[1]),
      );
      result[table] = (
        await db.values(
          sql`SELECT ${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(table)}`,
        )
      )
        .map((row) => row[0])
        .sort();
    }
    return result;
  };
  const state = async () => ({
    rows: await captureApplicationRows(source),
    local: await local(),
    writer: await captureHistoryWriterState(source),
    marker: history ? await history.marker() : [],
  });
  return { db, source, history, persistence, options, run, local, state };
}
it.each(cases)(
  "records one $kind root with exact retained shared rows and local authorities",
  async (test) => {
    const f = await fixture(),
      before = await f.state(),
      { group, result } = await f.run(test),
      after = await f.state();
    expect(group.invocation).toEqual({
      id: group.invocation.id,
      kind: test.kind,
      contractVersion: 3,
      input: test.input,
    });
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    expect(group.executions).toHaveLength(1);
    expect(group.result).toEqual(result);
    expect(after.local).toEqual(before.local);
    expect(
      after.rows.filter((row) => !["scope", "scope_rel", "scope_area"].includes(row.table)),
    ).toEqual(
      before.rows.filter((row) => !["scope", "scope_rel", "scope_area"].includes(row.table)),
    );
    const createdId = (result as { id?: string }).id;
    if (test.kind === "scopes.create") {
      expect(result).toEqual({ id: createdId });
      expect(
        after.rows.filter((row) => !(row.table === "scope" && row.row.id[1] === createdId)),
      ).toEqual(before.rows);
      expect((await f.db.values(sql`SELECT name FROM scope WHERE id=${createdId}`))[0][0]).toBe(
        "New",
      );
    } else if (test.kind === "scopes.rename") {
      expect(result).toEqual({ id: "scope", name: "Renamed" });
      expect(after.rows).toEqual(
        before.rows.map((row) =>
          row.table === "scope" && row.row.id[1] === "scope"
            ? { ...row, row: { ...row.row, name: ["text", "Renamed"] } }
            : row,
        ),
      );
    } else if (test.kind === "scopes.remove") {
      expect(result).toEqual({ ok: true });
      expect(after.rows).toEqual(
        before.rows.filter(
          (row) =>
            !(
              row.table === "scope_rel" &&
              row.row.scope_id[1] === "scope" &&
              row.row.card_id[1] === "member"
            ) &&
            !(
              row.table === "scope_area" &&
              row.row.scope_id[1] === "scope" &&
              row.row.namespace_id[1] === "n"
            ),
        ),
      );
    } else if (test.kind === "scopes.addMembers") {
      expect(result).toEqual({ ok: true });
      expect(
        after.rows.filter(
          (row) =>
            !(
              row.table === "scope_rel" &&
              row.row.scope_id[1] === "scope" &&
              ["new-member", "stored"].includes(String(row.row.card_id[1]))
            ),
        ),
      ).toEqual(before.rows);
      expect(
        (
          await f.db.values(
            sql`SELECT card_id FROM scope_rel WHERE scope_id='scope' ORDER BY card_id`,
          )
        ).map((row) => row[0]),
      ).toEqual(["foreign", "member", "new-member", "stored"]);
    } else if (test.kind === "scopes.removeMembers") {
      expect(result).toEqual({ ok: true });
      expect(after.rows).toEqual(
        before.rows.filter(
          (row) =>
            !(
              row.table === "scope_rel" &&
              row.row.scope_id[1] === "scope" &&
              row.row.card_id[1] === "member"
            ),
        ),
      );
    } else if (test.kind === "scopes.createArea") {
      expect(result).toEqual({
        id: createdId,
        scopeId: "scope",
        namespaceId: "n",
        posX: 11880,
        posY: 0,
        width: 120,
        height: 201,
      });
      expect(
        after.rows.filter((row) => !(row.table === "scope_area" && row.row.id[1] === createdId)),
      ).toEqual(before.rows);
    } else if (test.kind === "scopes.updateArea") {
      expect(result).toEqual({
        id: "area",
        scopeId: "scope",
        namespaceId: "n",
        posX: 11880,
        posY: 0,
        width: 120,
        height: 201,
      });
      expect(after.rows).toEqual(
        before.rows.map((row) =>
          row.table === "scope_area" && row.row.id[1] === "area"
            ? {
                ...row,
                row: {
                  ...row.row,
                  pos_x: ["integer", "11880"],
                  pos_y: ["integer", "0"],
                  width: ["integer", "120"],
                  height: ["integer", "201"],
                },
              }
            : row,
        ),
      );
    } else {
      expect(result).toEqual({ ok: true });
      expect(after.rows).toEqual(
        before.rows.filter((row) => !(row.table === "scope_area" && row.row.id[1] === "area")),
      );
    }
    if (test.kind === "scopes.create" || test.kind === "scopes.createArea") {
      expect(createdId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(Object.values(group.generated)).toEqual([{ type: "entity-id", value: createdId }]);
    } else {
      expect(group.generated).toEqual({});
    }
    await f.history!.verify();
  },
);
it.each(cases)(
  "replays $kind with full IDs and original bindings without destination local changes",
  async (test) => {
    const origin = await fixture(),
      { group } = await origin.run(test),
      target = await fixture(),
      local = await target.local();
    await target.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
    await withActionReplayTransaction(target.db, (session) =>
      session.replay({
        schemaVersion: migrations.at(-1)!.idx,
        registry: registry(),
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...target.persistence("replay"),
      }),
    );
    expect((await target.state()).rows).toEqual((await origin.state()).rows);
    expect(await target.local()).toEqual(local);
    await target.history!.verify();
  },
);
it("creates a workspace scope with no namespaces and an explicit empty routing argument", async () => {
  const f = await fixture(true, true),
    before = await f.state();
  const created = await service.create(f.db, value, { name: " Global " });
  expect(f.history!.groups[0].invocation.input).toEqual({
    args: { namespaceId: "" },
    body: { name: " Global " },
  });
  expect((await f.db.values(sql`SELECT name FROM scope WHERE id=${created.id}`))[0][0]).toBe(
    "Global",
  );
  expect(await f.db.values(sql`SELECT id FROM namespace`)).toEqual([]);
  expect(await f.local()).toEqual(before.local);
  await f.history!.verify();
});
it("keeps global rename behavior even when the routing namespace is absent", async () => {
  const f = await fixture(true, true);
  const { result } = await f.run({
    kind: "scopes.rename",
    input: { args: { namespaceId: "missing", scopeId: "scope" }, body: { name: " Renamed " } },
  });
  expect(result).toEqual({ id: "scope", name: "Renamed" });
  await f.history!.verify();
});
it("preserves taskspace-referenced scopes after board removal even with no cards or frames", async () => {
  const f = await fixture(true, false, async (db) => {
      await db.run(sql`DELETE FROM scope_rel WHERE scope_id='scope'`);
      await db.run(sql`DELETE FROM scope_area WHERE scope_id='scope'`);
    }),
    before = await f.state();
  await f.run(cases[2]);
  expect((await f.state()).rows).toEqual(before.rows);
  expect(await f.local()).toEqual(before.local);
  await f.history!.verify();
});
it("deletes an otherwise unused scope during board removal", async () => {
  const f = await fixture(),
    before = await f.state();
  await f.run({ kind: "scopes.remove", input: { args: { namespaceId: "n", scopeId: "empty" } } });
  expect((await f.state()).rows).toEqual(
    before.rows.filter((row) => !(row.table === "scope" && row.row.id[1] === "empty")),
  );
  await f.history!.verify();
});
it("retains destination-context rectangle clamping during replay without rewriting inputs", async () => {
  const origin = await fixture(),
    { group } = await origin.run(cases[6]),
    target = await fixture(),
    context = createServiceContext({ canvasWidth: 5600, canvasHeight: 4000 });
  const replay = await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value: context }),
      ...target.persistence("replay"),
    }),
  );
  expect(replay.invocation.input).toEqual(cases[6].input);
  expect(replay.result).toEqual({
    id: "area",
    scopeId: "scope",
    namespaceId: "n",
    posX: 5480,
    posY: 0,
    width: 120,
    height: 201,
  });
  await target.history!.verify();
});
it.each(cases)(
  "owns $kind routing, nested arrays, rectangles and limits before execution",
  async (test) => {
    const f = await fixture(),
      other = await fixture(false),
      beforeOther = await other.state(),
      input = structuredClone(test.input) as unknown as {
        args: Record<string, string>;
        body?: { name?: string; cardIds?: string[]; posX?: number };
      },
      context = { ...value },
      options = { ...f.options(test), context, input },
      execute = prepareScopeAction(options);
    Object.assign(options, { db: other.db, kind: "scopes.create" });
    context.canvasWidth = 5600;
    context.canvasHeight = 4000;
    input.args.namespaceId = "other";
    if (input.args.scopeId) input.args.scopeId = "other-scope";
    if (input.args.areaId) input.args.areaId = "other-area";
    if (input.body) {
      input.body.name = "Changed";
      input.body.posX = 20;
      if (input.body.cardIds) {
        input.body.cardIds.reverse();
        input.body.cardIds[0] = "foreign";
      }
    }
    const { group, result } = await execute();
    expect(group.invocation.input).toEqual(test.input);
    expect(group.invocation.kind).toBe(test.kind);
    if (test.kind === "scopes.createArea" || test.kind === "scopes.updateArea")
      expect(result).toMatchObject({ posX: 11880, width: 120 });
    expect(await other.state()).toEqual(beforeOther);
    await f.history!.verify();
  },
);
it("reads caller-controlled kind and routing once", async () => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    options = f.options(cases[0]),
    db = vi.fn().mockReturnValueOnce(f.db).mockReturnValue(other.db),
    kind = vi.fn().mockReturnValueOnce("scopes.create").mockReturnValue("scopes.remove"),
    input = vi.fn().mockReturnValueOnce(cases[0].input).mockReturnValue(cases[2].input);
  Object.defineProperties(options, { db: { get: db }, kind: { get: kind }, input: { get: input } });
  const { group } = await prepareScopeAction(options)();
  expect(group.invocation.kind).toBe("scopes.create");
  for (const read of [db, kind, input]) expect(read).toHaveBeenCalledTimes(1);
  expect(await other.state()).toEqual(beforeOther);
  await f.history!.verify();
});
it.each(cases)("uses a UUIDv7 root with mandatory host capture for $kind", async (test) => {
  const f = await fixture(),
    { group, result } = await f.run(test);
  expect(group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  if (test.kind === "scopes.create" || test.kind === "scopes.createArea")
    expect((result as { id: string }).id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it.each(cases)(
  "refuses $kind without a host before changing shared or local rows",
  async (test) => {
    const f = await fixture(false),
      before = await f.state();
    await expect(prepareScopeAction(f.options(test))()).rejects.toThrow(
      "Managed service writes require an enrolled action host",
    );
    expect(await f.state()).toEqual(before);
  },
);
it("ignores the removed recording option and uses host capture", async () => {
  const f = await fixture(),
    options = f.options(cases[0]),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  Object.defineProperty(options, "recording", { get: getter });
  const { group } = await prepareScopeAction(options)();
  expect(getter).not.toHaveBeenCalled();
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it.each(cases)("rolls back SQL failure in $kind and retries with fresh bindings", async (test) => {
  const f = await fixture(),
    triggers = {
      "scopes.create":
        "CREATE TRIGGER refuse_scope BEFORE INSERT ON scope BEGIN SELECT RAISE(ABORT,'refused scope'); END",
      "scopes.rename":
        "CREATE TRIGGER refuse_scope BEFORE UPDATE ON scope BEGIN SELECT RAISE(ABORT,'refused label'); END",
      "scopes.remove":
        "CREATE TRIGGER refuse_scope BEFORE DELETE ON scope_area BEGIN SELECT RAISE(ABORT,'refused board removal'); END",
      "scopes.addMembers":
        "CREATE TRIGGER refuse_scope BEFORE INSERT ON scope_rel WHEN NEW.card_id='stored' BEGIN SELECT RAISE(ABORT,'refused membership'); END",
      "scopes.removeMembers":
        "CREATE TRIGGER refuse_scope BEFORE DELETE ON scope_rel BEGIN SELECT RAISE(ABORT,'refused membership'); END",
      "scopes.createArea":
        "CREATE TRIGGER refuse_scope BEFORE INSERT ON scope_area BEGIN SELECT RAISE(ABORT,'refused frame'); END",
      "scopes.updateArea":
        "CREATE TRIGGER refuse_scope BEFORE UPDATE ON scope_area BEGIN SELECT RAISE(ABORT,'refused frame'); END",
      "scopes.removeArea":
        "CREATE TRIGGER refuse_scope BEFORE DELETE ON scope_area BEGIN SELECT RAISE(ABORT,'refused frame'); END",
    };
  f.history!.after.enter = async (tx) => {
    await tx.run(sql.raw(triggers[test.kind]));
  };
  const before = await f.state();
  await expectSqlRefusal(f.run(test), "refused ");
  expect(await f.state()).toEqual(before);
  f.history!.after.enter = undefined;
  await f.run(test);
  await f.history!.verify();
});
it.each(cases.flatMap((test) => ["publication", "commit"].map((stage) => ({ test, stage }))))(
  "rolls back $stage failure in $test.kind including local work and retries",
  async ({ test, stage }) => {
    const f = await fixture(),
      options = f.options(test);
    if (stage === "publication")
      f.history!.publication.run = async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed'`);
        throw Error("Publication refused");
      };
    else {
      options.db = createDatabaseAdapter(Object.create(f.db), {
        read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
        write: (operation) =>
          withTx(f.db, async (tx) => {
            await operation(tx);
            await tx.run(sql`UPDATE taskspace_local SET path='changed'`);
            throw Error("Commit refused");
          }),
      });
      bindCapturedServiceFixture(options.db);
    }
    const before = await f.state();
    await expect(prepareScopeAction(options)()).rejects.toThrow(
      stage === "publication" ? "Publication refused" : "Commit refused",
    );
    expect(await f.state()).toEqual(before);
    f.history!.publication.run = undefined;
    await f.run(test);
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors outside scope conflict handling",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(prepareScopeAction(f.options(cases[0]))()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  {
    kind: "scopes.addMembers",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: { cardIds: ["member"] } },
  },
  {
    kind: "scopes.removeMembers",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: { cardIds: ["new-member"] } },
  },
] as const)("records no-effect $kind without changing rows", async (test) => {
  const f = await fixture(),
    before = await f.state(),
    { group } = await f.run(test);
  expect(group.executions).toHaveLength(1);
  expect((await f.state()).rows).toEqual(before.rows);
  const history = await readActionHistoryRoot(f.db, group.invocation.id);
  expect(history!.effectSets.flatMap((set) => set.effects)).toEqual([]);
  await f.history!.verify();
});
it.each([
  {
    kind: "scopes.rename",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: { name: " Scope " } },
  },
  {
    kind: "scopes.updateArea",
    input: {
      args: { namespaceId: "n", scopeId: "scope", areaId: "area" },
      body: { posX: 10, posY: 20, width: 300, height: 400 },
    },
  },
] as const)("retains no-change SQL effects for $kind", async (test) => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run(test);
  expect((await f.state()).rows).toEqual(before.rows);
  const history = await readActionHistoryRoot(f.db, group.invocation.id);
  const effects = history!.effectSets.flatMap((set) => set.effects);
  expect(effects.length).toBeGreaterThan(0);
  expect(
    effects.every((effect) => JSON.stringify(effect.before) === JSON.stringify(effect.after)),
  ).toBe(true);
  await f.history!.verify();
});
it.each([cases[0], cases[5]])("rolls back $kind allocation failure and retries", async (test) => {
  const f = await fixture(),
    before = await f.state(),
    failure = Error("Allocation refused");
  await expect(
    runActionGroup({
      db: f.db,
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: "portable-scope-root",
        kind: test.kind,
        contractVersion: 3,
        input: test.input,
      },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw failure;
        },
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...f.persistence("portable-scope-set"),
    }),
  ).rejects.toBe(failure);
  expect(await f.state()).toEqual(before);
  await f.run(test);
  await f.history!.verify();
});
it.each([
  { kind: "scopes.create", input: { args: { namespaceId: "" }, body: { name: " " } } },
  {
    kind: "scopes.create",
    input: { args: { namespaceId: "" }, body: { name: "x".repeat(NAME_MAX + 1) } },
  },
  { kind: "scopes.create", input: { args: { namespaceId: "" }, body: { name: "Other" } } },
  {
    kind: "scopes.rename",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: { name: "Other" } },
  },
  {
    kind: "scopes.rename",
    input: { args: { namespaceId: "n", scopeId: "missing" }, body: { name: "Name" } },
  },
  { kind: "scopes.remove", input: { args: { namespaceId: "n", scopeId: "missing" } } },
  {
    kind: "scopes.addMembers",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: { cardIds: ["foreign"] } },
  },
  {
    kind: "scopes.addMembers",
    input: { args: { namespaceId: "n", scopeId: "missing" }, body: { cardIds: ["member"] } },
  },
  {
    kind: "scopes.addMembers",
    input: {
      args: { namespaceId: "n", scopeId: "scope" },
      body: { cardIds: ["member", "member"] },
    },
  },
  {
    kind: "scopes.addMembers",
    input: {
      args: { namespaceId: "n", scopeId: "scope" },
      body: { cardIds: Array.from({ length: BATCH_MAX + 1 }, (_, i) => `card-${i}`) },
    },
  },
  {
    kind: "scopes.removeMembers",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: { cardIds: ["foreign"] } },
  },
  {
    kind: "scopes.createArea",
    input: { args: { namespaceId: "n", scopeId: "missing" }, body: rect },
  },
  {
    kind: "scopes.createArea",
    input: { args: { namespaceId: "n", scopeId: "scope" }, body: { posX: 1, posY: 2, width: 3 } },
  },
  {
    kind: "scopes.updateArea",
    input: { args: { namespaceId: "n", scopeId: "other-scope", areaId: "area" }, body: rect },
  },
  {
    kind: "scopes.updateArea",
    input: { args: { namespaceId: "other", scopeId: "scope", areaId: "area" }, body: rect },
  },
  {
    kind: "scopes.removeArea",
    input: { args: { namespaceId: "n", scopeId: "other-scope", areaId: "area" } },
  },
  {
    kind: "scopes.removeArea",
    input: { args: { namespaceId: "n", scopeId: "scope", areaId: "foreign-area" } },
  },
] as const)("retains rows and history after refused $kind input %#", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(["scopes.create", "scopes.rename"] as const)(
  "preserves exact $kind conflict wording",
  async (kind) => {
    const f = await fixture(),
      before = await f.state();
    await expect(
      f.run({
        kind,
        input: {
          args:
            kind === "scopes.create" ? { namespaceId: "" } : { namespaceId: "n", scopeId: "scope" },
          body: { name: " Other " },
        },
      }),
    ).rejects.toMatchObject({
      name: "ConflictError",
      message: 'A scope named "Other" already exists',
    });
    expect(await f.state()).toEqual(before);
  },
);
it("rejects accessors and undeclared scope methods before action entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    getter = vi.fn(() => "New"),
    input = { args: { namespaceId: "" }, body: {} };
  Object.defineProperty(input.body, "name", { enumerable: true, get: getter });
  expect(() => prepareScopeAction({ ...f.options(cases[0]), input })).toThrow(ValidationError);
  expect(getter).not.toHaveBeenCalled();
  expect(() =>
    prepareScopeAction({ ...f.options(cases[0]), kind: "scopes.removeWorkspace" as never }),
  ).toThrow("Invalid scope action kind");
  expect(await f.state()).toEqual(before);
});
it.each(cases)("routes application $kind through captured execution", async (test) => {
  const f = await fixture();
  let result: unknown;
  switch (test.kind) {
    case "scopes.create":
      result = await service.create(f.db, value, test.input.body);
      break;
    case "scopes.rename":
      result = await service.rename(f.db, value, "n", "scope", test.input.body);
      break;
    case "scopes.remove":
      result = await service.remove(f.db, value, "n", "scope");
      break;
    case "scopes.addMembers":
      result = await service.addMembers(f.db, value, "n", "scope", test.input.body);
      break;
    case "scopes.removeMembers":
      result = await service.removeMembers(f.db, value, "n", "scope", test.input.body);
      break;
    case "scopes.createArea":
      result = await service.createArea(f.db, value, "n", "scope", test.input.body);
      break;
    case "scopes.updateArea":
      result = await service.updateArea(f.db, value, "n", "scope", "area", test.input.body);
      break;
    case "scopes.removeArea":
      result = await service.removeArea(f.db, value, "n", "scope", "area");
      break;
  }
  expect(result).toBeDefined();
  expect(f.history!.groups).toHaveLength(1);
  await f.history!.verify();
});
