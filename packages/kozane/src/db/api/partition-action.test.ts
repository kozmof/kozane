import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { NAME_MAX, ValidationError } from "@kozane/core";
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
import { preparePartitionAction } from "../partition-actions.js";
import * as service from "../../services/partitions.js";

const value = createServiceContext();
const cases = [
  { kind: "partitions.create", input: { args: { namespaceId: "n" }, body: { name: "  New  " } } },
  {
    kind: "partitions.rename",
    input: { args: { namespaceId: "n", partitionId: "draft" }, body: { name: "  Final  " } },
  },
  { kind: "partitions.remove", input: { args: { namespaceId: "n", partitionId: "draft" } } },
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
async function fixture(captured = true, changedDefault = false) {
  const db = await createTestDB(),
    source = db as unknown as SourceDB;
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1),('other','Other',0)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('base','n','Inbox',${changedDefault ? 0 : 1}),('draft','n','Draft',0),('foreign','other','Other',1)`,
  );
  if (changedDefault)
    await db.run(
      sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('destination','n','Current default',1)`,
    );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,position,is_default) VALUES('layer','n','Base',0,1),('second','n','Other',2,0),('foreign-layer','other','Other',0,1)`,
  );
  await db.run(sql`INSERT INTO scope(id,name) VALUES('scope','Global')`);
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('tray','n','Tray')`);
  await db.run(
    sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('attached','n','scope','Attached',9007199254740993,9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('attached','local/retained','absolute',9223372036854775807)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,z_index,inventory_id,inventory_slot,taskspace_id,pos_x,pos_y,created_at,updated_at) VALUES('moving-a','draft','layer','First',4,NULL,NULL,'attached',30,40,9007199254740993,9223372036854775807),('moving-b','draft','second','Stored',2,'tray',0,NULL,50,60,9007199254740993,9223372036854775807),('base-card','base','layer','Base',7,NULL,NULL,NULL,10,20,9007199254740993,9223372036854775807),('foreign-card','foreign','foreign-layer','Foreign',7,NULL,NULL,NULL,70,80,9007199254740993,9223372036854775807)`,
  );
  await db.run(sql`INSERT INTO scope_rel VALUES('scope','moving-a'),('scope','foreign-card')`);
  await db.run(sql`INSERT INTO glue VALUES('pair')`);
  await db.run(sql`INSERT INTO glue_rel VALUES('pair','moving-a'),('pair','base-card')`);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const persistence = (id = "partition-replay") => history!.persistence(id);
  const options = (test: Case) => ({
    db,
    context: value,
    ...test,
  });
  const run = (test: Case) => preparePartitionAction(options(test))();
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
  "records one $kind root and preserves all unrelated shared and local values",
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
    if (test.kind === "partitions.create") {
      const created = result as { id: string };
      expect(created.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(result).toEqual({ id: created.id });
      expect(Object.values(group.generated)).toEqual([{ type: "entity-id", value: created.id }]);
      expect(
        after.rows.filter((row) => !(row.table === "partition" && row.row.id[1] === created.id)),
      ).toEqual(before.rows);
      expect(
        (await f.db.values(sql`SELECT name FROM partition WHERE id=${created.id}`))[0][0],
      ).toBe("New");
    } else if (test.kind === "partitions.rename") {
      expect(result).toEqual({ ok: true });
      expect(after.rows).toEqual(
        before.rows.map((row) =>
          row.table === "partition" && row.row.id[1] === "draft"
            ? { ...row, row: { ...row.row, name: ["text", "Final"] } }
            : row,
        ),
      );
    } else {
      expect(result).toEqual({ ok: true, defaultPartitionId: "base" });
      expect(after.rows).toEqual(
        before.rows
          .filter((row) => !(row.table === "partition" && row.row.id[1] === "draft"))
          .map((row) =>
            row.table === "card" && row.row.partition_id[1] === "draft"
              ? { ...row, row: { ...row.row, partition_id: ["text", "base"] } }
              : row,
          ),
      );
    }
    if (test.kind !== "partitions.create") {
      expect(group.generated).toEqual({});
    }
    await f.history!.verify();
  },
);
it.each(cases)(
  "replays $kind with full IDs and bound identity while preserving destination local metadata",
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
it("uses the current destination default during removal replay without resolving the recorded target again", async () => {
  const origin = await fixture(),
    { group } = await origin.run(cases[2]),
    target = await fixture(true, true),
    before = await target.state();
  const replay = await withActionReplayTransaction(target.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: registry(),
      invocation: group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: group.generated }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...target.persistence("replay"),
    }),
  );
  expect(replay.invocation.input).toEqual(cases[2].input);
  expect(replay.result).toEqual({ ok: true, defaultPartitionId: "destination" });
  expect((await target.state()).rows).toEqual(
    before.rows
      .filter((row) => !(row.table === "partition" && row.row.id[1] === "draft"))
      .map((row) =>
        row.table === "card" && row.row.partition_id[1] === "draft"
          ? { ...row, row: { ...row.row, partition_id: ["text", "destination"] } }
          : row,
      ),
  );
  await target.history!.verify();
});
it.each(cases)("owns $kind routing and original bodies before execution", async (test) => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state(),
    input = structuredClone(test.input) as {
      args: Record<string, string>;
      body?: { name: string };
    };
  const options = { ...f.options(test), input },
    execute = preparePartitionAction(options);
  Object.assign(options, {
    db: other.db,
    kind: "partitions.create",
    context: { ...value, contentMax: 0 },
  });
  input.args.namespaceId = "other";
  if (input.args.partitionId) input.args.partitionId = "foreign";
  if (input.body) input.body.name = "Changed";
  const { group } = await execute();
  expect(group.invocation.input).toEqual(test.input);
  expect(group.invocation.kind).toBe(test.kind);
  expect(await other.state()).toEqual(beforeOther);
  await f.history!.verify();
});
it("reads caller-controlled routing and kind once before retaining the prepared operation", async () => {
  const f = await fixture(),
    other = await fixture(false),
    beforeOther = await other.state();
  const options = f.options(cases[0]),
    db = vi.fn().mockReturnValueOnce(f.db).mockReturnValue(other.db),
    kind = vi.fn().mockReturnValueOnce("partitions.create").mockReturnValue("partitions.remove"),
    input = vi.fn().mockReturnValueOnce(cases[0].input).mockReturnValue(cases[2].input);
  Object.defineProperties(options, { db: { get: db }, kind: { get: kind }, input: { get: input } });
  const { group } = await preparePartitionAction(options)();
  expect(group.invocation.kind).toBe("partitions.create");
  expect(group.invocation.input).toEqual(cases[0].input);
  for (const read of [db, kind, input]) expect(read).toHaveBeenCalledTimes(1);
  expect(await other.state()).toEqual(beforeOther);
  await f.history!.verify();
});
it.each(cases)("uses UUIDv7 identity with mandatory host capture for $kind", async (test) => {
  const f = await fixture(),
    { group, result } = await f.run(test);
  expect(group.invocation.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  if (test.kind === "partitions.create")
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
    await expect(preparePartitionAction(f.options(test))()).rejects.toThrow(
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
  const { group } = await preparePartitionAction(options)();
  expect(getter).not.toHaveBeenCalled();
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it.each(cases)("rolls back SQL failure in $kind and retries with fresh bindings", async (test) => {
  const f = await fixture();
  f.history!.after.enter = async (tx) => {
    const operation =
      test.kind === "partitions.create"
        ? "INSERT"
        : test.kind === "partitions.remove"
          ? "DELETE"
          : "UPDATE";
    await tx.run(
      sql.raw(
        `CREATE TRIGGER refuse_partition BEFORE ${operation} ON partition BEGIN SELECT RAISE(ABORT,'refused partition'); END`,
      ),
    );
  };
  const before = await f.state();
  await expectSqlRefusal(f.run(test), "refused partition");
  expect(await f.state()).toEqual(before);
  f.history!.after.enter = undefined;
  await f.run(test);
  await f.history!.verify();
});
it("rolls back partial card reassignment when an update is refused", async () => {
  const f = await fixture();
  f.history!.after.enter = async (tx) => {
    await tx.run(
      sql`CREATE TRIGGER refuse_card BEFORE UPDATE ON card WHEN OLD.id='moving-b' BEGIN SELECT RAISE(ABORT,'refused reassignment'); END`,
    );
  };
  const before = await f.state();
  await expectSqlRefusal(f.run(cases[2]), "refused reassignment");
  expect(await f.state()).toEqual(before);
  f.history!.after.enter = undefined;
  await f.run(cases[2]);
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
    await expect(preparePartitionAction(options)()).rejects.toThrow(
      stage === "publication" ? "Publication refused" : "Commit refused",
    );
    expect(await f.state()).toEqual(before);
    f.history!.publication.run = undefined;
    await f.run(test);
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors instead of assigning duplicate-name wording",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(preparePartitionAction(f.options(cases[0]))()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it("records no-change rename updates without altering the final rows", async () => {
  const f = await fixture(),
    before = await f.state();
  const { group } = await f.run({
    kind: "partitions.rename",
    input: { args: { namespaceId: "n", partitionId: "draft" }, body: { name: " Draft " } },
  });
  expect((await f.state()).rows).toEqual(before.rows);
  const history = await readActionHistoryRoot(f.db, group.invocation.id);
  const effects = history!.effectSets.flatMap((set) => set.effects);
  expect(effects.length).toBeGreaterThan(0);
  expect(
    effects.every((effect) => JSON.stringify(effect.before) === JSON.stringify(effect.after)),
  ).toBe(true);
  await f.history!.verify();
});
it("rolls back allocation errors and retries with a fresh provider", async () => {
  const f = await fixture(),
    before = await f.state(),
    failure = Error("Allocation refused");
  await expect(
    runActionGroup({
      db: f.db,
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: "portable-partition-root",
        kind: "partitions.create",
        contractVersion: 3,
        input: cases[0].input,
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
      ...f.persistence("portable-partition-set"),
    }),
  ).rejects.toBe(failure);
  expect(await f.state()).toEqual(before);
  await f.run(cases[0]);
  await f.history!.verify();
});
it.each([
  { kind: "partitions.create", input: { args: { namespaceId: "n" }, body: { name: " " } } },
  {
    kind: "partitions.create",
    input: { args: { namespaceId: "n" }, body: { name: "x".repeat(NAME_MAX + 1) } },
  },
  { kind: "partitions.create", input: { args: { namespaceId: "n" }, body: { name: "Inbox" } } },
  { kind: "partitions.create", input: { args: { namespaceId: "missing" }, body: { name: "New" } } },
  {
    kind: "partitions.rename",
    input: { args: { namespaceId: "n", partitionId: "draft" }, body: { name: "Inbox" } },
  },
  {
    kind: "partitions.rename",
    input: { args: { namespaceId: "n", partitionId: "foreign" }, body: { name: "Bad" } },
  },
  { kind: "partitions.remove", input: { args: { namespaceId: "n", partitionId: "base" } } },
  { kind: "partitions.remove", input: { args: { namespaceId: "n", partitionId: "foreign" } } },
] as const)("retains rows and history after refused $kind input %#", async (test) => {
  const f = await fixture(),
    before = await f.state();
  await expect(f.run(test)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it.each(["partitions.create", "partitions.rename"] as const)(
  "retains the $kind duplicate-name message",
  async (kind) => {
    const f = await fixture(),
      before = await f.state();
    await expect(
      f.run({
        kind,
        input: {
          args:
            kind === "partitions.create"
              ? { namespaceId: "n" }
              : { namespaceId: "n", partitionId: "draft" },
          body: { name: " Inbox " },
        },
      }),
    ).rejects.toMatchObject({
      name: "ConflictError",
      message: 'A partition named "Inbox" already exists',
    });
    expect(await f.state()).toEqual(before);
  },
);
it("rejects getter-bearing inputs and other resource kinds before action entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    getter = vi.fn(() => "Hidden"),
    input = { args: { namespaceId: "n" }, body: {} };
  Object.defineProperty(input.body, "name", { enumerable: true, get: getter });
  expect(() => preparePartitionAction({ ...f.options(cases[0]), input })).toThrow(ValidationError);
  expect(getter).not.toHaveBeenCalled();
  expect(() =>
    preparePartitionAction({ ...f.options(cases[0]), kind: "layers.create" as never }),
  ).toThrow("Invalid partition action kind");
  expect(await f.state()).toEqual(before);
});
it.each(cases)(
  "routes the application $kind adapter through captured execution and returns the original reply",
  async (test) => {
    const f = await fixture();
    const result =
      test.kind === "partitions.create"
        ? await service.create(f.db, value, "n", test.input.body)
        : test.kind === "partitions.rename"
          ? await service.rename(f.db, value, "n", "draft", test.input.body)
          : await service.remove(f.db, value, "n", "draft");
    expect(result).toEqual(
      test.kind === "partitions.create"
        ? { id: expect.any(String) }
        : test.kind === "partitions.rename"
          ? { ok: true }
          : { ok: true, defaultPartitionId: "base" },
    );
    expect(f.history!.groups).toHaveLength(1);
    await f.history!.verify();
  },
);
