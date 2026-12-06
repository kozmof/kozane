import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { withReadTx, type ReadTx, type Tx } from "@kozane/core/database";
import {
  captureActionHistoryCheckpoint,
  captureActionHistoryArchives,
  parseSharedRecoveryProjection,
} from "@kozane/core/recovery";
import {
  createActionHistoryCaptureHooks,
  createActionBindings,
  runActionGroup,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import { captureRowSql, decodeCapturedRow } from "../../../../core/src/actions/sql-codec.js";
import { openDb } from "../../db/client.js";
import { migrateNodeDatabase } from "../../db/tx.js";

let root: string | undefined;
const handles: Awaited<ReturnType<typeof openDb>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const handle of handles.splice(0)) handle.close();
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
});
async function fixture() {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-canonical-checkpoint-"));
  const url = `file:${join(root, "db.sqlite")}`,
    source = await openDb(url);
  handles.push(source);
  await migrateNodeDatabase(source.db, { migrationsFolder: resolve("drizzle") });
  const writer = await openDb(url);
  handles.push(writer);
  const schemaVersion = migrations.at(-1)!.idx;
  const identity = {
    workspaceId: "workspace",
    deviceId: "device",
    epochId: "epoch",
    checkpointId: "checkpoint",
    schemaId: migrations.at(-1)!.id,
  };
  await source.db.run(sql`INSERT INTO namespace VALUES('n','Baseline',1)`);
  await source.db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/baseline','workspace_relative',9007199254740993)`,
  );
  const baseline = {
    id: "baseline",
    projection: await withReadTx(source.db, async (tx) =>
      parseSharedRecoveryProjection({
        version: 1,
        rowEncodingVersion: 1,
        schemaId: identity.schemaId,
        tables: await Promise.all(
          sharedRecoveryPlan.loadOrder.map(async (table) => ({
            name: table.name,
            rows: (
              await tx.values(
                sql`SELECT ${sql.raw(captureRowSql(table.columns))} FROM main.${sql.identifier(table.name)}`,
              )
            ).map((row) => decodeCapturedRow(String(row[0]))),
          })),
        ),
      }),
    ),
  };
  const registry = defineActionRegistry<{ rename: { name: string } }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [schemaVersion],
    definitions: {
      rename: {
        eligibility: "syncable",
        prepare: (input) => {
          const { name } = input as { name: string };
          if (typeof name !== "string") throw Error("Expected a name");
          return { name };
        },
        replay: async (input, { context }) => {
          await context.db.run(sql`UPDATE namespace SET name=${input.name} WHERE id='n'`);
          if (input.name === "After")
            await context.db.run(
              sql`UPDATE taskspace_local SET path='local/after',last_seen_at=9007199254740995`,
            );
        },
      },
    },
  });
  async function record(db: typeof source.db, id: string, name: string) {
    return runActionGroup({
      db,
      registry,
      schemaVersion,
      invocation: { id, kind: "rename", contractVersion: 1, input: { name } },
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
      ...createActionHistoryCaptureHooks({
        id: `${id}-set`,
        source: "origin",
        deviceId: identity.deviceId,
        epochId: identity.epochId,
        hlc: "1:0",
        schemaVersion,
      }),
    });
  }
  await record(source.db, "first", "Snapshot");
  const read = async (tx: ReadTx) => ({
    baseline,
    effectSets: (
      await tx.values(
        sql`SELECT s.id,s.root_id,(SELECT count(*) FROM action_effect WHERE effect_set_id=s.id),(SELECT count(*) FROM action_execution WHERE effect_set_id=s.id) FROM action_effect_set s ORDER BY s.id`,
      )
    ).map((row) => ({
      id: String(row[0]),
      rootId: String(row[1]),
      effectCount: Number(row[2]),
      executionCount: Number(row[3]),
    })),
  });
  async function advance() {
    await record(writer.db, "second", "After");
  }
  return { source, writer, identity, read, advance };
}
it("keeps local rows, canonical effects, executions and originals together across a competing commit", async () => {
  const f = await fixture();
  const captured = await captureActionHistoryCheckpoint(f.source.db, f.identity, async (tx) => {
    const selected = await f.read(tx);
    await f.advance();
    return selected;
  });
  expect(captured.shared.payload.selection.effectSets.map((set) => set.id)).toEqual(["first-set"]);
  expect(captured.executions.payload.effectSets.map((set) => set.invocation.id)).toEqual(["first"]);
  expect(captured.actions.payload.actions.map((action) => action.id)).toEqual(["first"]);
  expect(
    captured.shared.projection.tables.find((table) => table.name === "namespace")!.rows[0].name,
  ).toEqual(["text", "Snapshot"]);
  expect(
    captured.local.snapshot.tables.find((table) => table.name === "taskspace_local")!.rows[0],
  ).toMatchObject({
    path: ["text", "local/baseline"],
    last_seen_at: ["integer", "9007199254740993"],
  });
  const later = await captureActionHistoryCheckpoint(
    f.source.db,
    { ...f.identity, checkpointId: "later" },
    f.read,
  );
  expect(later.actions.payload.actions.map((action) => action.id)).toEqual(["first", "second"]);
  expect(
    later.shared.projection.tables.find((table) => table.name === "namespace")!.rows[0].name,
  ).toEqual(["text", "After"]);
  expect(
    later.local.snapshot.tables.find((table) => table.name === "taskspace_local")!.rows[0].path,
  ).toEqual(["text", "local/after"]);
});
it("hashes owned canonical records after read completion while another connection commits", async () => {
  const f = await fixture(),
    digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  let advanced = false;
  vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (algorithm, data) => {
    if (!advanced) {
      advanced = true;
      await f.advance();
    }
    return digest(algorithm, data);
  });
  const captured = await captureActionHistoryCheckpoint(f.source.db, f.identity, f.read);
  expect(advanced).toBe(true);
  expect(captured.actions.payload.actions.map((action) => action.id)).toEqual(["first"]);
  expect(captured.executions.payload.effectSets).toHaveLength(1);
  expect(
    captured.local.snapshot.tables.find((table) => table.name === "taskspace_local")!.rows[0].path,
  ).toEqual(["text", "local/baseline"]);
  expect((await f.source.db.values(sql`SELECT name FROM namespace`))[0][0]).toBe("After");
  expect((await f.source.db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(2);
});

it("keeps broader archives and current sources in one snapshot across a competing commit", async () => {
  const f = await fixture();
  const captured = await captureActionHistoryArchives(f.source.db, f.identity, async (tx) => {
    const checkpoint = await f.read(tx);
    await f.advance();
    return {
      checkpoint,
      originals: { rootIds: ["first"], actionIds: ["first"] },
      runs: [{ ...checkpoint.effectSets[0], source: "origin", baseline: checkpoint.baseline }],
    };
  });
  expect(captured.actionArchive.payload.actions.map((action) => action.id)).toEqual(["first"]);
  expect(captured.runArchive.payload.effectSets.map((set) => set.id)).toEqual(["first-set"]);
  expect(
    captured.local.snapshot.tables.find((table) => table.name === "taskspace_local")!.rows[0].path,
  ).toEqual(["text", "local/baseline"]);
  const later = await captureActionHistoryArchives(
    f.source.db,
    { ...f.identity, checkpointId: "later" },
    async (tx) => {
      const checkpoint = await f.read(tx);
      return {
        checkpoint,
        originals: { rootIds: ["first", "second"], actionIds: ["first", "second"] },
        runs: checkpoint.effectSets.map((set, index) => ({
          ...set,
          source: "origin",
          baseline:
            index === 0
              ? checkpoint.baseline
              : { id: "before-second", projection: captured.shared.projection },
        })),
      };
    },
  );
  expect(later.actionArchive.payload.actions.map((action) => action.id)).toEqual([
    "first",
    "second",
  ]);
  expect(later.runArchive.payload.effectSets.map((set) => set.id)).toEqual([
    "first-set",
    "second-set",
  ]);
  expect(
    later.local.snapshot.tables.find((table) => table.name === "taskspace_local")!.rows[0].path,
  ).toEqual(["text", "local/after"]);
});

it("hashes broader archive contents after the reader closes while a competing action commits", async () => {
  const f = await fixture(),
    digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  let advanced = false;
  vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (algorithm, data) => {
    if (!advanced) {
      advanced = true;
      await f.advance();
    }
    return digest(algorithm, data);
  });
  const captured = await captureActionHistoryArchives(f.source.db, f.identity, async (tx) => {
    const checkpoint = await f.read(tx);
    return {
      checkpoint,
      originals: { rootIds: ["first"], actionIds: ["first"] },
      runs: [{ ...checkpoint.effectSets[0], source: "origin", baseline: checkpoint.baseline }],
    };
  });
  expect(advanced).toBe(true);
  expect(captured.actionArchive.payload.actions.map((action) => action.id)).toEqual(["first"]);
  expect(captured.runArchive.payload.effectSets.map((set) => set.id)).toEqual(["first-set"]);
  expect((await f.source.db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(2);
});
