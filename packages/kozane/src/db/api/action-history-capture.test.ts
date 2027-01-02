import { expect, it, vi } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import { migrations } from "../../../../core/src/generated/migrations.js";
import { withTx, type Tx } from "../../../../core/src/database.js";
import {
  createActionHistoryCaptureHooks,
  type ActionHistoryCaptureOptions,
} from "../../../../core/src/actions/history-capture.js";
import {
  runActionGroup,
  type ActionFrameAccess,
  type ActionGroupResult,
} from "../../../../core/src/actions/execution.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import {
  defineActionRegistry,
  type ActionHandlerContext,
} from "../../../../core/src/actions/registry.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import { configureActionConnection } from "../../../../core/src/actions/connection.js";
import { createRowProjection } from "../../../../core/src/actions/projection.js";
import { withActionReplayTransaction } from "../../../../core/src/actions/replay.js";
import type { OriginHistoryPublication } from "../../../../core/src/actions/history-writer.js";
import {
  originHistoryWriterFixture as fixture,
  captureHistoryWriterState as state,
  captureHistorySharedRows,
  captureHistoryWriterTransactionState as transactionState,
} from "../../test-utils/action-history-writer.js";

const options: ActionHistoryCaptureOptions = {
  id: "automatic-set",
  source: "origin",
  deviceId: "device",
  epochId: "epoch",
  hlc: "1:0",
  schemaVersion: migrations.at(-1)!.idx,
};
const contextName = "kozane_action_capture_context";
type Context = { db: Tx; actions: ActionFrameAccess };
type Work = (execution: ActionHandlerContext<Context>, raw: Tx) => Promise<unknown>;
async function custom(
  work: Work,
  configuration: {
    child?: Work;
    afterLeave?: (tx: Tx, parentId: string | null) => Promise<void>;
    complete?: (group: ActionGroupResult) => ActionGroupResult;
    publish?: (tx: Tx, publication: OriginHistoryPublication) => Promise<void>;
    metadata?: ActionHistoryCaptureOptions;
    hooks?: ReturnType<typeof createActionHistoryCaptureHooks>;
  } = {},
) {
  const f = await fixture();
  const hooks =
    configuration.hooks ??
    createActionHistoryCaptureHooks(configuration.metadata ?? options, configuration.publish);
  let raw: Tx;
  let allocated = 0;
  const registry = defineActionRegistry<{ root: unknown; child: unknown }, Context>({
    contractVersion: 1,
    schemaVersions: [migrations.at(-1)!.idx],
    definitions: {
      root: {
        eligibility: "syncable",
        prepare: (input) => input,
        replay: (_input, execution) => work(execution, raw),
      },
      child: {
        eligibility: "syncable",
        prepare: (input) => input,
        replay: (_input, execution) =>
          configuration.child?.(execution, raw) ?? Promise.resolve("noop"),
      },
    },
  });
  const run = () =>
    runActionGroup({
      db: f.db,
      registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: { id: "automatic-root", kind: "root", contractVersion: 1, input: {} },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => `child-${++allocated}`,
        now: () => 1700000000,
      }),
      createContext: (actions, db) => ({ actions, db }),
      enter: async (tx, entry) => {
        raw = tx;
        await hooks.enter(tx, entry);
      },
      leave: async (tx, id, parentId) => {
        await hooks.leave(tx, id, parentId);
        await configuration.afterLeave?.(tx, parentId);
      },
      complete: async (tx, group) => hooks.complete(tx, configuration.complete?.(group) ?? group),
    });
  return { ...f, run };
}
async function temporaryCount(db: Parameters<typeof state>[0]) {
  expect(
    (
      await db.values(
        sql`SELECT (SELECT count(*) FROM kozane_action_capture_context)+(SELECT count(*) FROM kozane_action_capture_effect)`,
      )
    )[0][0],
  ).toBe(0);
  return (await db.values(sql`SELECT count(*) FROM sqlite_temp_schema`))[0][0];
}
async function durableScope(tx: Tx) {
  return (
    await tx.values(
      sql`SELECT root_id,action_id,effect_set_id,device_id,epoch_id,CAST(schema_ver AS TEXT),phase FROM main.action_capture_scope`,
    )
  ).map((row) => [row[0], row[1], row[2], row[3], row[4], row[5], row[6]]);
}
it("records and publishes without per-action schema DDL", async () => {
  const statements: string[] = [];
  const hooks = createActionHistoryCaptureHooks(options);
  const dialect = new SQLiteAsyncDialect();
  const f = await custom(
    async ({ context }) => {
      await context.db.run(sql`UPDATE namespace SET name='Persistent' WHERE id='n'`);
    },
    {
      hooks: {
        ...hooks,
        enter: async (tx, entry) => {
          const run = tx.run.bind(tx);
          vi.spyOn(tx, "run").mockImplementation((query) => {
            statements.push(
              typeof query === "string" ? query : dialect.sqlToQuery(query.getSQL()).sql,
            );
            return run(query);
          });
          await hooks.enter(tx, entry);
        },
      },
    },
  );
  await f.run();
  expect(statements.length).toBeGreaterThan(0);
  expect(statements.filter((statement) => /^\s*(CREATE|DROP|ALTER)\b/i.test(statement))).toEqual(
    [],
  );
  expect(await temporaryCount(f.db)).toBe(0);
});

it("tracks durable nested handler ownership and publication then clears the scope", async () => {
  const observations: unknown[] = [];
  const f = await custom(
    async ({ context }) => {
      observations.push(await durableScope(context.db));
      await context.actions.dispatch(["child"], "child", {});
      observations.push(await durableScope(context.db));
    },
    {
      child: async ({ context }) => {
        observations.push(await durableScope(context.db));
      },
      publish: async (tx) => {
        observations.push(await durableScope(tx));
      },
    },
  );
  await f.run();
  expect(observations).toEqual([
    [
      [
        "automatic-root",
        "automatic-root",
        "automatic-set",
        "device",
        "epoch",
        String(migrations.at(-1)!.idx),
        "handler",
      ],
    ],
    [
      [
        "automatic-root",
        "child-1",
        "automatic-set",
        "device",
        "epoch",
        String(migrations.at(-1)!.idx),
        "handler",
      ],
    ],
    [
      [
        "automatic-root",
        "automatic-root",
        "automatic-set",
        "device",
        "epoch",
        String(migrations.at(-1)!.idx),
        "handler",
      ],
    ],
    [
      [
        "automatic-root",
        null,
        "automatic-set",
        "device",
        "epoch",
        String(migrations.at(-1)!.idx),
        "publication",
      ],
    ],
  ]);
  expect(await f.db.values(sql`SELECT 1 FROM action_capture_scope`)).toHaveLength(0);
});
it.each(["handler", "publication", "schema storage"] as const)(
  "rolls back forged durable %s scope",
  async (phase) => {
    const alter = async (tx: Tx) => {
      if (phase === "schema storage") {
        await tx.run(sql`PRAGMA ignore_check_constraints=ON`);
        await tx.run(
          sql`UPDATE action_capture_scope SET schema_ver=CAST(${String(options.schemaVersion)} AS BLOB)`,
        );
        await tx.run(sql`PRAGMA ignore_check_constraints=OFF`);
      } else await tx.run(sql`UPDATE action_capture_scope SET effect_set_id='forged'`);
    };
    const f = await custom(
      async (_execution, tx) => {
        if (phase !== "publication") await alter(tx);
      },
      { publish: phase === "publication" ? alter : undefined },
    );
    const before = await state(f.db);
    await expect(f.run()).rejects.toThrow("Durable capture scope");
    expect(await state(f.db)).toEqual(before);
  },
);
it("refuses a pre-existing durable scope before handler entry", async () => {
  const handler = vi.fn(async () => null),
    f = await custom(handler);
  await f.db.run(
    sql`INSERT INTO action_capture_scope VALUES(1,'foreign',NULL,'foreign-set','device','epoch',44,'between')`,
  );
  const before = await state(f.db);
  await expect(f.run()).rejects.toThrow("empty durable scope");
  expect(handler).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("automatically captures real nested service actions and publishes canonical origin history", async () => {
  const f = await fixture(),
    before = await state(f.db),
    result = await f.run({ capture: true });
  expect(result.executions).toHaveLength(3);
  expect(
    (await f.db.values(sql`SELECT ord,action_id,op FROM action_effect ORDER BY ord`)).map((row) => [
      row[0],
      row[1],
      row[2],
    ]),
  ).toEqual([
    [0, result.invocation.id, "U"],
    [1, result.executions[2].id, "U"],
    [2, result.executions[2].id, "I"],
    [3, result.executions[2].id, "D"],
    [4, result.invocation.id, "U"],
  ]);
  expect((await f.db.values(sql`SELECT count(*) FROM action_execution`))[0][0]).toBe(3);
  expect(await temporaryCount(f.db)).toBe(0);
  expect((await state(f.db)).schema).toEqual(before.schema);
  expect((await state(f.db)).card).toEqual(before.card);
  expect((await state(f.db)).taskspace_local).toEqual(before.taskspace_local);
});

it.each(["rebase", "authoritative"] as const)(
  "captures %s replay with changed child input and no manually supplied effects",
  async (source) => {
    const f = await fixture(),
      original = await f.run({ capture: true }),
      before = await state(f.db);
    const result = await f.run({
      capture: true,
      later: { source, original },
      skipNoop: true,
      childName: "Resolved",
    });
    expect(result.executions).toHaveLength(2);
    expect(
      (
        await f.db.values(
          sql`SELECT input,execution_ord FROM action_execution WHERE effect_set_id='run-2-set' AND action_id=${original.executions[2].id}`,
        )
      )[0],
    ).toMatchObject({ 0: '{"name":"Resolved"}', 1: 1 });
    expect((await state(f.db)).action).toEqual(before.action);
    expect((await state(f.db)).sequence).toEqual(before.sequence);
    expect(await temporaryCount(f.db)).toBe(0);
  },
);

it("captures no-effect roots and children with independent execution counters", async () => {
  const f = await fixture(),
    root = await f.run({ capture: true, empty: true });
  expect(root.executions).toHaveLength(2);
  expect((await f.db.values(sql`SELECT count(*) FROM action_effect`))[0][0]).toBe(0);
  await f.run({
    capture: true,
    later: { source: "authoritative", original: root },
    empty: true,
    skipNoop: true,
  });
  expect(
    (
      await f.db.values(sql`SELECT count(*) FROM action_execution WHERE effect_set_id='run-2-set'`)
    )[0][0],
  ).toBe(1);
  expect(await temporaryCount(f.db)).toBe(0);
});

it("captures insert, update and delete for every shared table, including complete composite keys", async () => {
  const inserts: Record<string, SQL> = {
    namespace: sql`INSERT INTO namespace VALUES('capture-n','Extra',0)`,
    scope: sql`INSERT INTO scope VALUES('capture-s','Extra scope')`,
    scope_area: sql`INSERT INTO scope_area(id,scope_id,namespace_id,width,height) VALUES('capture-area','capture-s','n',100,100)`,
    partition: sql`INSERT INTO partition(id,namespace_id,name) VALUES('capture-p','n','Extra')`,
    layer: sql`INSERT INTO layer(id,namespace_id,name) VALUES('capture-l','n','Extra')`,
    warp: sql`INSERT INTO warp(id,namespace_id) VALUES('capture-w','n')`,
    inventory: sql`INSERT INTO inventory(id,namespace_id,name) VALUES('capture-i','n','Box')`,
    taskspace: sql`INSERT INTO taskspace(id,namespace_id,scope_id,name,created_at,updated_at) VALUES('capture-t','n','capture-s','Task',42,43)`,
    card: sql`INSERT INTO card(id,partition_id,layer_id,taskspace_id,content,created_at,updated_at) VALUES('capture-c','p','l','capture-t','Full',42,43)`,
    glue: sql`INSERT INTO glue VALUES('capture-g')`,
    glue_rel: sql`INSERT INTO glue_rel VALUES('capture-g','capture-c')`,
    scope_rel: sql`INSERT INTO scope_rel VALUES('capture-s','capture-c')`,
  };
  const updates: Record<string, SQL> = {
    namespace: sql`UPDATE namespace SET name='Changed' WHERE id='capture-n'`,
    scope: sql`UPDATE scope SET name='Changed scope' WHERE id='capture-s'`,
    scope_area: sql`UPDATE scope_area SET width=200 WHERE id='capture-area'`,
    partition: sql`UPDATE partition SET name='Changed' WHERE id='capture-p'`,
    layer: sql`UPDATE layer SET position=2 WHERE id='capture-l'`,
    warp: sql`UPDATE warp SET pos_x=2 WHERE id='capture-w'`,
    inventory: sql`UPDATE inventory SET pos_x=2 WHERE id='capture-i'`,
    taskspace: sql`UPDATE taskspace SET name='Changed task' WHERE id='capture-t'`,
    card: sql`UPDATE card SET content='Changed' WHERE id='capture-c'`,
    glue: sql`UPDATE glue SET id=id WHERE id='capture-g'`,
    glue_rel: sql`UPDATE glue_rel SET glue_id=glue_id WHERE card_id='capture-c'`,
    scope_rel: sql`UPDATE scope_rel SET scope_id=scope_id WHERE scope_id='capture-s' AND card_id='capture-c'`,
  };
  const predicates: Record<string, string> = {
    namespace: "id='capture-n'",
    scope: "id='capture-s'",
    scope_area: "id='capture-area'",
    partition: "id='capture-p'",
    layer: "id='capture-l'",
    warp: "id='capture-w'",
    inventory: "id='capture-i'",
    taskspace: "id='capture-t'",
    card: "id='capture-c'",
    glue: "id='capture-g'",
    glue_rel: "card_id='capture-c'",
    scope_rel: "scope_id='capture-s' AND card_id='capture-c'",
  };
  let captured: OriginHistoryPublication | undefined;
  const f = await custom(
    async ({ context }) => {
      for (const table of sharedRecoveryPlan.loadOrder) await context.db.run(inserts[table.name]);
      for (const table of sharedRecoveryPlan.loadOrder) await context.db.run(updates[table.name]);
      for (const table of [...sharedRecoveryPlan.loadOrder].reverse())
        await context.db.run(
          sql.raw(`DELETE FROM "${table.name}" WHERE ${predicates[table.name]}`),
        );
    },
    {
      publish: async (tx, publication) => {
        captured = publication;
        const target = createRowProjection(
          sharedRecoveryPlan.loadOrder,
          publication.baseline,
        ).apply(publication.effects);
        const installed = await captureHistorySharedRows(tx);
        for (const table of sharedRecoveryPlan.loadOrder)
          target.verifyInstalledRows(
            table.name,
            installed.filter((row) => row.table === table.name).map((row) => row.row),
          );
      },
    },
  );
  const before = await withTx(f.db, captureHistorySharedRows);
  await f.run();
  expect(captured!.effects).toHaveLength(36);
  for (const table of sharedRecoveryPlan.loadOrder)
    expect(
      captured!.effects.filter((effect) => effect.table === table.name).map((effect) => effect.op),
    ).toEqual(["I", "U", "D"]);
  const composite = captured!.effects.find((effect) => effect.table === "scope_rel")!;
  expect(composite.key).toEqual({
    scope_id: ["text", "capture-s"],
    card_id: ["text", "capture-c"],
  });
  expect(await withTx(f.db, captureHistorySharedRows)).toEqual(before);
  expect(await temporaryCount(f.db)).toBe(0);
});

it("supplies immutable captured rows without temporary objects and clears buffers after publication", async () => {
  let observed: OriginHistoryPublication | undefined;
  const f = await custom(
    async ({ context }) => {
      await context.db.run(sql`UPDATE namespace SET name='Changed' WHERE id='n'`);
    },
    {
      publish: async (tx, publication) => {
        observed = publication;
        expect((await tx.values(sql`SELECT count(*) FROM sqlite_temp_schema`))[0][0]).toBe(0);
        expect(
          (await tx.values(sql`SELECT count(*) FROM kozane_action_capture_effect`))[0][0],
        ).toBe(1);
        expect(Object.isFrozen(publication)).toBe(true);
        expect(Object.isFrozen(publication.effects)).toBe(true);
        expect(Object.isFrozen(publication.effects[0].after)).toBe(true);
        await tx.run(
          sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at) VALUES('00000000-0000-4000-8000-000000000001.svg',3,${"a".repeat(64)},'pending',9007199254740993)`,
        );
      },
    },
  );
  await f.run();
  expect(observed!.effects).toHaveLength(1);
  expect(
    (await f.db.values(sql`SELECT CAST(created_at AS TEXT) FROM local_image_upload`))[0][0],
  ).toBe("9007199254740993");
});

it("captures finite REAL bits, blobs, nulls and embedded-NUL UTF-8 without driver conversion", async () => {
  const f = await custom(async ({ context }) => {
    await context.db.run(sql`UPDATE namespace SET name=X'00ff7f' WHERE id='n'`);
    await context.db.run(
      sql`UPDATE card SET width=CAST('0.1' AS REAL),pos_x=9223372036854775807 WHERE id='retained'`,
    );
    await context.db.run(sql`UPDATE namespace SET name='Final'||char(0)||'🪁' WHERE id='n'`);
  });
  await f.run();
  const images = (await f.db.values(sql`SELECT after_image FROM action_effect ORDER BY ord`)).map(
    (row) => JSON.parse(String(row[0])),
  );
  expect(images[0].name).toEqual(["blob", "00ff7f"]);
  expect(images[1].width).toEqual(["real", "3fb999999999999a"]);
  expect(images[1].pos_x).toEqual(["integer", "9223372036854775807"]);
  expect(images[1].inventory_id).toEqual(["null"]);
  expect(images[2].name).toEqual(["text", "Final\0🪁"]);
});

it("captures FK actions and intermediate business-trigger rows in physical order", async () => {
  const f = await custom(async ({ context }) => {
    await context.db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('i','n','Box')`);
    await context.db.run(
      sql`UPDATE card SET inventory_id='i',inventory_slot=0 WHERE id='retained'`,
    );
    await context.db.run(sql`DELETE FROM inventory WHERE id='i'`);
  });
  await f.run();
  const rows = (
    await f.db.values(sql`SELECT ord,tbl,after_image FROM action_effect ORDER BY ord`)
  ).map((row) => ({
    ord: row[0],
    table: row[1],
    after: row[2] === null ? null : JSON.parse(String(row[2])),
  }));
  expect(rows.map((row) => row.ord)).toEqual(rows.map((_, ord) => ord));
  const card = rows.filter((row) => row.table === "card");
  expect(
    card.some(
      (row) =>
        JSON.stringify(row.after.inventory_id) === '["null"]' &&
        JSON.stringify(row.after.inventory_slot) === '["integer","0"]',
    ),
  ).toBe(true);
  expect(card.at(-1)!.after.inventory_slot).toEqual(["null"]);
  expect(
    (await f.db.values(sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`))[0],
  ).toMatchObject({ 0: "9223372036854775807", 1: "-9223372036854775808" });
});

it.each(["nonfinite-real", "invalid-utf8"])(
  "refuses cancelled %s intermediate values and rolls back the root",
  async (fault) => {
    const f = await custom(async ({ context }, raw) => {
        if (fault === "nonfinite-real")
          await raw.run(sql`UPDATE card SET width=1e999 WHERE id='retained'`);
        else await raw.run(sql`UPDATE namespace SET name=CAST(X'ff' AS TEXT) WHERE id='n'`);
        await context.db.run(sql`UPDATE card SET width=NULL WHERE id='retained'`);
        await context.db.run(sql`UPDATE namespace SET name='Recovered' WHERE id='n'`);
      }),
      before = await state(f.db);
    await expect(f.run()).rejects.toThrow();
    expect(await state(f.db)).toEqual(before);
    expect(await temporaryCount(f.db)).toBe(0);
  },
);

it.each([
  "drop-guard",
  "replace-guard",
  "context",
  "counter",
  "history",
  "migration",
  "primary-key",
  "ignored-insert",
  "ignored-update",
  "replacement-insert",
  "connection",
])("refuses %s interference and restores persistent capture buffers on rollback", async (fault) => {
  const f = await custom(async ({ context }, raw) => {
      await context.db.run(sql`UPDATE namespace SET name='Before failure' WHERE id='n'`);
      if (fault === "drop-guard")
        await raw.run(sql`DROP TRIGGER main.kozane_action_capture_namespace_U`);
      if (fault === "replace-guard") {
        await raw.run(sql`DROP TRIGGER main.kozane_action_capture_namespace_U`);
        await raw.run(
          sql`CREATE TRIGGER kozane_action_capture_namespace_U BEFORE UPDATE ON namespace BEGIN SELECT 1; END`,
        );
      }
      if (fault === "context")
        await raw.run(sql`UPDATE main.kozane_action_capture_context SET action_id='unknown'`);
      if (fault === "counter")
        await raw.run(sql`UPDATE main.kozane_action_capture_context SET next_ord=99`);
      if (fault === "history")
        await raw.run(
          sql`INSERT INTO action(id,root_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES('extra','extra','root',1,'{}','{}','1:0','d','e',40)`,
        );
      if (fault === "migration")
        await raw.run(
          sql`UPDATE __drizzle_migrations SET id=99 WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)`,
        );
      if (fault === "primary-key")
        await raw.run(sql`UPDATE namespace SET id='changed' WHERE id='n'`);
      if (fault === "connection") await raw.run(sql`PRAGMA recursive_triggers=OFF`);
      if (fault === "ignored-insert")
        await raw.run(sql`INSERT OR IGNORE INTO namespace VALUES('n','Skipped',0)`);
      if (fault === "ignored-update") {
        await raw.run(
          sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('other','n','Other',0)`,
        );
        await raw.run(sql`UPDATE OR IGNORE layer SET name='Base' WHERE id='other'`);
      }
      if (fault === "replacement-insert")
        await raw.run(sql`INSERT OR REPLACE INTO namespace VALUES('n','Replaced',1)`);
    }),
    before = await state(f.db);
  await expect(f.run()).rejects.toThrow();
  await configureActionConnection((query) => f.db.values(sql.raw(query)));
  expect(await state(f.db)).toEqual(before);
  expect(await temporaryCount(f.db)).toBe(0);
});

it.each(["parent-during-child", "child-after-return"])(
  "refuses effect attribution to %s even if the marker is restored",
  async (fault) => {
    const f = await custom(
        async ({ context }, raw) => {
          const child = await context.actions.dispatch(["child"], "child", {});
          if (fault === "child-after-return") {
            await raw.run(
              sql`UPDATE main.${sql.identifier(contextName)} SET action_id=${child.id},execution_ord=1`,
            );
            await context.db.run(sql`UPDATE namespace SET name='Forged child' WHERE id='n'`);
            await raw.run(
              sql`UPDATE main.${sql.identifier(contextName)} SET action_id=${context.actions.id},execution_ord=0`,
            );
          }
        },
        {
          child: async ({ context }, raw) => {
            if (fault === "parent-during-child") {
              await raw.run(
                sql`UPDATE main.${sql.identifier(contextName)} SET action_id=${context.actions.parentId},execution_ord=0`,
              );
              await context.db.run(sql`UPDATE namespace SET name='Forged parent' WHERE id='n'`);
              await raw.run(
                sql`UPDATE main.${sql.identifier(contextName)} SET action_id=${context.actions.id},execution_ord=1`,
              );
            }
          },
        },
      ),
      before = await state(f.db);
    const failure = await f.run().then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(failure).toBeInstanceOf(Error);
    const messages: string[] = [];
    let cause = failure;
    while (cause instanceof Error) {
      messages.push(cause.message);
      cause = cause.cause;
    }
    expect(messages.join("\n")).toMatch(
      /active handler|attribution differs|differs from its handler/,
    );
    expect(await state(f.db)).toEqual(before);
    expect(await temporaryCount(f.db)).toBe(0);
  },
);

it("refuses shared SQL after root leave", async () => {
  const f = await custom(
      async ({ context }) =>
        context.db.run(sql`UPDATE namespace SET name='During handler' WHERE id='n'`),
      {
        afterLeave: async (tx, parent) => {
          if (parent === null) await tx.run(sql`UPDATE namespace SET name='Too late' WHERE id='n'`);
        },
      },
    ),
    before = await state(f.db);
  await expect(f.run()).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
  expect(await temporaryCount(f.db)).toBe(0);
});

it.each(["missing-execution", "changed-input"])(
  "refuses %s completion receipts that differ from handler entry",
  async (fault) => {
    const f = await custom(
        async ({ context }) => {
          await context.actions.child(["child"], "child", {});
        },
        {
          complete: (group) => {
            const copy = structuredClone(group) as any;
            if (fault === "missing-execution") copy.executions.pop();
            else copy.executions[1].input = { changed: true };
            return copy;
          },
        },
      ),
      before = await state(f.db);
    await expect(f.run()).rejects.toThrow();
    expect(await state(f.db)).toEqual(before);
    expect(await temporaryCount(f.db)).toBe(0);
  },
);

it.each(["publication", "commit"])(
  "rolls back automatic capture after failed %s and permits fresh hooks",
  async (fault) => {
    const f = await fixture(),
      before = await state(f.db);
    await expect(
      f.run({
        capture: true,
        commitFailure: fault === "commit",
        publish:
          fault === "publication"
            ? async (tx) => {
                await tx.run(
                  sql`INSERT INTO taskspace_local VALUES('failed','Must roll back','workspace_relative',0)`,
                );
                throw new Error("publication refused");
              }
            : undefined,
      }),
    ).rejects.toThrow();
    expect(await state(f.db)).toEqual(before);
    expect(await temporaryCount(f.db)).toBe(0);
    await f.run({ capture: true, empty: true });
  },
);

it("preserves earlier replay roots and clears failed capture buffers before a savepoint retry", async () => {
  const f = await fixture(),
    original = await f.run({ capture: true }),
    before = await state(f.db);
  await withActionReplayTransaction(f.db, async (session) => {
    await f.run({ capture: true, later: { source: "rebase", original, session }, skipNoop: true });
    const prior = await transactionState(session.db);
    await expect(
      f.run({
        capture: true,
        later: { source: "authoritative", original, session },
        publish: async (tx) => {
          await tx.run(
            sql`INSERT INTO taskspace_local VALUES('failed','Must roll back','workspace_relative',0)`,
          );
          throw new Error("publication refused");
        },
      }),
    ).rejects.toThrow("publication refused");
    expect(await transactionState(session.db)).toEqual(prior);
    expect((await session.db.values(sql`SELECT count(*) FROM sqlite_temp_schema`))[0][0]).toBe(0);
    await f.run({
      capture: true,
      later: { source: "authoritative", original, session },
      empty: true,
      skipNoop: true,
    });
  });
  expect(
    (await f.db.values(sql`SELECT id FROM action_effect_set ORDER BY id`)).map((row) => row[0]),
  ).toEqual(["run-1-set", "run-2-set", "run-4-set"]);
  expect((await state(f.db)).action).toEqual(before.action);
  expect((await state(f.db)).sequence).toEqual(before.sequence);
});

it("rolls back live capture guards after unbound replay admission and permits a fresh root", async () => {
  const f = await fixture(),
    original = await f.run({ capture: true, empty: true }),
    before = await state(f.db);
  await withActionReplayTransaction(f.db, async (session) => {
    await expect(
      f.run({ capture: true, later: { source: "rebase", original, session } }),
    ).rejects.toThrow();
    expect(await transactionState(session.db)).toEqual(before);
    expect((await session.db.values(sql`SELECT count(*) FROM sqlite_temp_schema`))[0][0]).toBe(0);
    await f.run({ capture: true, later: { source: "rebase", original, session }, empty: true });
  });
  expect((await f.db.values(sql`SELECT count(*) FROM action_effect_set`))[0][0]).toBe(2);
  expect(await temporaryCount(f.db)).toBe(0);
});

it("refuses reused capture hooks after rollback", async () => {
  const hooks = createActionHistoryCaptureHooks(options),
    f = await custom(
      async () => {
        throw new Error("handler refused");
      },
      { hooks },
    );
  await expect(f.run()).rejects.toThrow("handler refused");
  await expect(f.run()).rejects.toThrow("one owning transaction attempt");
  expect(await temporaryCount(f.db)).toBe(0);
});

it("preserves preexisting temporary objects in the owning transaction and refuses capture entry", async () => {
  const f = await fixture(),
    before = await state(f.db),
    hooks = createActionHistoryCaptureHooks(options);
  await withTx(f.db, async (tx) => {
    await tx.run(sql`CREATE TEMP TABLE existing(id TEXT)`);
    await expect(
      hooks.enter(tx, {
        id: "direct-root",
        kind: "root",
        contractVersion: 1,
        input: {},
        parentId: null,
        executionOrd: 0,
      }),
    ).rejects.toThrow();
    expect(
      (await tx.values(sql`SELECT name FROM sqlite_temp_schema`)).map((row) => row[0]),
    ).toEqual(["existing"]);
    await tx.run(sql`DROP TABLE temp.existing`);
  });
  expect(await state(f.db)).toEqual(before);
});

it.each(["context insert", "handler entry", "effect cleanup", "context cleanup"])(
  "refuses silently suppressed buffer %s and rolls back the entire publication",
  async (fault) => {
    const f = await fixture(),
      before = await state(f.db),
      publish = vi.fn(async () => {}),
      hooks = createActionHistoryCaptureHooks(options, publish),
      dialect = new SQLiteAsyncDialect();
    await expect(
      withTx(f.db, async (tx) => {
        await configureActionConnection((query) => tx.values(sql.raw(query)));
        const owner = new Proxy(tx, {
          get(target, property) {
            if (property === "run")
              return (query: SQL) => {
                const statement = dialect.sqlToQuery(query).sql;
                if (
                  (fault === "context insert" &&
                    statement.startsWith('INSERT INTO main."kozane_action_capture_context"')) ||
                  (fault === "handler entry" &&
                    statement.startsWith(
                      'UPDATE main."kozane_action_capture_context" SET action_id=',
                    )) ||
                  (fault === "effect cleanup" &&
                    statement === 'DELETE FROM main."kozane_action_capture_effect"') ||
                  (fault === "context cleanup" &&
                    statement.startsWith('DELETE FROM main."kozane_action_capture_context"'))
                )
                  return Promise.resolve();
                return target.run(query);
              };
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        const invocation = { id: "direct-root", kind: "root", contractVersion: 1, input: {} };
        const entry = { ...invocation, parentId: null, executionOrd: 0 };
        await hooks.enter(owner, entry);
        await owner.run(sql`UPDATE namespace SET name='Captured' WHERE id='n'`);
        await hooks.leave(owner, invocation.id, null);
        await hooks.complete(owner, {
          result: null,
          invocation,
          generated: {},
          executions: [{ ...entry, generated: {} }],
        });
      }),
    ).rejects.toThrow();
    expect(publish).toHaveBeenCalledTimes(fault.endsWith("cleanup") ? 1 : 0);
    expect(await state(f.db)).toEqual(before);
    expect(await temporaryCount(f.db)).toBe(0);
  },
);

it("rolls back captured rows after a caught handler SQL failure", async () => {
  const f = await custom(async ({ context }) => {
      await context.db.run(sql`UPDATE namespace SET name='Before error' WHERE id='n'`);
      try {
        await context.db.run(sql`UPDATE namespace SET unknown_column='Bad' WHERE id='n'`);
      } catch {}
    }),
    before = await state(f.db);
  await expect(f.run()).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
  expect(await temporaryCount(f.db)).toBe(0);
});

it("settles outstanding children before rolling back capture installation", async () => {
  const f = await custom(async ({ context }) => {
      void context.actions.child(["child"], "child", {});
    }),
    before = await state(f.db);
  await expect(f.run()).rejects.toThrow("outstanding work");
  expect(await state(f.db)).toEqual(before);
  expect(await temporaryCount(f.db)).toBe(0);
});

it("refuses migration metadata changes in local publication even when schema identity still matches", async () => {
  const f = await custom(
      async ({ context }) => {
        await context.db.run(sql`UPDATE namespace SET name='Changed' WHERE id='n'`);
      },
      {
        publish: async (tx) => {
          await tx.run(
            sql`UPDATE __drizzle_migrations SET id=99 WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)`,
          );
        },
      },
    ),
    before = await state(f.db);
  await expect(f.run()).rejects.toThrow("schema or migrations");
  expect(await state(f.db)).toEqual(before);
  expect(await temporaryCount(f.db)).toBe(0);
});

it("owns metadata and refuses getter-based capture options without invoking them", async () => {
  const metadata = { ...options },
    hooks = createActionHistoryCaptureHooks(metadata);
  metadata.id = "changed";
  metadata.deviceId = "changed";
  metadata.source = "rebase";
  const f = await custom(async () => {}, { hooks });
  await f.run();
  expect((await f.db.values(sql`SELECT device_id FROM action`))[0][0]).toBe("device");
  expect((await f.db.values(sql`SELECT id,source FROM action_effect_set`))[0]).toMatchObject({
    0: "automatic-set",
    1: "origin",
  });
  const getter = vi.fn(() => options.id),
    invalid = Object.defineProperty({ ...options }, "id", { enumerable: true, get: getter });
  expect(() => createActionHistoryCaptureHooks(invalid)).toThrow();
  expect(getter).not.toHaveBeenCalled();
});

it("keeps ordinary application writes outside capture scopes unstamped", async () => {
  const f = await fixture();
  await f.db.run(sql`UPDATE namespace SET name='Ordinary' WHERE id='n'`);
  expect((await f.db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(0);
  expect(await temporaryCount(f.db)).toBe(0);
});

it.each([
  "effect update",
  "effect delete",
  "context delete",
  "context identity",
  "forged publication",
])("refuses persistent %s tampering and rolls back", async (fault) => {
  const f = await custom(async ({ context }, raw) => {
    await context.db.run(sql`UPDATE namespace SET name='Before tamper' WHERE id='n'`);
    if (fault === "effect update")
      await raw.run(sql`UPDATE kozane_action_capture_effect SET action_id='forged'`);
    if (fault === "effect delete") await raw.run(sql`DELETE FROM kozane_action_capture_effect`);
    if (fault === "context delete") await raw.run(sql`DELETE FROM kozane_action_capture_context`);
    if (fault === "context identity")
      await raw.run(sql`UPDATE kozane_action_capture_context SET effect_set_id='forged'`);
    if (fault === "forged publication") {
      await raw.run(
        sql`UPDATE kozane_action_capture_context SET action_id=NULL,execution_ord=NULL`,
      );
      await raw.run(sql`UPDATE action_capture_scope SET action_id=NULL,phase='publication'`);
      await raw.run(sql`DELETE FROM kozane_action_capture_effect`);
    }
  });
  const before = await state(f.db);
  await expect(f.run()).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
  expect(await temporaryCount(f.db)).toBe(0);
});

it("detects a protected write hidden in the change-count slack of an ignored insert", async () => {
  const f = await custom(async (_execution, raw) => {
      // The ignored insert records an effect without writing its row, one change short.
      await raw.run(sql`INSERT OR IGNORE INTO namespace VALUES('n','Skipped',0)`);
      await raw.run(
        sql`UPDATE __drizzle_migrations SET id=99 WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)`,
      );
    }),
    before = await state(f.db);
  await expect(f.run()).rejects.toThrow("Capture changed protected history or schema");
  expect(await state(f.db)).toEqual(before);
  expect(await temporaryCount(f.db)).toBe(0);
});

it("reads retained history a fixed number of times for each captured root", async () => {
  const reads: string[] = [];
  const hooks = createActionHistoryCaptureHooks(options);
  const dialect = new SQLiteAsyncDialect();
  const f = await custom(
    async ({ context }) => {
      for (const n of [1, 2, 3]) await context.actions.dispatch([`child-${n}`], "child", {});
    },
    {
      child: ({ context }) =>
        context.db.run(sql`UPDATE namespace SET name=name||'.' WHERE id='n'`) as Promise<unknown>,
      hooks: {
        ...hooks,
        enter: async (tx, entry) => {
          if (entry.parentId === null) {
            const values = tx.values.bind(tx);
            vi.spyOn(tx, "values").mockImplementation(((query: SQL) => {
              const statement = dialect.sqlToQuery(query.getSQL()).sql;
              if (/FROM "action_execution"/.test(statement)) reads.push(statement);
              return values(query);
            }) as typeof tx.values);
          }
          await hooks.enter(tx, entry);
        },
      },
    },
  );
  await f.run();
  // Entry, completion, and publication before and after its local callback. Handler
  // boundaries must not add reads, or every nested action would rescan all history.
  expect(reads).toHaveLength(4);
});
