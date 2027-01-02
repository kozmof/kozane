import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { migrations } from "../../../../core/src/generated/migrations.js";
import type { Tx } from "../../../../core/src/database.js";
import {
  publishLaterActionHistory,
  type LaterHistoryPublication,
} from "../../../../core/src/actions/history-writer.js";
import { withActionReplayTransaction } from "../../../../core/src/actions/replay.js";
import { configureActionConnection } from "../../../../core/src/actions/connection.js";
import {
  originHistoryWriterFixture as fixture,
  captureHistoryWriterState as state,
  captureHistoryWriterTransactionState as transactionState,
} from "../../test-utils/action-history-writer.js";

it.each(["rebase", "authoritative"] as const)(
  "publishes %s replay with changed child inputs and skipped executions while preserving originals",
  async (source) => {
    const f = await fixture(),
      original = await f.run(),
      before = await state(f.db);
    const later = await f.run({
      later: { source, original },
      skipNoop: true,
      childName: "Resolved child",
    });
    expect(later.executions.map((entry) => [entry.id, entry.executionOrd])).toEqual([
      [original.invocation.id, 0],
      [original.executions[2].id, 1],
    ]);
    expect(later.generated).toEqual(original.generated);
    expect(later.executions[1].input).toEqual({ name: "Resolved child" });
    expect((await state(f.db)).action).toEqual(before.action);
    expect((await state(f.db)).sequence).toEqual(before.sequence);
    expect(
      (
        await f.db.values(sql`SELECT source,complete FROM action_effect_set WHERE id='run-2-set'`)
      )[0],
    ).toMatchObject({ 0: source, 1: 1 });
    expect(
      (
        await f.db.values(
          sql`SELECT input,execution_ord FROM action_execution WHERE effect_set_id='run-2-set' AND action_id=${original.executions[2].id}`,
        )
      )[0],
    ).toMatchObject({ 0: '{"name":"Resolved child"}', 1: 1 });
    expect(
      (
        await f.db.values(sql`SELECT input FROM action WHERE id=${original.executions[2].id}`)
      )[0][0],
    ).toBe('{"name":"Child"}');
    expect(
      (
        await f.db.values(
          sql`SELECT count(*) FROM action_execution WHERE effect_set_id='run-2-set' AND action_id=${original.executions[1].id}`,
        )
      )[0][0],
    ).toBe(0);
    expect(
      (
        await f.db.values(
          sql`SELECT count(*) FROM action_effect WHERE effect_set_id='run-2-set' AND action_id=${original.executions[2].id}`,
        )
      )[0][0],
    ).toBe(3);
    const after = await state(f.db);
    for (const name of ["action_execution", "action_effect_set", "action_effect"])
      for (const row of before[name] as unknown[]) expect(after[name]).toContain(row);
  },
);

it("retains independent origin, rebase and authoritative sets, including a no-effect root", async () => {
  const f = await fixture(),
    original = await f.run(),
    before = await state(f.db);
  await f.run({ later: { source: "rebase", original }, skipWrite: true });
  const noEffect = await f.run({
    later: { source: "authoritative", original },
    empty: true,
    skipNoop: true,
  });
  expect(noEffect.executions).toHaveLength(1);
  expect(noEffect.generated).toEqual(original.generated);
  expect(noEffect.executions[0].generated).toEqual({});
  expect(
    (await f.db.values(sql`SELECT id,source,complete FROM action_effect_set ORDER BY id`)).map(
      (row) => [row[0], row[1], row[2]],
    ),
  ).toEqual([
    ["run-1-set", "origin", 1],
    ["run-2-set", "rebase", 1],
    ["run-3-set", "authoritative", 1],
  ]);
  expect(
    (
      await f.db.values(sql`SELECT count(*) FROM action_effect WHERE effect_set_id='run-3-set'`)
    )[0][0],
  ).toBe(0);
  expect(
    (
      await f.db.values(sql`SELECT count(*) FROM action_execution WHERE effect_set_id='run-2-set'`)
    )[0][0],
  ).toBe(2);
  const after = await state(f.db);
  expect(after.action).toEqual(before.action);
  expect(after.sequence).toEqual(before.sequence);
  expect(after.taskspace_local).toEqual(before.taskspace_local);
  expect(after.card).toEqual(before.card);
});

it.each(["rebase", "authoritative"] as const)(
  "preserves exact large first-record sequences during %s publication",
  async (source) => {
    const f = await fixture();
    await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
    const original = await f.run(),
      before = await state(f.db);
    await f.run({ later: { source, original }, skipNoop: true });
    expect(
      (await f.db.values(sql`SELECT CAST(seq AS TEXT) FROM action ORDER BY seq`)).map(
        (row) => row[0],
      ),
    ).toEqual(["9007199254740993", "9007199254740994", "9007199254740995"]);
    expect((await state(f.db)).sequence).toEqual(before.sequence);
  },
);

it.each([
  "device",
  "epoch",
  "hlc",
  "schema",
  "root-kind",
  "root-input",
  "added-binding",
  "removed-unused-binding",
  "child-kind",
  "contract",
  "wrong-effect",
  "invalid-before",
  "duplicate-set",
  "origin-source",
  "unknown-source",
])(
  "refuses %s changes during later publication without changing retained or application data",
  async (fault) => {
    const f = await fixture(),
      original = await f.run(),
      before = await state(f.db);
    await expect(
      f.run({
        later: { source: "rebase", original },
        skipNoop: true,
        mutate: (input) => {
          if (fault === "device") input.deviceId = "changed";
          if (fault === "epoch") input.epochId = "changed";
          if (fault === "hlc") input.hlc = "2:0";
          if (fault === "schema") input.schemaVersion = 39;
          if (fault === "root-kind") input.invocation.kind = input.executions[0].kind = "different";
          if (fault === "root-input")
            input.invocation.input = input.executions[0].input = { changed: true };
          if (fault === "added-binding") input.generated.extra = { type: "clock", value: 99 };
          if (fault === "removed-unused-binding")
            for (const [path, binding] of Object.entries(input.generated))
              if ((binding as any).value === original.executions[1].id)
                delete input.generated[path];
          if (fault === "child-kind") input.executions[1].kind = "noop";
          if (fault === "contract") input.executions[1].contractVersion = 2;
          if (fault === "wrong-effect") input.effects[1].executionOrd = 2;
          if (fault === "invalid-before") input.effects[0].before.name = ["text", "Changed"];
          if (fault === "duplicate-set") input.id = "run-1-set";
          if (fault === "origin-source") input.source = "origin";
          if (fault === "unknown-source") input.source = "unknown";
        },
      }),
    ).rejects.toThrow();
    expect(await state(f.db)).toEqual(before);
  },
);

it("requires a completed origin before recording a later execution", async () => {
  const source = await fixture(),
    original = await source.run(),
    f = await fixture();
  await f.db.run(
    sql`INSERT INTO action(id,root_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES(${original.invocation.id},${original.invocation.id},'root',1,'{}',${JSON.stringify(original.generated)},'1:0','device','epoch',${migrations.at(-1)!.idx})`,
  );
  const before = await state(f.db);
  await expect(
    f.run({ later: { source: "rebase", original }, empty: true, skipNoop: true }),
  ).rejects.toThrow("completed origin");
  expect(await state(f.db)).toEqual(before);
});

it("refuses an original root that is absent from the destination", async () => {
  const source = await fixture(),
    original = await source.run(),
    f = await fixture(),
    before = await state(f.db);
  await expect(f.run({ later: { source: "rebase", original } })).rejects.toThrow(
    "original root metadata",
  );
  expect(await state(f.db)).toEqual(before);
});

it.each(["missing", "text"])(
  "refuses a %s first-record counter before local publication",
  async (fault) => {
    const f = await fixture(),
      original = await f.run(),
      publish = vi.fn(async () => {});
    if (fault === "missing") await f.db.run(sql`DELETE FROM sqlite_sequence WHERE name='action'`);
    else await f.db.run(sql`UPDATE sqlite_sequence SET seq=CAST(seq AS TEXT) WHERE name='action'`);
    const before = await state(f.db);
    await expect(f.run({ later: { source: "rebase", original }, publish })).rejects.toThrow(
      "exact retained first-record sequence",
    );
    expect(publish).not.toHaveBeenCalled();
    expect(await state(f.db)).toEqual(before);
  },
);

it("publishes local image ownership with a later set in the owning transaction", async () => {
  const f = await fixture(),
    original = await f.run();
  await f.run({
    later: { source: "authoritative", original },
    publish: async (tx) => {
      await tx.run(
        sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at) VALUES('00000000-0000-4000-8000-000000000001.svg',3,${"a".repeat(64)},'pending',9007199254740993)`,
      );
    },
  });
  expect(
    (await f.db.values(sql`SELECT CAST(created_at AS TEXT) FROM local_image_upload`))[0][0],
  ).toBe("9007199254740993");
  expect(
    (await f.db.values(sql`SELECT complete FROM action_effect_set WHERE id='run-2-set'`))[0][0],
  ).toBe(1);
});

it.each([
  "throw",
  "original",
  "extra-set",
  "extra-action",
  "sequence",
  "sequence-storage",
  "context",
  "shared-row",
  "schema",
  "migration",
  "connection",
])("rolls back later SQL and local publication after %s tampering", async (fault) => {
  const f = await fixture(),
    original = await f.run(),
    before = await state(f.db);
  await expect(
    f.run({
      later: { source: "authoritative", original },
      publish: async (tx) => {
        await tx.run(
          sql`INSERT INTO taskspace_local VALUES('new','Must roll back','workspace_relative',0)`,
        );
        if (fault === "throw") throw new Error("local publication refused");
        if (fault === "original")
          await tx.run(sql`UPDATE action SET input='{}' WHERE id=${original.invocation.id}`);
        if (fault === "extra-set")
          await tx.run(
            sql`INSERT INTO action_effect_set(id,root_id,source) VALUES('extra',${original.invocation.id},'rebase')`,
          );
        if (fault === "extra-action")
          await tx.run(
            sql`INSERT INTO action(id,root_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES('extra','extra','root',1,'{}','{}','1:0','d','e',40)`,
          );
        if (fault === "sequence")
          await tx.run(sql`UPDATE sqlite_sequence SET seq=9007199254740993 WHERE name='action'`);
        if (fault === "sequence-storage")
          await tx.run(sql`UPDATE sqlite_sequence SET seq=CAST(seq AS TEXT) WHERE name='action'`);
        if (fault === "context") await tx.run(sql`UPDATE action_context SET mode='restore'`);
        if (fault === "shared-row") await tx.run(sql`UPDATE namespace SET name='Changed'`);
        if (fault === "schema") await tx.run(sql`DROP TRIGGER action_original_update`);
        if (fault === "migration")
          await tx.run(
            sql`UPDATE __drizzle_migrations SET hash='changed' WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)`,
          );
        if (fault === "connection") await tx.run(sql`PRAGMA recursive_triggers=OFF`);
      },
    }),
  ).rejects.toThrow();
  await configureActionConnection((query) => f.db.values(sql.raw(query)));
  expect(await state(f.db)).toEqual(before);
  await f.run({ later: { source: "rebase", original }, empty: true, skipNoop: true });
});

it("keeps earlier replay roots after a failed publication savepoint and permits a fresh retry", async () => {
  const f = await fixture(),
    original = await f.run(),
    before = await state(f.db);
  await withActionReplayTransaction(f.db, async (session) => {
    await f.run({ later: { source: "rebase", original, session }, skipNoop: true });
    const first = await transactionState(session.db);
    await expect(
      f.run({
        later: { source: "authoritative", original, session },
        publish: async (tx) => {
          await tx.run(
            sql`INSERT INTO taskspace_local VALUES('failed','Must roll back','workspace_relative',0)`,
          );
          throw new Error("publication refused");
        },
      }),
    ).rejects.toThrow("publication refused");
    expect(await transactionState(session.db)).toEqual(first);
    await f.run({
      later: { source: "authoritative", original, session },
      empty: true,
      skipNoop: true,
    });
  });
  expect(
    (await f.db.values(sql`SELECT id FROM action_effect_set ORDER BY id`)).map((row) => row[0]),
  ).toEqual(["run-1-set", "run-2-set", "run-4-set"]);
  expect((await state(f.db)).action).toEqual(before.action);
});

it("rolls back all later history and application writes after a failed outer replay commit", async () => {
  const f = await fixture(),
    original = await f.run(),
    before = await state(f.db);
  await expect(
    f.run({ later: { source: "rebase", original }, childName: "Changed", commitFailure: true }),
  ).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
  await f.run({ later: { source: "authoritative", original }, empty: true, skipNoop: true });
});

it("refuses newly required replay allocations without extending original bindings and permits a fresh retry", async () => {
  const f = await fixture(),
    original = await f.run({ empty: true }),
    before = await state(f.db),
    generated = structuredClone(original.generated),
    publish = vi.fn(async () => {});
  await expect(f.run({ later: { source: "rebase", original }, publish })).rejects.toThrow();
  expect(publish).not.toHaveBeenCalled();
  expect(original.generated).toEqual(generated);
  expect(await state(f.db)).toEqual(before);
  await f.run({ later: { source: "rebase", original }, empty: true });
});

it("owns all later inputs before the local publisher can change their source", async () => {
  const f = await fixture(),
    original = await f.run(),
    before = await state(f.db);
  let input: any;
  await f.run({
    later: { source: "rebase", original },
    childName: "Resolved",
    mutate: (value) => {
      input = value;
    },
    publish: async () => {
      input.source = "origin";
      input.deviceId = "Changed";
      input.invocation.input.changed = true;
      input.effects.length = 0;
      await Promise.resolve();
      input.executions.length = 0;
    },
  });
  expect(
    (await f.db.values(sql`SELECT source FROM action_effect_set WHERE id='run-2-set'`))[0][0],
  ).toBe("rebase");
  expect(
    (
      await f.db.values(sql`SELECT count(*) FROM action_execution WHERE effect_set_id='run-2-set'`)
    )[0][0],
  ).toBe(3);
  expect((await state(f.db)).action).toEqual(before.action);
});

it("refuses accessor sources without invoking them", async () => {
  const f = await fixture(),
    original = await f.run(),
    before = await state(f.db),
    getter = vi.fn(() => "rebase");
  await expect(
    f.run({
      later: { source: "rebase", original },
      mutate: (input) => Object.defineProperty(input, "source", { enumerable: true, get: getter }),
    }),
  ).rejects.toThrow();
  expect(getter).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
});

it("refuses an ordinary database handle for later publication", async () => {
  const f = await fixture();
  await expect(
    publishLaterActionHistory(f.db as unknown as Tx, {} as LaterHistoryPublication),
  ).rejects.toThrow("owning transaction");
});
