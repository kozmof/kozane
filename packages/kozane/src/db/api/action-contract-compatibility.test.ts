import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import { actionContractRegistries, actionInputSamples } from "../../test-utils/action-contracts.js";
import { captureHistoryWriterState as state } from "../../test-utils/action-history-writer.js";
import { type DB, type Tx } from "../../../../core/src/database.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import { configureActionConnection } from "../../../../core/src/actions/connection.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import {
  runActionGroup,
  type ActionFrameAccess,
  type ActionInvocation,
} from "../../../../core/src/actions/execution.js";
import {
  createActionRegistryCatalog,
  type ActionHandlerContext,
} from "../../../../core/src/actions/registry.js";
import { createServiceContext } from "../../../../core/src/services/context.js";
import { type ServiceActionContext } from "../../../../core/src/actions/service-registry.js";
import { withActionReplayTransaction } from "../../../../core/src/actions/replay.js";
import { createActionHistoryCaptureHooks } from "../../../../core/src/actions/history-capture.js";
import { readActionHistoryRoot } from "../../../../core/src/actions/history-reader.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import { prepareSharedImportInput } from "../../../../core/src/actions/import-input.js";
import type { ActionInputsV8 } from "../../../../core/src/actions/contracts-v8.js";
import type { SharedImportCell } from "../../../../core/src/actions/import-shared.js";

const schemaVersion = migrations.at(-1)!.idx;
const versions = actionContractRegistries();
const input = { args: { namespaceId: "n", cardId: "c" }, body: { content: "Same" } };
const context = createServiceContext();
const createContext = (actions: ActionFrameAccess, db: Tx) => ({ actions, db, value: context });
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const invocation = (root: ActionInvocation): ActionInvocation => ({
  id: root.id,
  kind: root.kind,
  contractVersion: root.contractVersion,
  input: copy(root.input),
});
const capture = (id: string, source: "origin" | "rebase" | "authoritative" = "origin") =>
  createActionHistoryCaptureHooks({
    id,
    source,
    schemaVersion,
    deviceId: "device",
    epochId: "epoch",
    hlc: "1:0",
  });

async function fixture() {
  const db = (await createTestDB()) as unknown as DB;
  await configureActionConnection((query) => db.values(sql.raw(query)));
  await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Namespace',1)`);
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)`,
  );
  await db.run(sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)`);
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('c','p','l','Same',100,200)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/keep','workspace_relative',9007199254740993)`,
  );
  let next = 0,
    tick = 1_700_000_000;
  const allocate = vi.fn(() => `entity-${++next}`),
    now = vi.fn(() => tick++);
  const bindings = () => createActionBindings({ mode: "record", allocateId: allocate, now });
  const registrations = actionContractRegistries();
  const catalog = createActionRegistryCatalog(registrations.map(({ registry }) => registry));
  return { db, allocate, now, bindings, catalog };
}

it.each(versions)(
  "checks every envelope at real version $registry.contractVersion boundaries",
  async ({ registry, contracts }) => {
    const f = await fixture(),
      before = await state(f.db);
    const enter = vi.fn(async () => {}),
      complete = vi.fn(async () => {});
    for (const [kind, sample] of Object.entries(actionInputSamples)) {
      const run = (request: unknown) =>
        runActionGroup({
          db: f.db,
          registry,
          schemaVersion,
          invocation: {
            id: `invalid-${registry.contractVersion}-${kind}`,
            kind,
            contractVersion: registry.contractVersion,
            input: request,
          },
          bindings: f.bindings(),
          createContext,
          enter,
          complete,
        });
      if (!Object.hasOwn(contracts, kind)) {
        await expect(run(sample), kind).rejects.toThrow("Unknown action kind");
        continue;
      }
      const wrongRouting = { ...sample, args: { ...sample.args, unexpected: "unrecorded" } };
      const wrongBody: { args: object; body?: unknown } = copy(sample);
      if (Object.hasOwn(sample, "body")) delete wrongBody.body;
      else wrongBody.body = {};
      if (contracts[kind as keyof typeof contracts] === "local-only") {
        await expect(run(sample), kind).rejects.toThrow("local-only");
        const execution = { context: null as never, bindings: f.bindings() };
        await expect(
          registry.recover(kind as never, wrongRouting, execution),
          kind,
        ).rejects.toThrow("routing arguments");
        await expect(registry.recover(kind as never, wrongBody, execution), kind).rejects.toThrow(
          "Invalid invocation envelope",
        );
      } else {
        await expect(run(wrongRouting), kind).rejects.toThrow("routing arguments");
        await expect(run(wrongBody), kind).rejects.toThrow("Invalid invocation envelope");
      }
    }
    expect(complete).not.toHaveBeenCalled();
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    expect(await state(f.db)).toEqual(before);
  },
);

it.each(versions)(
  "refuses incompatible version $registry.contractVersion attempts before SQL and leaves bindings reusable",
  async ({ registry }) => {
    const f = await fixture(),
      before = await state(f.db),
      bindings = f.bindings();
    const hooks = capture("accepted-set"),
      enter = vi.fn(hooks.enter),
      complete = vi.fn(hooks.complete);
    const root = {
      id: "accepted-root",
      kind: "cards.update",
      contractVersion: registry.contractVersion,
      input,
    };
    const options = {
      db: f.db,
      registry,
      schemaVersion,
      invocation: root,
      bindings,
      createContext,
      ...hooks,
      enter,
      complete,
    };
    await expect(
      runActionGroup({
        ...options,
        invocation: { ...root, contractVersion: registry.contractVersion === 1 ? 2 : 1 },
      }),
    ).rejects.toMatchObject({
      code: "action-contract-required",
      supportedVersions: [registry.contractVersion],
    });
    await expect(
      runActionGroup({ ...options, schemaVersion: schemaVersion + 1 }),
    ).rejects.toMatchObject({ code: "action-contract-required", supportedVersions: [] });
    try {
      f.catalog.select(99, schemaVersion);
      throw new Error("An unknown contract must be refused");
    } catch (error) {
      expect(error).toMatchObject({
        code: "action-contract-required",
        supportedVersions: versions.map(({ registry }) => registry.contractVersion),
      });
    }
    expect(enter).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    expect(await state(f.db)).toEqual(before);
    await runActionGroup(options);
    expect(enter).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
    expect((await readActionHistoryRoot(f.db, root.id))!.root.contractVersion).toBe(
      registry.contractVersion,
    );
  },
);

const laterVersions = versions.flatMap(({ registry }) =>
  (["rebase", "authoritative"] as const).map((source) => ({ registry, source })),
);
it.each(laterVersions)(
  "replays a persisted version $registry.contractVersion root on a changed clock branch ($source)",
  async ({ registry, source }) => {
    const f = await fixture(),
      root = {
        id: "retained-root",
        kind: "cards.update",
        contractVersion: registry.contractVersion,
        input: copy(input),
      };
    const recorded = await runActionGroup({
      db: f.db,
      registry: f.catalog.select(root.contractVersion, schemaVersion),
      schemaVersion,
      invocation: root,
      bindings: f.bindings(),
      createContext,
      ...capture("origin"),
    });
    expect((await f.db.values(sql`SELECT updated_at FROM card WHERE id='c'`))[0][0]).toBe(200);
    const loaded = (await readActionHistoryRoot(f.db, root.id))!,
      original = copy(loaded),
      local = (await state(f.db)).taskspace_local;
    expect(loaded.root.input).toEqual(input);
    expect(f.now).toHaveBeenCalledOnce();
    await withActionReplayTransaction(f.db, async (session) => {
      await session.db.run(
        sql`UPDATE card SET content='Changed before replay',updated_at=0 WHERE id='c'`,
      );
      const selected = f.catalog.select(loaded.root.contractVersion, schemaVersion);
      expect(selected.contractVersion).toBe(registry.contractVersion);
      const replayed = await session.replay({
        registry: selected,
        schemaVersion,
        invocation: invocation(loaded.root),
        bindings: createActionBindings({ mode: "replay", bindings: copy(loaded.root.generated) }),
        createContext,
        ...capture("later", source),
      });
      expect(replayed.generated).toEqual(recorded.generated);
      expect(replayed.invocation).toEqual(recorded.invocation);
    });
    expect(
      (await f.db.values(sql`SELECT content,updated_at FROM card WHERE id='c'`)).map((row) =>
        Array.from(row),
      ),
    ).toEqual([["Same", 1_700_000_000]]);
    const retained = (await readActionHistoryRoot(f.db, root.id))!;
    expect(retained.root).toEqual(original.root);
    expect(retained.actions).toEqual(original.actions);
    expect(retained.effectSets.find((set) => set.source === "origin")).toEqual(
      original.effectSets[0],
    );
    const later = retained.effectSets.find((set) => set.source === source)!;
    expect(
      later.effects.some(
        (effect) =>
          effect.before?.updated_at?.[1] === "0" && effect.after?.updated_at?.[1] === "1700000000",
      ),
    ).toBe(true);
    expect((await state(f.db)).taskspace_local).toEqual(local);
    expect(f.now).toHaveBeenCalledOnce();
    expect(f.allocate).not.toHaveBeenCalled();
  },
);

async function importInput(db: DB) {
  const tables: Record<string, Record<string, SharedImportCell>[]> = {};
  for (const table of sharedRecoveryPlan.loadOrder) {
    const columns = sql.join(
      table.columns.map((column) => sql.identifier(column)),
      sql`, `,
    );
    const rows = await db.values(sql`SELECT ${columns} FROM main.${sql.identifier(table.name)}`);
    tables[table.name] = rows.map((row) =>
      Object.fromEntries(
        table.columns.map((column, index) => [column, row[index] as SharedImportCell]),
      ),
    );
  }
  const seed = tables.card[0];
  const missing: Record<string, SharedImportCell> = {
    ...seed,
    id: "missing",
    content: "\ufeffMissing\r\nText\u0000🪁",
  };
  delete missing.created_at;
  delete missing.updated_at;
  tables.card = [
    missing,
    { ...seed, id: "zero", created_at: 0, updated_at: 0 },
    { ...seed, id: "supplied", created_at: -100, updated_at: 200 },
  ];
  return prepareSharedImportInput(tables);
}

it.each(versions.filter(({ registry }) => registry.contractVersion >= 3))(
  "keeps distinct imported clocks by card ID through persisted version $registry.contractVersion replay",
  async ({ registry }) => {
    const f = await fixture(),
      request = await importInput(f.db),
      originalInput = copy(request);
    const recorded = await runActionGroup({
      db: f.db,
      registry,
      schemaVersion,
      invocation: {
        id: "import-root",
        kind: "system.import",
        contractVersion: registry.contractVersion,
        input: request,
      },
      bindings: f.bindings(),
      createContext,
      ...capture("import-origin"),
    });
    const readTimes = async () =>
      (
        await f.db.values(
          sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT),hex(content) FROM card ORDER BY id`,
        )
      ).map((row) => Array.from(row));
    const expected = await readTimes(),
      local = (await state(f.db)).taskspace_local;
    expect(expected.map((row) => row.slice(0, 3))).toEqual([
      ["missing", "1700000000", "1700000000"],
      ["supplied", "-100", "200"],
      ["zero", "1700000001", "1700000001"],
    ]);
    expect(request).toEqual(originalInput);
    expect(f.now).toHaveBeenCalledTimes(2);
    const loaded = (await readActionHistoryRoot(f.db, recorded.invocation.id))!,
      original = copy(loaded);
    const selected = f.catalog.select(loaded.root.contractVersion, schemaVersion);
    const reversed = {
      ...selected,
      replay(kind: string, raw: unknown, execution: ActionHandlerContext<ServiceActionContext>) {
        expect(kind).toBe("system.import");
        const owned = copy(raw) as ActionInputsV8["system.import"];
        const input = {
          ...owned,
          body: { tables: { ...owned.body.tables, card: [...owned.body.tables.card].reverse() } },
        };
        return selected.replay(kind as never, input, execution);
      },
    };
    await f.db.run(sql`PRAGMA reverse_unordered_selects=ON`);
    await withActionReplayTransaction(f.db, async (session) => {
      const replayed = await session.replay({
        registry: reversed,
        schemaVersion,
        invocation: invocation(loaded.root),
        bindings: createActionBindings({ mode: "replay", bindings: copy(loaded.root.generated) }),
        createContext,
        ...capture("import-rebase", "rebase"),
      });
      expect(replayed.generated).toEqual(recorded.generated);
      expect(replayed.invocation.input).toEqual(originalInput);
    });
    expect(await readTimes()).toEqual(expected);
    const retained = (await readActionHistoryRoot(f.db, loaded.root.id))!;
    expect(retained.root).toEqual(original.root);
    expect(retained.actions).toEqual(original.actions);
    expect(retained.effectSets.find((set) => set.source === "origin")).toEqual(
      original.effectSets[0],
    );
    expect((await state(f.db)).taskspace_local).toEqual(local);
    expect(f.now).toHaveBeenCalledTimes(2);
    expect(f.allocate).not.toHaveBeenCalled();
  },
);
