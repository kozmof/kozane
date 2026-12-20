import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  DEFAULT_LAYER_NAME,
  DEFAULT_PARTITION_NAME,
  NAME_MAX,
  ValidationError,
} from "@kozane/core";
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
  withReadTx,
  withTx,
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
import { prepareNamespaceAction } from "../namespace-actions.js";
import * as service from "../../services/namespaces.js";

const value = createServiceContext(),
  entities = ["created-namespace", "created-partition", "created-layer"] as const,
  request = { args: {}, body: { name: " New " } };
afterEach(() => vi.restoreAllMocks());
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
async function fixture(captured = true, noNamespaces = false, onlyMain = false) {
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
  if (onlyMain) await db.run(sql`DELETE FROM namespace WHERE id='other'`);
  const history = captured ? bindCapturedServiceFixture(db) : undefined;
  await history?.initialize();
  const allocate = vi.fn((index: number) => entities[index]!),
    now = vi.fn(() => {
      throw Error("Namespace creation must not allocate clocks");
    });
  const persistence = (id = "namespace-replay") => history!.persistence(id);
  const portable = () => {
    let next = 0;
    return runActionGroup({
      db,
      registry: registry(),
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: "portable-namespace-root",
        kind: "namespaces.create",
        contractVersion: 3,
        input: request,
      },
      bindings: createActionBindings({ mode: "record", allocateId: () => allocate(next++), now }),
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence("portable-namespace-set"),
    });
  };
  const options = (input: unknown = request) => ({
    db,
    context: value,
    kind: "namespaces.create" as const,
    input,
  });
  const run = (input: unknown = request) => prepareNamespaceAction(options(input))();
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
  return { db, source, history, allocate, now, persistence, portable, options, run, local, state };
}
it.each([false, true])(
  "records all three created identities with no namespaces=%s",
  async (empty) => {
    const f = await fixture(true, empty),
      before = await f.state(),
      { group, result } = await f.run(),
      after = await f.state();
    const ids = Object.values(group.generated).map((binding) => {
      if (binding.type !== "entity-id") throw Error("Namespace creation allocated a clock");
      return binding.value;
    });
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(group.invocation).toEqual({
      id: group.invocation.id,
      kind: "namespaces.create",
      contractVersion: 3,
      input: request,
    });
    expect(group.executions).toHaveLength(1);
    expect(group.result).toEqual(result);
    expect(result).toEqual({ id: ids[0], name: "New", isDefault: false });
    expect(Object.values(group.generated)).toEqual(
      ids.map((value) => ({ type: "entity-id", value })),
    );
    expect(f.allocate).not.toHaveBeenCalled();
    expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
    expect(f.now).not.toHaveBeenCalled();
    expect(after.local).toEqual(before.local);
    expect(after.rows.filter((row) => !ids.includes(String(row.row.id?.[1])))).toEqual(before.rows);
    expect(after.rows.length).toBe(before.rows.length + 3);
    expect(
      (await f.db.values(sql`SELECT name,is_default FROM namespace WHERE id=${ids[0]}`)).map(
        (row) => [row[0], row[1]],
      ),
    ).toEqual([["New", 0]]);
    expect(
      (
        await f.db.values(
          sql`SELECT id,name,is_default FROM partition WHERE namespace_id=${ids[0]}`,
        )
      ).map((row) => [row[0], row[1], row[2]]),
    ).toEqual([[ids[1], DEFAULT_PARTITION_NAME, 1]]);
    expect(
      (
        await f.db.values(
          sql`SELECT id,name,is_default,position FROM layer WHERE namespace_id=${ids[0]}`,
        )
      ).map((row) => [row[0], row[1], row[2], row[3]]),
    ).toEqual([[ids[2], DEFAULT_LAYER_NAME, 1, 0]]);
    await f.history!.verify();
  },
);
it("retains duplicate namespace names and ignores body default and identity fields", async () => {
  const f = await fixture(),
    before = await f.state(),
    input = {
      args: {},
      body: {
        name: " Main ",
        id: "untrusted",
        isDefault: true,
        partitionId: "untrusted-partition",
        layerId: "untrusted-layer",
      },
    };
  const { group, result } = await f.run(input);
  expect(group.invocation.input).toEqual(input);
  expect(result).toEqual({ id: result.id, name: "Main", isDefault: false });
  expect(
    (await f.db.values(sql`SELECT id FROM namespace WHERE is_default=1`)).map((row) => row[0]),
  ).toEqual(["n"]);
  expect((await f.db.values(sql`SELECT id FROM namespace WHERE name='Main'`)).length).toBe(2);
  expect(await f.local()).toEqual(before.local);
  await f.history!.verify();
});
it("accepts a name at the existing limit", async () => {
  const f = await fixture(),
    name = "x".repeat(NAME_MAX);
  expect((await f.run({ args: {}, body: { name } })).result.name).toBe(name);
  await f.history!.verify();
});
it("replays all three identities without allocation or local metadata changes", async () => {
  const origin = await fixture(),
    { group } = await origin.run(),
    target = await fixture(),
    local = await target.local();
  await target.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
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
  expect(replay.result).toEqual(group.result);
  expect((await target.state()).rows).toEqual((await origin.state()).rows);
  expect(await target.local()).toEqual(local);
  expect(target.allocate).not.toHaveBeenCalled();
  expect(target.now).not.toHaveBeenCalled();
  await target.history!.verify();
});
it.each([0, 1, 2])("rolls back earlier inserts when replay binding %s is absent", async (index) => {
  const origin = await fixture(),
    { group } = await origin.run(),
    target = await fixture(),
    before = await target.state(),
    bindings = { ...group.generated };
  delete bindings[Object.keys(bindings)[index]];
  await expect(
    withActionReplayTransaction(target.db, (session) =>
      session.replay({
        schemaVersion: migrations.at(-1)!.idx,
        registry: registry(),
        invocation: group.invocation,
        bindings: createActionBindings({ mode: "replay", bindings }),
        createContext: (actions, db) => ({ actions, db, value }),
        ...target.persistence("replay"),
      }),
    ),
  ).rejects.toThrow("Unbound replay allocation");
  expect(await target.state()).toEqual(before);
  await target.run();
  await target.history!.verify();
});
it("owns options, original nested body and context before execution", async () => {
  const f = await fixture(),
    other = await fixture(false),
    otherBefore = await other.state(),
    context = { ...value },
    input = { args: {}, body: { name: " New ", extra: { values: ["original"] } } },
    originalInput = structuredClone(input),
    options = { ...f.options(input), context },
    execute = prepareNamespaceAction(options);
  Object.assign(options, {
    db: other.db,
    kind: "namespaces.remove",
    context: { ...value, contentMax: 0 },
  });
  input.body.name = "Changed";
  input.body.extra.values[0] = "changed";
  context.canvasWidth = 100;
  const { group, result } = await execute();
  expect(group.invocation).toEqual({
    id: group.invocation.id,
    kind: "namespaces.create",
    contractVersion: 3,
    input: originalInput,
  });
  expect(result.name).toBe("New");
  expect(await other.state()).toEqual(otherBefore);
  await f.history!.verify();
});
it("reads caller-controlled options once", async () => {
  const f = await fixture(),
    options = f.options(),
    reads = {
      db: vi.fn().mockReturnValueOnce(f.db).mockReturnValue(undefined),
      kind: vi.fn().mockReturnValueOnce("namespaces.create").mockReturnValue("namespaces.remove"),
      input: vi.fn().mockReturnValueOnce(request).mockReturnValue({}),
      context: vi.fn().mockReturnValueOnce(value).mockReturnValue(undefined),
    };
  Object.defineProperties(
    options,
    Object.fromEntries(Object.entries(reads).map(([key, get]) => [key, { get }])),
  );
  const { result } = await prepareNamespaceAction(options)();
  expect(typeof result.id).toBe("string");
  for (const get of Object.values(reads)) expect(get).toHaveBeenCalledTimes(1);
  await f.history!.verify();
});
it("uses four distinct UUIDv7 identities with mandatory host capture", async () => {
  const f = await fixture(),
    { group, result } = await f.run(),
    ids = [group.invocation.id, ...Object.values(group.generated).map((binding) => binding.value)];
  expect(ids).toHaveLength(4);
  expect(new Set(ids).size).toBe(4);
  for (const id of ids)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(result.isDefault).toBe(false);
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
  expect(await f.db.values(sql`SELECT name FROM sqlite_schema WHERE name='capture_run'`)).toEqual(
    [],
  );
});
it.each([
  "namespaces.create",
  "namespaces.rename",
  "namespaces.remove",
  "namespaces.setDefault",
] as const)("refuses %s without a host before shared or local changes", async (kind) => {
  const f = await fixture(false),
    before = await f.state();
  const input =
    kind === "namespaces.create"
      ? request
      : kind === "namespaces.rename"
        ? { args: { namespaceId: "n" }, body: { name: "Renamed" } }
        : { args: { namespaceId: "n" } };
  await expect(prepareNamespaceAction({ ...f.options(), kind, input })()).rejects.toThrow(
    "Managed service writes require an enrolled action host",
  );
  expect(await f.state()).toEqual(before);
});

it("ignores the removed recording option and uses host capture", async () => {
  const f = await fixture(),
    options = f.options(),
    getter = vi.fn(() => {
      throw Error("Removed recording option was read");
    });
  Object.defineProperty(options, "recording", { get: getter });
  const { group } = await prepareNamespaceAction(options)();
  expect(getter).not.toHaveBeenCalled();
  expect(await readActionHistoryRoot(f.db, group.invocation.id)).not.toBeNull();
  await f.history!.verify();
});
it.each(["namespace", "partition", "layer"])(
  "rolls back refusal of the %s insert and retries",
  async (table) => {
    const f = await fixture();
    f.history!.after.enter = async (tx) => {
      await tx.run(
        sql.raw(
          `CREATE TRIGGER refuse_creation BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'Refused creation'); END`,
        ),
      );
    };
    const before = await f.state();
    await expect(f.run()).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    f.history!.after.enter = undefined;
    await f.run();
    await f.history!.verify();
  },
);
it.each([0, 1, 2])(
  "rolls back allocation failure %s after any earlier inserts and retries",
  async (index) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Error("Allocation refused");
    f.allocate.mockImplementation((i) => {
      if (i === index) throw failure;
      return entities[i]!;
    });
    await expect(f.portable()).rejects.toThrow("Allocation refused");
    expect(await f.state()).toEqual(before);
    f.allocate.mockImplementation((i) => entities[i]!);
    await f.run();
    await f.history!.verify();
  },
);
it.each(["publication", "commit"])(
  "rolls back %s failure including all three rows and local work",
  async (stage) => {
    const f = await fixture(),
      options = f.options();
    const failure = Error("Publication refused");
    if (stage === "publication")
      f.history!.publication.run = async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET path='changed'`);
        throw failure;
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
    await expect(prepareNamespaceAction(options)()).rejects.toThrow(
      stage === "publication" ? "Publication refused" : "Commit refused",
    );
    expect(await f.state()).toEqual(before);
    f.history!.publication.run = undefined;
    await f.run();
    await f.history!.verify();
  },
);
it.each(["enter", "leave", "complete"] as const)(
  "preserves SQL-shaped %s capture errors",
  async (hook) => {
    const f = await fixture(),
      before = await f.state(),
      failure = Object.assign(Error("Capture unique refusal"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      });
    f.history!.after[hook] = async () => {
      throw failure;
    };
    await expect(f.run()).rejects.toBe(failure);
    expect(await f.state()).toEqual(before);
  },
);
it.each([
  { args: {}, body: { name: " " } },
  { args: {}, body: { name: "x".repeat(NAME_MAX + 1) } },
  { args: {}, body: { name: 42 } },
  { args: {}, body: {} },
  { args: { namespaceId: "n" }, body: { name: "New" } },
  { args: {} },
])("refuses invalid input %# before publishing rows or history", async (input) => {
  const f = await fixture(),
    before = await f.state();
  await expect(async () => f.run(input)).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("rejects accessors and unknown namespace methods before action entry", async () => {
  const f = await fixture(),
    before = await f.state(),
    getter = vi.fn(() => "Hidden"),
    input = { args: {}, body: {} };
  Object.defineProperty(input.body, "name", { enumerable: true, get: getter });
  expect(() => prepareNamespaceAction({ ...f.options(), input })).toThrow(ValidationError);
  expect(getter).not.toHaveBeenCalled();
  expect(() =>
    prepareNamespaceAction({ ...f.options(), kind: "namespaces.unknown" as never }),
  ).toThrow("Invalid namespace action kind");
  expect(await f.state()).toEqual(before);
});
it("routes the application adapter through one captured root and preserves the complete reply", async () => {
  const f = await fixture(),
    reply = await service.create(f.db, value, request.body);
  expect(reply).toEqual({ id: reply.id, name: "New", isDefault: false });
  expect(f.history!.groups).toHaveLength(1);
  await f.history!.verify();
});
it.each([0, 1, 2])(
  "rolls back identity collision %s without assigning a duplicate-name error",
  async (index) => {
    const f = await fixture(),
      before = await f.state(),
      collisions = ["n", "p", "layer"];
    f.allocate.mockImplementation((i) =>
      i === index ? (collisions[i] as (typeof entities)[number]) : entities[i]!,
    );
    const failure = await f.portable().catch((error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).not.toContain("A namespace named");
    expect(await f.state()).toEqual(before);
    f.allocate.mockImplementation((i) => entities[i]!);
    await f.run();
    await f.history!.verify();
  },
);
const administration = [
  { kind: "namespaces.rename", input: { args: { namespaceId: "n" }, body: { name: " Renamed " } } },
  { kind: "namespaces.setDefault", input: { args: { namespaceId: "other" } } },
  { kind: "namespaces.remove", input: { args: { namespaceId: "n" } } },
] as const;
it.each(administration)(
  "records and replays administration $kind with exact retained rows",
  async ({ kind, input }) => {
    const f = await fixture(),
      target = await fixture(),
      targetLocal = await target.local(),
      before = await f.state();
    const { result, group } = await prepareNamespaceAction({ ...f.options(), kind, input })();
    expect(result).toEqual({ ok: true });
    expect(group.invocation).toEqual({ id: group.invocation.id, kind, contractVersion: 3, input });
    expect(group.executions).toHaveLength(1);
    expect(group.generated).toEqual({});
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    const after = await f.state();
    expect(after.local).toEqual(before.local);
    if (kind === "namespaces.rename")
      expect(after.rows).toEqual(
        before.rows.map((row) =>
          row.table === "namespace" && row.row.id[1] === "n"
            ? { ...row, row: { ...row.row, name: ["text", "Renamed"] } }
            : row,
        ),
      );
    if (kind === "namespaces.setDefault")
      expect(after.rows).toEqual(
        before.rows.map((row) =>
          row.table === "namespace"
            ? {
                ...row,
                row: { ...row.row, is_default: ["integer", row.row.id[1] === "other" ? "1" : "0"] },
              }
            : row,
        ),
      );
    if (kind === "namespaces.remove") {
      const removed: Record<string, string[]> = {
        namespace: ["n"],
        partition: ["p"],
        layer: ["layer"],
        inventory: ["tray"],
        card: ["member", "new-member", "stored"],
        taskspace: ["attached"],
        scope_area: ["area", "other-area"],
        warp: ["warp"],
        glue: ["pair"],
      };
      expect(after.rows).toEqual(
        before.rows
          .filter(
            (row) =>
              !(removed[row.table] ?? []).includes(String(row.row.id?.[1])) &&
              !(
                row.table === "scope_rel" &&
                ["member", "new-member", "stored"].includes(String(row.row.card_id[1]))
              ) &&
              row.table !== "glue_rel",
          )
          .map((row) =>
            row.table === "namespace"
              ? { ...row, row: { ...row.row, is_default: ["integer", "1"] } }
              : row,
          ),
      );
    }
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
    expect((await target.state()).rows).toEqual(after.rows);
    expect(await target.local()).toEqual(targetLocal);
    expect(target.allocate).not.toHaveBeenCalled();
    expect(target.now).not.toHaveBeenCalled();
    await f.history!.verify();
    await target.history!.verify();
  },
);
it.each(administration)(
  "owns administrative input and routing for $kind",
  async ({ kind, input }) => {
    const f = await fixture(),
      request = structuredClone(input) as {
        args: { namespaceId: string };
        body?: { name: string };
      },
      options = { ...f.options(), kind, input: request };
    const execute = prepareNamespaceAction(options);
    request.args.namespaceId = "missing";
    if (request.body) request.body.name = "Changed";
    options.db = (await fixture(false)).db;
    options.kind = "namespaces.create" as never;
    expect((await execute()).result).toEqual({ ok: true });
    await f.history!.verify();
  },
);
it.each(administration)(
  "routes the outer $kind service through one captured root",
  async ({ kind, input }) => {
    const f = await fixture();
    const result =
      kind === "namespaces.rename"
        ? await service.rename(f.db, value, "n", input.body)
        : kind === "namespaces.remove"
          ? await service.remove(f.db, value, "n")
          : await service.setDefault(f.db, value, "other");
    expect(result).toEqual({ ok: true });
    const runs = f.history!.groups;
    expect(runs).toHaveLength(1);
    expect(runs[0].invocation).toMatchObject({ kind, input });
    await f.history!.verify();
  },
);
it.each(
  administration.flatMap((test) =>
    ["sql", "enter", "leave", "publication", "commit"].map((stage) => ({ ...test, stage })),
  ),
)("rolls back $kind after $stage and permits a fresh root", async ({ kind, input, stage }) => {
  const f = await fixture(),
    before = await f.state(),
    options = { ...f.options(), kind, input },
    failure = Error("SQLITE_CONSTRAINT: refused administration");
  if (stage === "sql")
    f.history!.after.leave = async (tx) => {
      await tx.run(sql`SELECT missing_column FROM namespace`);
    };
  if (stage === "enter" || stage === "leave")
    f.history!.after[stage] = async () => {
      throw failure;
    };
  if (stage === "publication")
    f.history!.publication.run = async () => {
      throw failure;
    };
  if (stage === "commit") {
    options.db = createDatabaseAdapter(Object.create(f.db), {
      read: (operation) => withReadTx(f.db, (tx) => operation(tx as unknown as DatabaseHandle)),
      write: (operation) =>
        withTx(f.db, async (tx) => {
          await operation(tx);
          throw failure;
        }),
    });
    bindCapturedServiceFixture(options.db);
  }
  const execute = prepareNamespaceAction(options);
  if (["enter", "leave", "publication"].includes(stage))
    await expect(execute()).rejects.toBe(failure);
  else await expect(execute()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  f.history!.after.enter = undefined;
  f.history!.after.leave = undefined;
  f.history!.publication.run = undefined;
  await prepareNamespaceAction({ ...f.options(), kind, input })();
  await f.history!.verify();
});
it.each(administration)("refuses missing targets for $kind", async ({ kind, input }) => {
  const f = await fixture(),
    before = await f.state();
  await expect(
    prepareNamespaceAction({
      ...f.options(),
      kind,
      input: { ...input, args: { namespaceId: "missing" } },
    })(),
  ).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
it("permits duplicate namespace names and records a repeated name", async () => {
  const f = await fixture();
  await prepareNamespaceAction({
    ...f.options(),
    kind: "namespaces.rename",
    input: { args: { namespaceId: "n" }, body: { name: " Other " } },
  })();
  expect((await f.db.values(sql`SELECT name FROM namespace WHERE id='n'`))[0][0]).toBe("Other");
  await f.history!.verify();
});

it.each(["namespaces.rename", "namespaces.setDefault"] as const)(
  "records unchanged values for %s without clocks or IDs",
  async (kind) => {
    const f = await fixture(),
      before = await f.state();
    const input =
      kind === "namespaces.rename"
        ? { args: { namespaceId: "n" }, body: { name: " Main " } }
        : { args: { namespaceId: "n" } };
    const { group } = await prepareNamespaceAction({ ...f.options(), kind, input })();
    expect((await f.state()).rows).toEqual(before.rows);
    expect(group.executions).toHaveLength(1);
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    await f.history!.verify();
  },
);
it("removes the final namespace and retains unplaced identity and local evidence", async () => {
  const f = await fixture(true, false, true),
    before = await f.local();
  expect(await service.remove(f.db, value, "n")).toEqual({ ok: true });
  expect(await f.db.values(sql`SELECT id FROM namespace`)).toHaveLength(0);
  expect(await f.db.values(sql`SELECT id FROM taskspace`)).toHaveLength(1);
  expect((await f.db.values(sql`SELECT id FROM taskspace`))[0][0]).toBe("unplaced");
  expect(await f.local()).toEqual(before);
  await f.history!.verify();
});
it("does not change the default when removing a nondefault namespace", async () => {
  const f = await fixture();
  await service.remove(f.db, value, "other");
  const rows = await f.db.values(sql`SELECT id,is_default FROM namespace`);
  expect(rows).toHaveLength(1);
  expect([rows[0][0], rows[0][1]]).toEqual(["n", 1]);
  await f.history!.verify();
});
