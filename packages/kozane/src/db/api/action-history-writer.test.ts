import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import type { Tx } from "../../../../core/src/database.js";
import {
  publishOriginActionHistory,
  type OriginHistoryPublication,
} from "../../../../core/src/actions/history-writer.js";
import { configureActionConnection } from "../../../../core/src/actions/connection.js";
import {
  originHistoryWriterFixture as fixture,
  captureHistoryWriterState as state,
} from "../../test-utils/action-history-writer.js";

it("publishes real nested groups, no-effect children and intermediate effects with exact original bindings", async () => {
  const f = await fixture(),
    output = await f.run();
  expect(output.result).toBe("finished");
  expect(
    (await f.db.values(sql`SELECT id,root_id,parent_id,contract_ver FROM action ORDER BY seq`)).map(
      (row) => [row[0], row[1], row[2], row[3]],
    ),
  ).toEqual(output.executions.map((entry) => [entry.id, output.invocation.id, entry.parentId, 1]));
  const original = await f.db.values(
    sql`SELECT generated FROM action WHERE id=${output.invocation.id}`,
  );
  const execution = await f.db.values(
    sql`SELECT generated FROM action_execution WHERE execution_ord=0`,
  );
  expect(JSON.parse(String(original[0][0]))).toEqual(output.generated);
  expect(JSON.parse(String(execution[0][0]))).toEqual(output.executions[0].generated);
  expect(
    (await f.db.values(sql`SELECT ord,action_id,op FROM action_effect ORDER BY ord`)).map((row) => [
      row[0],
      row[1],
      row[2],
    ]),
  ).toEqual([
    [0, output.invocation.id, "U"],
    [1, output.executions[2].id, "U"],
    [2, output.executions[2].id, "I"],
    [3, output.executions[2].id, "D"],
    [4, output.invocation.id, "U"],
  ]);
  expect((await f.db.values(sql`SELECT complete FROM action_effect_set`))[0][0]).toBe(1);
  expect(
    (
      await f.db.values(sql`SELECT root_id,next_ord,next_execution_ord,mode FROM action_context`)
    )[0],
  ).toMatchObject({ 0: null, 1: 0, 2: 0, 3: "record" });
  expect(
    (await f.db.values(sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`))[0],
  ).toMatchObject({ 0: "9223372036854775807", 1: "-9223372036854775808" });
});
it("publishes no-effect roots and retains earlier completed groups", async () => {
  const f = await fixture();
  await f.run();
  const before = await state(f.db);
  const output = await f.run({ empty: true });
  expect(output.executions).toHaveLength(2);
  expect(
    (
      await f.db.values(sql`SELECT count(*) FROM action_effect WHERE effect_set_id='run-2-set'`)
    )[0][0],
  ).toBe(0);
  const after = await state(f.db);
  for (const name of ["action", "action_execution", "action_effect_set", "action_effect"])
    for (const row of before[name] as unknown[]) expect(after[name]).toContain(row);
});
it("publishes local image bookkeeping in the owning transaction", async () => {
  const f = await fixture();
  await f.run({
    publish: async (tx) => {
      await tx.run(
        sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at) VALUES('00000000-0000-4000-8000-000000000001.svg',3,${"a".repeat(64)},'pending',9007199254740993)`,
      );
    },
  });
  expect(
    (await f.db.values(sql`SELECT CAST(created_at AS TEXT) FROM local_image_upload`))[0][0],
  ).toBe("9007199254740993");
});

it("retains exact large sequences without decoding them as JavaScript numbers", async () => {
  const f = await fixture();
  await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  await f.run();
  expect(
    (await f.db.values(sql`SELECT CAST(seq AS TEXT) FROM action ORDER BY seq`)).map(
      (row) => row[0],
    ),
  ).toEqual(["9007199254740993", "9007199254740994", "9007199254740995"]);
});

it("owns metadata, executions and effects before the local publisher can mutate its source", async () => {
  const f = await fixture();
  let source: any;
  await f.run({
    mutate: (input) => {
      source = input;
    },
    publish: async () => {
      source.deviceId = "Changed";
      source.invocation.input.changed = true;
      source.generated.extra = { type: "clock", value: 99 };
      source.executions[1].input.changed = true;
      source.effects[0].after.name = ["text", "Changed"];
      await Promise.resolve();
      source.effects.length = 0;
    },
  });
  expect((await f.db.values(sql`SELECT count(*) FROM action WHERE device_id='device'`))[0][0]).toBe(
    3,
  );
  expect((await f.db.values(sql`SELECT input FROM action WHERE parent_id IS NULL`))[0][0]).toBe(
    "{}",
  );
  expect((await f.db.values(sql`SELECT count(*) FROM action_effect`))[0][0]).toBe(5);
});
it.each([
  "omitted-effects",
  "order-gap",
  "unknown-action",
  "wrong-execution",
  "wrong-contract",
  "missing-child-binding",
  "incomplete-key",
  "incomplete-row",
  "changed-before",
  "changed-primary-key",
  "local-table",
  "invalid-encoding",
  "old-schema",
  "empty-executions",
  "duplicate-set",
])("refuses %s capture and rolls back all application and history writes", async (fault) => {
  const f = await fixture();
  await f.run();
  const before = await state(f.db);
  await expect(
    f.run({
      mutate: (input) => {
        if (fault === "omitted-effects") input.effects.pop();
        if (fault === "order-gap") input.effects[0].ord = 1;
        if (fault === "unknown-action") input.effects[0].actionId = "missing";
        if (fault === "wrong-execution") input.effects[0].executionOrd = 99;
        if (fault === "wrong-contract") input.executions[1].contractVersion = 2;
        if (fault === "missing-child-binding") input.executions[0].generated = {};
        if (fault === "incomplete-key") input.effects[0].key = {};
        if (fault === "incomplete-row") delete input.effects[0].after.name;
        if (fault === "changed-before") input.effects[0].before.name = ["text", "Different"];
        if (fault === "changed-primary-key") input.effects[0].after.id = ["text", "Different"];
        if (fault === "local-table") input.effects[0].table = "taskspace_local";
        if (fault === "invalid-encoding")
          input.effects[0].after.name = ["real", "7ff0000000000000"];
        if (fault === "old-schema") input.schemaVersion = 39;
        if (fault === "empty-executions") input.executions = [];
        if (fault === "duplicate-set") input.id = "run-1-set";
      },
    }),
  ).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
});
it.each([
  "throw",
  "context",
  "extra-action",
  "sequence",
  "shared-row",
  "schema",
  "migration",
  "temporary-schema",
  "connection",
])("rolls back local publication after %s tampering", async (fault) => {
  const f = await fixture();
  await f.run();
  const before = await state(f.db);
  await expect(
    f.run({
      publish: async (tx) => {
        await tx.run(
          sql`INSERT INTO taskspace_local VALUES('new','Must roll back','workspace_relative',0)`,
        );
        if (fault === "throw") throw new Error("publication refused");
        if (fault === "context") await tx.run(sql`UPDATE action_context SET mode='restore'`);
        if (fault === "extra-action")
          await tx.run(
            sql`INSERT INTO action(id,root_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES('extra','extra','root',1,'{}','{}','1:0','d','e',40)`,
          );
        if (fault === "sequence")
          await tx.run(sql`UPDATE sqlite_sequence SET seq=9007199254740993 WHERE name='action'`);
        if (fault === "shared-row") await tx.run(sql`UPDATE namespace SET name='Tampered'`);
        if (fault === "schema") await tx.run(sql`DROP TRIGGER action_original_update`);
        if (fault === "migration")
          await tx.run(
            sql`UPDATE __drizzle_migrations SET hash='tampered' WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)`,
          );
        if (fault === "temporary-schema") await tx.run(sql`CREATE TEMP TABLE unexpected(id TEXT)`);
        if (fault === "connection") await tx.run(sql`PRAGMA recursive_triggers=OFF`);
      },
    }),
  ).rejects.toThrow();
  await configureActionConnection((query) => f.db.values(sql.raw(query)));
  expect(await state(f.db)).toEqual(before);
  await f.run({ empty: true });
});
it("preserves application, history and local evidence after a failed outer commit and permits a fresh retry", async () => {
  const f = await fixture();
  await f.run();
  const before = await state(f.db);
  await expect(f.run({ commitFailure: true })).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
  await f.run({ empty: true });
});
it("owns invocation data and refuses accessors without invoking them", async () => {
  const f = await fixture(),
    getter = vi.fn(() => "U"),
    before = await state(f.db);
  await expect(
    f.run({
      mutate: (input) =>
        Object.defineProperty(input.effects[0], "op", { enumerable: true, get: getter }),
    }),
  ).rejects.toThrow();
  expect(getter).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});
it("refuses a root database handle instead of an owning transaction", async () => {
  const f = await fixture();
  await expect(
    publishOriginActionHistory(f.db as unknown as Tx, {} as OriginHistoryPublication),
  ).rejects.toThrow("owning transaction");
});
