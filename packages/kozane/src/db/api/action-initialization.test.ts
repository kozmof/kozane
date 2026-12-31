import { afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  stageActionWorkspaceInitialization as stage,
  prepareActionWorkspaceBaseline as prepare,
  activateActionWorkspaceBaseline as activate,
  repairActionWorkspaceInitialization as repair,
  inspectActionWorkspaceTransition as inspect,
} from "../../../../core/src/actions/workspace-maintenance.js";
import { readActionWorkspaceEnrollment } from "../../../../core/src/actions/workspace-enrollment.js";
import { readActionWorkspaceMaterialization } from "../../../../core/src/actions/workspace-materialization.js";
import { buildAssetManifest } from "../../../../core/src/actions/asset-manifest.js";
import {
  database,
  populated,
  identity,
  rows,
  exactState,
  failedCommit,
} from "../../test-utils/workspace-maintenance-fixture.js";
import { createTestDB } from "../../test-utils/db.js";
import { openCapturedWorkspace } from "../../test-utils/captured-workspace.js";

afterEach(() => vi.restoreAllMocks());
const input = { id: "initialize", identity };

it("inspects durable phases without changing evidence and activates exact populated rows", async () => {
  const db = await populated();
  const source = await rows(
    db,
    "SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card",
  );
  const staged = await stage(db, input);
  const pending = await exactState(db);
  expect((await inspect(db, staged.request)).phase).toBe("validation-pending");
  expect(await exactState(db)).toEqual(pending);
  await prepare(db, staged.request, database);
  const prepared = await exactState(db);
  expect((await inspect(db, staged.request)).phase).toBe("activation-pending");
  expect(await exactState(db)).toEqual(prepared);
  await activate(db, staged.request);
  expect((await inspect(db, staged.request)).phase).toBe("active");
  expect(
    await rows(db, "SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card"),
  ).toEqual(source);
  expect((await readActionWorkspaceMaterialization(db, identity)).effectSets).toEqual([]);
  expect(await rows(db, "SELECT * FROM action")).toEqual([]);
  await (await openCapturedWorkspace(db)).verify();
});

it.each(["stage", "prepare", "activate"] as const)(
  "rolls back a failed %s commit and resumes its retained request",
  async (phase) => {
    const db = await populated(),
      failure = Error("Commit refused");
    if (phase === "stage") {
      const before = await exactState(db);
      await expect(stage(failedCommit(db, failure), input)).rejects.toBe(failure);
      expect(await exactState(db)).toEqual(before);
    }
    const staged = await stage(db, input);
    if (phase === "prepare") {
      const before = await exactState(db);
      await expect(prepare(failedCommit(db, failure), staged.request, database)).rejects.toBe(
        failure,
      );
      expect((await inspect(db, staged.request)).phase).toBe("validation-pending");
      expect((await exactState(db)).rows.card).toEqual(before.rows.card);
    }
    await prepare(db, staged.request, database);
    if (phase === "activate") {
      const before = await exactState(db);
      await expect(activate(failedCommit(db, failure), staged.request)).rejects.toBe(failure);
      expect(await exactState(db)).toEqual(before);
    }
    await activate(db, staged.request);
    expect((await readActionWorkspaceEnrollment(db))!.epochId).toBe(identity.epochId);
    const complete = await exactState(db);
    expect((await activate(db, staged.request)).changed).toBe(false);
    expect((await stage(db, input)).changed).toBe(false);
    expect(await exactState(db)).toEqual(complete);
  },
);

it("runs explicit inventory repair once, rolls back a failed repair commit and preserves historical clocks", async () => {
  const db = await populated();
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('i','n','Box')`);
  const guard = String(
    (
      await db.values(sql`SELECT sql FROM sqlite_schema WHERE name='card_inventory_pair_update'`)
    )[0][0],
  );
  await db.run(sql`DROP TRIGGER card_inventory_pair_update`);
  await db.run(sql`UPDATE card SET inventory_id='i',inventory_slot=NULL`);
  await db.run(sql.raw(guard));
  const clocks = await rows(
    db,
    "SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card",
  );
  const staged = await stage(db, { ...input, repair: "inventories" });
  await expect(prepare(db, staged.request, database)).rejects.toThrow();
  await expect(repair(failedCommit(db), staged.request)).rejects.toThrow("Commit refused");
  expect(await rows(db, "SELECT next_batch FROM action_workspace_transition")).toEqual([[0]]);
  await repair(db, staged.request);
  expect((await repair(db, staged.request)).changed).toBe(false);
  expect(await rows(db, "SELECT next_batch FROM action_workspace_transition")).toEqual([[1]]);
  await prepare(db, staged.request, database);
  await activate(db, staged.request);
  expect(
    await rows(db, "SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card"),
  ).toEqual(clocks);
  expect(await rows(db, "SELECT * FROM action")).toEqual([]);
});

it.each([
  "missing validator",
  "live validator",
  "populated validator",
  "temporary schema",
] as const)("retains blocking and source rows after %s refuses preparation", async (fault) => {
  const db = await populated(),
    staged = await stage(db, input);
  const source = (await exactState(db)).rows.card;
  const validate = async () => {
    if (fault === "missing validator") throw Error("Validation unavailable");
    if (fault === "live validator") return db;
    // Preparation must see the temporary table planted below.
    const fresh = (await createTestDB(undefined, {
      sharedConnection: true,
    })) as unknown as Awaited<ReturnType<typeof database>>;
    if (fault === "populated validator")
      await fresh.run(sql`INSERT INTO namespace VALUES('extra','Extra',0)`);
    if (fault === "temporary schema") await fresh.run(sql`CREATE TEMP TABLE extra(id)`);
    return fresh;
  };
  await expect(prepare(db, staged.request, validate)).rejects.toThrow();
  expect((await exactState(db)).rows.card).toEqual(source);
  await expect(db.run(sql`UPDATE namespace SET name='uncaptured'`)).rejects.toThrow();
  await prepare(db, staged.request, database);
  await activate(db, staged.request);
});

it.each(["id", "workspaceId", "deviceId", "epochId"] as const)(
  "owns initialization %s before asynchronous work",
  async (field) => {
    const db = await populated(),
      requested = { id: input.id, identity: { ...identity } };
    const pending = stage(db, requested);
    if (field === "id") requested.id = "changed";
    else requested.identity[field] = "changed";
    const staged = await pending;
    expect(staged.request.id).toBe(input.id);
    expect(staged.request.identity).toEqual(identity);
    await prepare(db, staged.request, database);
    await activate(db, staged.request);
  },
);

it.each(["", " ", "bad\0identity", "\ud800"])(
  "rejects an invalid initialization identity %j before writing",
  async (workspaceId) => {
    const db = await populated(),
      before = await exactState(db);
    expect(() => stage(db, { ...input, identity: { ...identity, workspaceId } })).toThrow();
    expect(await exactState(db)).toEqual(before);
  },
);

it("refuses conflicting requests, unsupported repair plans and incomplete migration history", async () => {
  const db = await populated(),
    staged = await stage(db, input),
    before = await exactState(db);
  await expect(
    stage(db, { ...input, identity: { ...identity, epochId: "other" } }),
  ).rejects.toThrow();
  expect(() => stage(db, { ...input, repair: "other" as "inventories" })).toThrow();
  expect(await exactState(db)).toEqual(before);
  await prepare(db, staged.request, database);
  await activate(db, staged.request);
  const fresh = await populated();
  await fresh.run(
    sql`DELETE FROM __drizzle_migrations WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)`,
  );
  const broken = await exactState(fresh);
  await expect(stage(fresh, input)).rejects.toThrow();
  expect(await exactState(fresh)).toEqual(broken);
});

it.each(["missing", "changed", "released"] as const)(
  "retains image evidence after %s bytes or protection and permits explicit retry",
  async (fault) => {
    const db = await populated(),
      name = ".kozane/assets/images/00000000-0000-4000-8000-000000000001.svg";
    const bytes = new TextEncoder().encode("<svg>initial</svg>"),
      read = vi.fn(async () => bytes);
    const catalog = await buildAssetManifest([name], read);
    await db.run(
      sql`UPDATE card SET content=${"kozane-image:/api/images/" + name.split("/").pop()}`,
    );
    const staged = await stage(db, input, catalog);
    read.mockClear();
    expect((await inspect(db, staged.request)).phase).toBe("validation-pending");
    expect(read).not.toHaveBeenCalled();
    if (fault === "released") {
      await db.run(
        sql`UPDATE local_asset_manifest SET state='released',released_at=1,release_reason='reviewed' WHERE state='pending'`,
      );
      await expect(prepare(db, staged.request, database, catalog, read)).rejects.toThrow();
      expect(await rows(db, "SELECT state FROM action_workspace_transition")).toEqual([
        ["pending"],
      ]);
      return;
    }
    const refused = async () => {
      if (fault === "missing") throw Error("Missing image");
      return new TextEncoder().encode("changed");
    };
    await expect(prepare(db, staged.request, database, catalog, refused)).rejects.toThrow();
    expect(await rows(db, "SELECT state FROM local_asset_manifest")).toContainEqual(["pending"]);
    await prepare(db, staged.request, database, catalog, read);
    await expect(activate(db, staged.request, refused)).rejects.toThrow();
    await activate(db, staged.request, read);
    expect((await inspect(db, staged.request)).phase).toBe("active");
  },
);
