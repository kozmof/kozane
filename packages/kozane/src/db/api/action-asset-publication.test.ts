import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import {
  installCapturePrototype,
  captureApplicationRows,
  type CaptureAssetPublisher,
} from "../../test-utils/action-capture.js";
import type { DB as CoreDB } from "../../../../core/src/database.js";
import type { Tx } from "../database.js";
import { namespaceTable, localAssetManifestTable } from "../schema.js";
import {
  reserveAssetManifest,
  reserveAssetManifestInTx,
  confirmVerifiedAssetManifestInTx,
  releaseAssetManifestInTx,
  inspectAssetManifest,
  retainedImageNames,
} from "./asset-manifest.js";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { runActionGroup } from "../../../../core/src/actions/execution.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import { withTx } from "../database.js";

const name = (n: number) =>
  `.kozane/assets/images/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.svg`;
const ref = (n: number) => `kozane-image:/api/images/${name(n).split("/").pop()}`;
const catalog = {
  version: 1 as const,
  entries: [1, 2].map((n) => ({ name: name(n), byteLength: 3, sha256: "a".repeat(64) })),
};
const staging = (id: string) => ({ kind: "pending-work" as const, id });

async function fixture(
  failure?: { phase: "baseline" | "effect-set"; commit: boolean },
  afterPublish?: CaptureAssetPublisher,
) {
  const db = await createTestDB();
  // The fixture and package interfaces use the same runtime adapter in both parity configurations.
  const core = db as unknown as CoreDB;
  await db.insert(namespaceTable).values({ id: "n", name: ref(1) });
  await reserveAssetManifest(db, staging("baseline"), {
    ...catalog,
    entries: catalog.entries.slice(0, 1),
  });
  await reserveAssetManifest(db, staging("effect-set"), catalog);
  if (failure?.commit) {
    await core.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
    await core.run(
      sql`CREATE TABLE deferred_child(parent_id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
    );
    await core.run(
      sql`CREATE TRIGGER reject_publication AFTER UPDATE ON local_asset_manifest WHEN NEW.state='released' AND NEW.owner_id=${sql.raw(`'${failure.phase}'`)} BEGIN INSERT INTO deferred_child VALUES('missing'); END`,
    );
  }
  const publish: CaptureAssetPublisher = async (handle, publication) => {
    const tx = handle as unknown as Tx;
    const owner = {
      kind: publication.kind,
      id: publication.kind === "baseline" ? "baseline" : publication.id,
    };
    const reserved = await reserveAssetManifestInTx(tx, owner, publication.manifest);
    // Exercise trusted database finalization here. Node integration tests verify actual files.
    await confirmVerifiedAssetManifestInTx(tx, owner, reserved.record.manifest);
    await releaseAssetManifestInTx(tx, staging(publication.kind), "Published");
    await afterPublish?.(handle, publication);
    if (failure?.phase === publication.kind && !failure.commit) throw new Error("Publisher failed");
  };
  const install = () => installCapturePrototype(core, catalog, publish);
  const registry = defineActionRegistry<{ replace: { content: string } }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [26],
    definitions: {
      replace: {
        eligibility: "syncable",
        prepare: (input) => input as { content: string },
        replay: async (_input, { context }) => {
          await context.db.update(namespaceTable).set({ name: "Replaced" });
        },
      },
    },
  });
  const run = (capture: Awaited<ReturnType<typeof install>>, runId = "run") =>
    runActionGroup({
      db: core,
      registry,
      schemaVersion: 26,
      invocation: { id: "group", kind: "replace", contractVersion: 1, input: { content: ref(2) } },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw new Error("Unexpected ID");
        },
        now: () => {
          throw new Error("Unexpected clock");
        },
      }),
      createContext: (_actions, handle) => ({ db: handle as unknown as Tx }),
      ...capture.hooks(runId),
    });
  const state = async () => {
    const history: Record<string, unknown> = {};
    const tables = await core.values(
      sql`SELECT name FROM main.sqlite_schema WHERE type='table' AND name GLOB 'capture_*' ORDER BY name`,
    );
    const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
    for (const table of tables) {
      const name = String(table[0]);
      const columns = (await core.values(sql.raw(`PRAGMA main.table_info(${quote(name)})`))).map(
        (column) => String(column[1]),
      );
      history[name] = (
        await core.values(
          sql.raw(
            `SELECT json_array(${columns.map((column) => `typeof(${quote(column)}),hex(${quote(column)})`).join(",")}) FROM main.${quote(name)}`,
          ),
        )
      )
        .map((row) => String(row[0]))
        .sort();
    }
    return {
      rows: await captureApplicationRows(core),
      owners: await db.select().from(localAssetManifestTable),
      history,
      objects: (
        await core.values(
          sql`SELECT 'main',name,sql FROM main.sqlite_schema UNION ALL SELECT 'temp',name,sql FROM sqlite_temp_schema ORDER BY 1,2`,
        )
      ).map((row) => Array.from(row)),
      sequence: (
        await core.values(sql`SELECT 1 FROM main.sqlite_schema WHERE name='sqlite_sequence'`)
      ).length
        ? (
            await core.values(
              sql`SELECT name,CAST(seq AS TEXT) FROM main.sqlite_sequence WHERE name='capture_run'`,
            )
          ).map((row) => Array.from(row))
        : [],
    };
  };
  return { db, install, run, state };
}

it("publishes capture and ledger ownership atomically on the active adapter", async () => {
  const f = await fixture();
  const capture = await f.install();
  await f.run(capture);
  expect((await f.db.select().from(namespaceTable))[0].name).toBe("Replaced");
  expect((await inspectAssetManifest(f.db, { kind: "baseline", id: "baseline" })).manifest).toEqual(
    capture.baselineManifest,
  );
  const effect = await inspectAssetManifest(f.db, { kind: "effect-set", id: "run" });
  expect(effect.record.state).toBe("retained");
  expect(effect.manifest).toEqual(catalog);
  expect(JSON.parse((await capture.runs())[0].assets!)).toEqual(effect.manifest);
  for (const id of ["baseline", "effect-set"])
    expect((await inspectAssetManifest(f.db, staging(id))).record.state).toBe("released");
  expect(await withTx(f.db, retainedImageNames)).toEqual(
    new Set(catalog.entries.map((entry) => entry.name.split("/").pop()!)),
  );
  await capture.verify();
});

it.each([
  { phase: "baseline", commit: false },
  { phase: "baseline", commit: true },
  { phase: "effect-set", commit: false },
  { phase: "effect-set", commit: true },
] as const)(
  "preserves staging after $phase publication fails (commit=$commit)",
  async (failure) => {
    const f = await fixture(failure);
    if (failure.phase === "baseline") {
      const before = await f.state();
      await expect(f.install()).rejects.toThrow();
      expect(await f.state()).toEqual(before);
    } else {
      const capture = await f.install();
      const before = await f.state();
      await expect(f.run(capture)).rejects.toThrow();
      expect(await f.state()).toEqual(before);
      expect(await capture.runs()).toEqual([]);
      expect(await capture.selection()).toEqual([]);
      expect(await capture.effects("run")).toEqual([]);
      await capture.verify();
    }
    expect((await inspectAssetManifest(f.db, staging(failure.phase))).record.state).toBe("pending");
    expect(await withTx(f.db, retainedImageNames)).toEqual(
      new Set(catalog.entries.map((entry) => entry.name.split("/").pop()!)),
    );
  },
);

const commonChanges = [
  ["baseline", "UPDATE capture_baseline SET rows='[]'"],
  ["baseline manifest", `UPDATE capture_baseline SET asset_manifest='{"version":1,"entries":[]}'`],
  ["context", "UPDATE capture_context SET mode='restore'"],
  ["epoch", "UPDATE capture_epoch SET schema_id='changed'"],
  ["migration boundary", "UPDATE capture_migration_boundary SET transition_id='changed',batch=0"],
  ["archive", "INSERT INTO capture_epoch_archive VALUES('injected','changed','[]','[]')"],
  ["sequence receipt", "INSERT INTO sqlite_sequence VALUES('capture_run',9007199254740993)"],
  ["guard catalog", "DELETE FROM capture_guard_catalog WHERE name='capture_namespace_I'"],
  ["capture guard", "DROP TRIGGER capture_namespace_I"],
  ["business trigger", "DROP TRIGGER card_stamp_missing_timestamps"],
  ["new schema", "CREATE TABLE changed_by_publisher(value)"],
  [
    "temporary shadow",
    "CREATE TEMP TABLE capture_context(singleton,mode,run_id,action_id,execution_ord,next_effect_ord)",
  ],
] as const;
const effectChanges = [
  ["root identity", "UPDATE capture_run SET root_id='changed' WHERE id='run'"],
  ["run contract", "UPDATE capture_run SET contract_ver=2 WHERE id='run'"],
  ["original input", "UPDATE capture_run SET invocation='{}' WHERE id='run'"],
  [
    "root bindings",
    `UPDATE capture_run SET generated='{"changed":{"type":"clock","value":1}}' WHERE id='run'`,
  ],
  [
    "run manifest",
    `UPDATE capture_run SET asset_manifest='{"version":1,"entries":[]}' WHERE id='run'`,
  ],
  ["execution kind", "UPDATE capture_execution SET kind='changed' WHERE run_id='run'"],
  ["execution parent", "UPDATE capture_execution SET parent_id='changed' WHERE run_id='run'"],
  ["execution contract", "UPDATE capture_execution SET contract_ver=2 WHERE run_id='run'"],
  ["execution input", "UPDATE capture_execution SET input='{}' WHERE run_id='run'"],
  [
    "execution bindings",
    `UPDATE capture_execution SET generated='{"changed":{"type":"clock","value":1}}' WHERE run_id='run'`,
  ],
  ["effect attribution", "UPDATE capture_effect SET action_id='changed' WHERE run_id='run'"],
  ["effect order", "UPDATE capture_effect SET ord=7 WHERE run_id='run'"],
  ["effect key", "UPDATE capture_effect SET row_key='{}' WHERE run_id='run'"],
  ["selection", "DELETE FROM capture_selection"],
  ["sequence", "UPDATE sqlite_sequence SET seq=seq+1 WHERE name='capture_run'"],
] as const;

for (const phase of ["baseline", "effect-set"] as const) {
  for (const mechanism of ["callback", "ledger trigger"] as const) {
    const changes = phase === "baseline" ? commonChanges : [...commonChanges, ...effectChanges];
    it.each(
      mechanism === "ledger trigger"
        ? changes.filter(([, mutation]) => /^(UPDATE|INSERT|DELETE) /.test(mutation))
        : changes,
    )(`rolls back ${phase} ownership when a ${mechanism} changes %s`, async (_name, mutation) => {
      const f = await fixture(undefined, async (tx, publication) => {
        if (mechanism === "callback" && publication.kind === phase) await tx.run(sql.raw(mutation));
      });
      const capture = phase === "effect-set" ? await f.install() : null;
      if (mechanism === "ledger trigger")
        await f.db.run(
          sql.raw(
            `CREATE TRIGGER change_capture_receipt AFTER UPDATE ON local_asset_manifest WHEN NEW.state='retained' AND NEW.owner_kind='${phase}' BEGIN ${mutation}; END`,
          ),
        );
      const before = await f.state();
      await expect(capture ? f.run(capture) : f.install()).rejects.toThrow(
        "Capture state changed during asset publication",
      );
      expect(await f.state()).toEqual(before);
      expect((await inspectAssetManifest(f.db, staging(phase))).record.state).toBe("pending");
      if (capture) await capture.verify();
    });
  }
}

it.each(["baseline", "effect-set"] as const)(
  "refuses %s publication that changes shared rows while restoring its marker",
  async (phase) => {
    const f = await fixture(undefined, async (tx, publication) => {
      if (publication.kind !== phase) return;
      await tx.run(sql`UPDATE capture_context SET mode='restore'`);
      await tx.run(sql`UPDATE namespace SET name='Unrecorded'`);
      await tx.run(sql`UPDATE capture_context SET mode='record'`);
    });
    const capture = phase === "effect-set" ? await f.install() : null;
    const before = await f.state();
    await expect(capture ? f.run(capture) : f.install()).rejects.toThrow("Capture state changed");
    expect(await f.state()).toEqual(before);
  },
);

it.each(["baseline", "effect-set"] as const)(
  "rechecks connection flags after %s publication",
  async (phase) => {
    const f = await fixture(undefined, async (tx, publication) => {
      if (publication.kind === phase) await tx.values(sql`PRAGMA recursive_triggers=OFF`);
    });
    const capture = phase === "effect-set" ? await f.install() : null;
    const before = await f.state();
    await expect(capture ? f.run(capture) : f.install()).rejects.toMatchObject({
      code: "action-connection-required",
    });
    expect(await f.state()).toEqual(before);
  },
);

it("preserves earlier runs and their exact publication receipts after a later refusal", async () => {
  const f = await fixture(undefined, async (tx, publication) => {
    if (publication.kind === "effect-set" && publication.id === "run")
      await tx.run(sql`UPDATE capture_run SET root_id='changed' WHERE id='prior'`);
  });
  const capture = await f.install();
  await f.run(capture, "prior");
  const before = await f.state();
  await expect(f.run(capture)).rejects.toThrow("Capture state changed");
  expect(await f.state()).toEqual(before);
  expect((await inspectAssetManifest(f.db, { kind: "effect-set", id: "prior" })).record.state).toBe(
    "retained",
  );
  await capture.verify();
});

it.each([
  ["integer", "9007199254740993", "9007199254740994"],
  ["real", "1.0000000000000002", "1.0000000000000004"],
  ["storage class", "CAST(7 AS INTEGER)", "CAST(7 AS REAL)"],
  ["text and blob", "X'610062'", "CAST(X'610062' AS TEXT)"],
] as const)(
  "compares exact %s metadata across publication",
  async (_type, beforeValue, afterValue) => {
    const f = await fixture(undefined, async (tx, publication) => {
      if (publication.kind === "effect-set")
        await tx.run(sql.raw(`UPDATE capture_receipt_probe SET value=${afterValue}`));
    });
    await f.db.run(sql`CREATE TABLE capture_receipt_probe(value)`);
    await f.db.run(sql.raw(`INSERT INTO capture_receipt_probe VALUES(${beforeValue})`));
    const capture = await f.install();
    const before = await f.state();
    await expect(f.run(capture)).rejects.toThrow("Capture state changed");
    expect(await f.state()).toEqual(before);
    const rows = await f.db.values(
      sql.raw(
        `SELECT value IS ${beforeValue},typeof(value)=typeof(${beforeValue}) FROM capture_receipt_probe`,
      ),
    );
    expect(Array.from(rows[0])).toEqual([1, 1]);
  },
);
