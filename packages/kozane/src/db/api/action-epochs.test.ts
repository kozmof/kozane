import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  beginActionWorkspaceEpochTransition as begin,
  runActionWorkspaceMigrationBatch as batch,
  prepareActionWorkspaceBaseline as prepare,
  activateActionWorkspaceBaseline as activate,
  inspectActionWorkspaceTransition as inspect,
} from "../../../../core/src/actions/workspace-maintenance.js";
import { readActionWorkspaceEnrollment } from "../../../../core/src/actions/workspace-enrollment.js";
import { readActionWorkspaceMaterialization } from "../../../../core/src/actions/workspace-materialization.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import { runActionGroup } from "../../../../core/src/actions/execution.js";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import { readSchemaManifest } from "../../../../core/src/migrations/schema-reader.js";
import { compareSchemaManifests } from "../../../../core/src/migrations/schema.js";
import {
  createCapturedWorkspace,
  openCapturedWorkspace,
} from "../../test-utils/captured-workspace.js";
import {
  database,
  populated,
  identity,
  rows,
  exactState,
  failedCommit,
} from "../../test-utils/workspace-maintenance-fixture.js";
import { withTx, type DB, type Tx } from "../../../../core/src/database.js";

afterEach(() => vi.restoreAllMocks());
const input = { id: "migrate", source: identity, epochId: "next", batches: ["repair", "rebuild"] };
async function fixture() {
  const db = await populated(),
    capture = await createCapturedWorkspace(db);
  return { db, capture };
}
async function record(db: DB, id: string, name: string | null) {
  const capture = await openCapturedWorkspace(db);
  const registry = defineActionRegistry<{ rename: null }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [migrations.at(-1)!.idx],
    definitions: {
      rename: {
        eligibility: "syncable",
        prepare: () => null,
        replay: async (_input, { context }) => {
          if (name !== null)
            await context.db.run(sql`UPDATE namespace SET name=${name} WHERE id='n'`);
        },
      },
    },
  });
  return runActionGroup({
    db,
    registry,
    schemaVersion: migrations.at(-1)!.idx,
    invocation: { id, kind: "rename", contractVersion: 1, input: null },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => {
        throw Error("Unexpected allocation");
      },
      now: () => {
        throw Error("Unexpected clock");
      },
    }),
    createContext: (_actions, db) => ({ db }),
    ...capture.hooks(`${id}-set`),
  });
}
const repair = async (tx: Tx) => {
  await tx.run(sql`UPDATE namespace SET name='Repaired' WHERE id='n'`);
};
const noop = async () => {};

it("blocks writes, no-op roots and restore while batches are pending and retains the original ledger on activation", async () => {
  const f = await fixture();
  await record(f.db, "old", "Recorded");
  const ledger = await rows(f.db, "SELECT * FROM action ORDER BY seq");
  const local = await rows(f.db, "SELECT CAST(last_seen_at AS TEXT),path FROM taskspace_local");
  const staged = await begin(f.db, input);
  await expect(record(f.db, "blocked", null)).rejects.toThrow("blocked");
  await expect(f.db.run(sql`UPDATE namespace SET name='Raw'`)).rejects.toThrow();
  await expect(f.capture.restore(database, [])).rejects.toThrow("transition");
  await expect(activate(f.db, staged.request)).rejects.toThrow();
  await expect(batch(f.db, staged.request, 1, noop)).rejects.toThrow();
  await batch(f.db, staged.request, 0, repair);
  await batch(f.db, staged.request, 1, noop);
  await prepare(f.db, staged.request, database);
  await activate(f.db, staged.request);
  expect((await readActionWorkspaceEnrollment(f.db))!.epochId).toBe("next");
  expect(
    (await readActionWorkspaceMaterialization(f.db, { ...identity, epochId: "next" })).effectSets,
  ).toEqual([]);
  expect(await rows(f.db, "SELECT * FROM action ORDER BY seq")).toEqual(ledger);
  expect(await rows(f.db, "SELECT CAST(last_seen_at AS TEXT),path FROM taskspace_local")).toEqual(
    local,
  );
  expect(await rows(f.db, "SELECT count(*) FROM action_workspace_baseline")).toEqual([[2]]);
  await record(f.db, "new", "New epoch");
  const complete = await exactState(f.db);
  expect((await activate(f.db, staged.request)).changed).toBe(false);
  expect(await exactState(f.db)).toEqual(complete);
  await (await openCapturedWorkspace(f.db)).verify();
});

it("resumes ordered batches and never repeats a committed repair callback", async () => {
  const f = await fixture(),
    staged = await begin(f.db, input),
    work = vi.fn(repair);
  await expect(batch(failedCommit(f.db), staged.request, 0, work)).rejects.toThrow(
    "Commit refused",
  );
  expect(await rows(f.db, "SELECT name FROM namespace")).toEqual([["Before"]]);
  expect(
    await rows(f.db, "SELECT next_batch FROM action_workspace_transition WHERE id='migrate'"),
  ).toEqual([[0]]);
  await batch(f.db, staged.request, 0, work);
  expect((await batch(f.db, staged.request, 0, work)).changed).toBe(false);
  expect(work).toHaveBeenCalledTimes(2);
  await expect(prepare(f.db, staged.request, database)).rejects.toThrow();
  await batch(f.db, staged.request, 1, noop);
  await prepare(f.db, staged.request, database);
  await activate(f.db, staged.request);
  expect(work).toHaveBeenCalledTimes(2);
});

it.each(["statement", "guard", "context", "progress", "history"] as const)(
  "rolls back batch data and %s tampering atomically",
  async (fault) => {
    const f = await fixture();
    await record(f.db, "old", "Recorded");
    const staged = await begin(f.db, input),
      before = await exactState(f.db);
    await expect(
      batch(f.db, staged.request, 0, async (tx) => {
        await repair(tx);
        if (fault === "statement")
          await tx.run(sql`INSERT INTO namespace VALUES('n','Duplicate',0)`);
        if (fault === "guard") await tx.run(sql`DROP TRIGGER kozane_action_capture_namespace_U`);
        if (fault === "context") await tx.run(sql`DELETE FROM action_workspace_boundary`);
        if (fault === "progress")
          await tx.run(sql`UPDATE action_workspace_transition SET next_batch=2 WHERE id='migrate'`);
        if (fault === "history") await tx.run(sql`UPDATE action SET input='{}' WHERE id='old'`);
      }),
    ).rejects.toThrow();
    expect(await exactState(f.db)).toEqual(before);
    await batch(f.db, staged.request, 0, repair);
    await batch(f.db, staged.request, 1, noop);
    await prepare(f.db, staged.request, database);
    await activate(f.db, staged.request);
  },
);

it.each(["stage", "prepare", "activate"] as const)(
  "preserves the source epoch after failed %s commit and permits retry",
  async (phase) => {
    const f = await fixture();
    if (phase === "stage") {
      const before = await exactState(f.db);
      await expect(begin(failedCommit(f.db), input)).rejects.toThrow("Commit refused");
      expect(await exactState(f.db)).toEqual(before);
    }
    const staged = await begin(f.db, input);
    await batch(f.db, staged.request, 0, repair);
    await batch(f.db, staged.request, 1, noop);
    if (phase === "prepare")
      await expect(prepare(failedCommit(f.db), staged.request, database)).rejects.toThrow(
        "Commit refused",
      );
    await prepare(f.db, staged.request, database);
    const before = await exactState(f.db);
    if (phase === "activate") {
      await expect(activate(failedCommit(f.db), staged.request)).rejects.toThrow("Commit refused");
      expect(await exactState(f.db)).toEqual(before);
      expect((await readActionWorkspaceEnrollment(f.db))!.epochId).toBe("initial");
    }
    await activate(f.db, staged.request);
    expect((await inspect(f.db, staged.request)).phase).toBe("active");
  },
);

it.each(["source", "identity", "duplicate batches", "request"] as const)(
  "refuses changed %s without disturbing pending evidence",
  async (fault) => {
    const f = await fixture();
    if (fault === "source") {
      await expect(
        begin(f.db, { ...input, source: { ...identity, epochId: "absent" } }),
      ).rejects.toThrow();
      return;
    }
    if (fault === "duplicate batches") {
      expect(() => begin(f.db, { ...input, batches: ["repair", "repair"] })).toThrow();
      return;
    }
    const staged = await begin(f.db, input),
      before = await exactState(f.db);
    if (fault === "identity")
      await expect(begin(f.db, { ...input, epochId: "different" })).rejects.toThrow();
    else
      await expect(
        batch(f.db, { ...staged.request, batches: ["changed"] }, 0, noop),
      ).rejects.toThrow();
    expect(await exactState(f.db)).toEqual(before);
  },
);

it("requires a canonical schema after a table rebuild and preserves every persistent guard", async () => {
  const f = await fixture(),
    staged = await begin(f.db, { ...input, batches: ["rebuild"] });
  const before = await rows(
    f.db,
    "SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name",
  );
  await batch(f.db, staged.request, 0, async (tx) => {
    const guards = await tx.values(
      sql`SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND (tbl_name='scope' OR name='action_workspace_enrollment_admission')`,
    );
    const indexes = await tx.values(
      sql`SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name='scope' AND sql IS NOT NULL`,
    );
    for (const row of guards) await tx.run(sql`DROP TRIGGER ${sql.identifier(String(row[0]))}`);
    const definition = (
      await tx.values(sql`SELECT sql FROM sqlite_schema WHERE name='scope'`)
    )[0][0];
    await tx.run(sql`DROP TABLE scope`);
    await tx.run(sql.raw(String(definition)));
    for (const index of indexes) await tx.run(sql.raw(String(index[0])));
    for (const row of guards) await tx.run(sql.raw(String(row[1])));
    expect(
      compareSchemaManifests(
        await readSchemaManifest(async (query) =>
          (await tx.values(sql.raw(query))).map((row) => Array.from(row)),
        ),
      ),
    ).toEqual({ matches: true, missing: [], unexpected: [], altered: [] });
  });
  expect(
    await rows(f.db, "SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name"),
  ).toEqual(before);
  await prepare(f.db, staged.request, database);
  await activate(f.db, staged.request);
});

it("refuses shared writes in unowned migrate and restore modes", async () => {
  const f = await fixture();
  for (const mode of ["migrate", "restore"]) {
    const before = await exactState(f.db);
    await expect(
      withTx(f.db, async (tx) => {
        await tx.run(sql`UPDATE action_context SET mode=${mode}`);
        await tx.run(sql`UPDATE namespace SET name='Unowned'`);
      }),
    ).rejects.toThrow();
    expect(await exactState(f.db)).toEqual(before);
  }
});
