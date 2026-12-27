import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { type Tx } from "../../../../core/src/database.js";
import {
  stageActionWorkspaceInitialization as stage,
  prepareActionWorkspaceBaseline as prepare,
  activateActionWorkspaceBaseline as activate,
} from "../../../../core/src/actions/workspace-maintenance.js";
import { runActionGroup } from "../../../../core/src/actions/execution.js";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import {
  openCapturedWorkspace,
  type CaptureAssetPublisher,
} from "../../test-utils/captured-workspace.js";
import {
  database,
  identity,
  exactState,
  failedCommit,
  afterStatement,
} from "../../test-utils/workspace-maintenance-fixture.js";
import {
  reserveAssetManifest,
  reserveAssetManifestInTx,
  confirmVerifiedAssetManifestInTx,
  releaseAssetManifestInTx,
  inspectAssetManifest,
} from "./asset-manifest.js";

const bytes = new TextEncoder().encode("abc");
const name = (n: number) =>
  `.kozane/assets/images/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.svg`;
const ref = (n: number) => `kozane-image:/api/images/${name(n).split("/").pop()}`;
const catalog = {
  version: 1 as const,
  entries: [1, 2].map((n) => ({
    name: name(n),
    byteLength: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  })),
};
const local = (tx: Tx) => tx as unknown as Parameters<typeof reserveAssetManifestInTx>[0];
const host = (db: Awaited<ReturnType<typeof database>>) =>
  db as unknown as Parameters<typeof reserveAssetManifest>[0];
async function fixture(afterPublish?: CaptureAssetPublisher) {
  const db = await database();
  await db.run(sql`INSERT INTO namespace VALUES('n',${ref(1)},0)`);
  const staged = await stage(db, { id: "initialize", identity }, catalog);
  const prepared = await prepare(db, staged.request, database, catalog, async () => bytes);
  const publish: CaptureAssetPublisher = async (tx, publication) => {
    if (publication.kind !== "effect-set") throw Error("Unexpected baseline callback");
    const owner = { kind: "effect-set" as const, id: publication.id };
    const reserved = await reserveAssetManifestInTx(local(tx), owner, publication.manifest);
    await confirmVerifiedAssetManifestInTx(local(tx), owner, reserved.record.manifest);
    await tx.run(
      sql`UPDATE local_asset_manifest SET state=state WHERE owner_kind='effect-set' AND owner_id=${publication.id}`,
    );
    await releaseAssetManifestInTx(
      local(tx),
      { kind: "pending-work", id: publication.id },
      "Published",
    );
    await afterPublish?.(tx, publication);
  };
  const install = async (target = db) => {
    await activate(target, staged.request, async () => bytes);
    return openCapturedWorkspace(db, catalog, publish);
  };
  const registry = defineActionRegistry<{ replace: { content: string } }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [migrations.at(-1)!.idx],
    definitions: {
      replace: {
        eligibility: "syncable",
        prepare: (input) => input as { content: string },
        replay: async (_input, { context }) => {
          await context.db.run(sql`UPDATE namespace SET name='Replaced'`);
        },
      },
    },
  });
  const reserve = (id = "run") =>
    reserveAssetManifest(host(db), { kind: "pending-work", id }, catalog);
  const run = (capture: Awaited<ReturnType<typeof install>>, target = db, id = "run") =>
    runActionGroup({
      db: target,
      registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: `group-${id}`,
        kind: "replace",
        contractVersion: 1,
        input: { content: ref(2) },
      },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected ID");
        },
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: (_actions, db) => ({ db }),
      ...capture.hooks(id),
    });
  return { db, staged, prepared, install, reserve, run };
}

it("publishes canonical capture, retained image ownership and transfer release atomically", async () => {
  const f = await fixture(),
    capture = await f.install();
  await f.reserve();
  await f.run(capture);
  expect(
    (await inspectAssetManifest(host(f.db), { kind: "effect-set", id: "run" })).manifest,
  ).toEqual(catalog);
  expect(
    (await inspectAssetManifest(host(f.db), { kind: "pending-work", id: "run" })).record.state,
  ).toBe("released");
  expect(await capture.selection()).toEqual(["run"]);
  await capture.verify();
});

it.each(["baseline", "effect-set"] as const)(
  "preserves %s publication and protection after failed commit",
  async (phase) => {
    const f = await fixture();
    if (phase === "baseline") {
      const before = await exactState(f.db);
      await expect(f.install(failedCommit(f.db))).rejects.toThrow("Commit refused");
      expect(await exactState(f.db)).toEqual(before);
      await f.install();
    } else {
      const capture = await f.install();
      await f.reserve();
      const before = await exactState(f.db);
      await expect(f.run(capture, failedCommit(f.db))).rejects.toThrow("Commit refused");
      expect(await exactState(f.db)).toEqual(before);
      expect(
        (await inspectAssetManifest(host(f.db), { kind: "pending-work", id: "run" })).record.state,
      ).toBe("pending");
      await f.run(capture);
    }
  },
);

const commonChanges = [
  ["baseline", "UPDATE action_workspace_baseline SET descriptor='{}'"],
  ["context", "UPDATE action_context SET mode='restore'"],
  [
    "epoch",
    "UPDATE action_workspace_transition SET request=json_set(request,'$.schemaId','changed') WHERE id='initialize'",
  ],
  ["boundary", "DELETE FROM action_workspace_boundary"],
  ["archive", "INSERT INTO action_workspace_baseline VALUES('injected','{}')"],
  ["sequence receipt", "INSERT INTO sqlite_sequence VALUES('action',9007199254740993)"],
  ["capture guard", "DROP TRIGGER kozane_action_capture_namespace_I"],
  ["business trigger", "DROP TRIGGER card_stamp_missing_timestamps"],
  ["new schema", "CREATE TABLE changed_by_publisher(value)"],
  ["temporary schema", "CREATE TEMP TABLE changed_by_publisher(value)"],
] as const;
const effectChanges = [
  ["root identity", "UPDATE action_effect_set SET root_id='changed' WHERE id='run'"],
  ["run contract", "UPDATE action SET contract_ver=2 WHERE id='group-run'"],
  ["original input", "UPDATE action SET input='{}' WHERE id='group-run'"],
  ["root bindings", "UPDATE action SET generated='{}' WHERE id='group-run'"],
  [
    "run manifest",
    "UPDATE local_asset_manifest SET manifest='{\"version\":1,\"entries\":[]}' WHERE owner_kind='effect-set' AND owner_id='run'",
  ],
  ["execution kind", "UPDATE action_execution SET kind='changed' WHERE effect_set_id='run'"],
  ["execution parent", "UPDATE action_execution SET parent_id='changed' WHERE effect_set_id='run'"],
  ["execution contract", "UPDATE action_execution SET contract_ver=2 WHERE effect_set_id='run'"],
  ["execution input", "UPDATE action_execution SET input='{}' WHERE effect_set_id='run'"],
  ["execution bindings", "UPDATE action_execution SET generated='{}' WHERE effect_set_id='run'"],
  ["effect attribution", "UPDATE action_effect SET action_id='changed' WHERE effect_set_id='run'"],
  ["effect order", "UPDATE action_effect SET ord=7 WHERE effect_set_id='run'"],
  ["effect key", "UPDATE action_effect SET row_key='{}' WHERE effect_set_id='run'"],
  ["selection", "INSERT INTO action_workspace_selection VALUES(99,'changed','changed')"],
  ["sequence", "UPDATE sqlite_sequence SET seq=seq+1 WHERE name='action'"],
] as const;

it.each(commonChanges)(
  "rolls back baseline activation after changed %s",
  async (_name, mutation) => {
    const f = await fixture(),
      before = await exactState(f.db);
    let injected = false;
    const wrapped = afterStatement(f.db, async (statement, tx) => {
      if (injected || !statement.startsWith("INSERT INTO action_workspace_baseline")) return;
      injected = true;
      await tx.run(sql.raw(mutation));
    });
    await expect(f.install(wrapped)).rejects.toThrow();
    expect(injected).toBe(true);
    expect(await exactState(f.db)).toEqual(before);
    await f.install();
  },
);

for (const mechanism of ["callback", "ledger write"] as const) {
  it.each([...commonChanges.filter(([name]) => name !== "boundary"), ...effectChanges])(
    `rolls back effect ownership when a ${mechanism} changes %s`,
    async (_name, mutation) => {
      const f = await fixture(async (tx, publication) => {
        if (mechanism === "callback" && publication.kind === "effect-set")
          await tx.run(sql.raw(mutation));
      });
      const capture = await f.install();
      await f.reserve();
      const before = await exactState(f.db);
      let injected = false;
      const target =
        mechanism === "callback"
          ? f.db
          : afterStatement(f.db, async (statement, tx) => {
              if (
                injected ||
                !statement.startsWith(
                  "UPDATE local_asset_manifest SET state=state WHERE owner_kind='effect-set'",
                )
              )
                return;
              injected = true;
              await tx.run(sql.raw(mutation));
            });
      await expect(f.run(capture, target)).rejects.toThrow();
      if (mechanism === "ledger write") expect(injected).toBe(true);
      expect(await exactState(f.db)).toEqual(before);
      expect(
        (await inspectAssetManifest(host(f.db), { kind: "pending-work", id: "run" })).record.state,
      ).toBe("pending");
    },
  );
}

it("rolls back a refused host publisher after retaining ownership and leaves earlier roots unchanged", async () => {
  const f = await fixture(async (_tx, publication) => {
    if (publication.kind === "effect-set" && publication.id === "run")
      throw Error("Publisher refused");
  });
  const capture = await f.install();
  await f.reserve("prior");
  await f.run(capture, f.db, "prior");
  await f.reserve();
  const before = await exactState(f.db);
  await expect(f.run(capture)).rejects.toThrow("Publisher refused");
  expect(await exactState(f.db)).toEqual(before);
  await capture.verify();
});

it.each([
  ["integer", "9007199254740993", "9007199254740994"],
  ["real", "1.0000000000000002", "1.0000000000000004"],
  ["storage class", "7", "X'37'"],
  ["text and blob", "X'610062'", "CAST(X'610062' AS TEXT)"],
] as const)(
  "compares exact %s baseline protection metadata across publication",
  async (_name, beforeValue, changedValue) => {
    let owner = "";
    const f = await fixture(async (tx, publication) => {
      if (publication.kind === "effect-set")
        await tx.run(
          sql.raw(
            `UPDATE local_asset_manifest SET created_at=${changedValue} WHERE owner_kind='baseline' AND owner_id='${owner}'`,
          ),
        );
    });
    const capture = await f.install();
    owner = f.prepared.baseline.ownerId;
    await f.db.run(
      sql.raw(
        `UPDATE local_asset_manifest SET created_at=${beforeValue} WHERE owner_kind='baseline' AND owner_id='${owner}'`,
      ),
    );
    await f.reserve();
    const before = await exactState(f.db);
    await expect(f.run(capture)).rejects.toThrow();
    expect(await exactState(f.db)).toEqual(before);
  },
);

it.each(["baseline", "effect-set"] as const)(
  "rechecks connection flags after %s publication",
  async (phase) => {
    const f = await fixture(async (tx) => {
      if (phase === "effect-set") await tx.values(sql`PRAGMA recursive_triggers=OFF`);
    });
    if (phase === "baseline") {
      let injected = false;
      const target = afterStatement(f.db, async (statement, tx) => {
        if (injected || !statement.startsWith("INSERT INTO action_workspace_baseline")) return;
        injected = true;
        await tx.values(sql`PRAGMA recursive_triggers=OFF`);
      });
      await expect(f.install(target)).rejects.toThrow();
      expect(injected).toBe(true);
    } else {
      const capture = await f.install();
      await f.reserve();
      const before = await exactState(f.db);
      await expect(f.run(capture)).rejects.toThrow();
      expect(await exactState(f.db)).toEqual(before);
    }
  },
);
