import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import { migrations } from "@kozane/core/migrations";
import * as recovery from "@kozane/core/recovery";
import { createTestDB } from "./db.js";
import {
  createRecoveryValidationFactory,
  recoveryTestTimeouts,
} from "./recovery-validation-database.js";
import { openDb } from "../db/client.js";
import { migrateNodeDatabase } from "../db/tx.js";
import { saveRegisteredLocalRecoveryPayload } from "../lib/server/local-recovery-payload.js";
import * as sharedLoader from "../lib/server/shared-recovery-payload.js";
import * as originalArchiveLoader from "../lib/server/shared-recovery-action-archive-payload.js";
import * as actionLoader from "../lib/server/shared-recovery-action-payload.js";
import * as executionLoader from "../lib/server/shared-recovery-execution-payload.js";
import {
  saveRegisteredSharedRecoveryRunArchivePayload,
  loadRegisteredSharedRecoveryRunArchivePayload,
  inspectRegisteredSharedRecoveryRunArchivePayload,
} from "../lib/server/shared-recovery-run-archive-payload.js";
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));
vi.mock("@kozane/core/recovery", async (original) => ({
  ...(await original<typeof import("@kozane/core/recovery")>()),
}));
vi.mock("../lib/server/shared-recovery-action-payload.js", async (original) => ({
  ...(await original<typeof import("../lib/server/shared-recovery-action-payload.js")>()),
}));
vi.mock("../lib/server/shared-recovery-payload.js", async (original) => ({
  ...(await original<typeof import("../lib/server/shared-recovery-payload.js")>()),
}));
vi.mock("../lib/server/shared-recovery-execution-payload.js", async (original) => ({
  ...(await original<typeof import("../lib/server/shared-recovery-execution-payload.js")>()),
}));
vi.setConfig(recoveryTestTimeouts);
export let root: string;
export let db: Awaited<ReturnType<typeof createTestDB>>;
let mainDatabase: Awaited<ReturnType<typeof openDb>> | undefined;
export let local: Awaited<ReturnType<typeof recovery.captureLocalRecoveryCheckpoint>>;
export let shared: Awaited<ReturnType<typeof recovery.describeSharedRecoveryHistory>>;
export let executions: Awaited<ReturnType<typeof recovery.describeSharedRecoveryExecutions>>;
export let originalArchive: Awaited<
  ReturnType<typeof recovery.describeSharedRecoveryActionArchive>
>;
export let archive: Awaited<ReturnType<typeof recovery.describeSharedRecoveryRunArchive>>;
export let originals: Awaited<ReturnType<typeof recovery.describeSharedRecoveryActions>>;
const key = {
  workspaceId: "workspace",
  deviceId: "device",
  epochId: "epoch",
  checkpointId: "checkpoint",
};
export const identity = { ...key, schemaId: migrations.at(-1)!.id };
const validationDatabases: Awaited<ReturnType<typeof openDb>>[] = [];
const openValidationDatabase = createRecoveryValidationFactory();
export const factory = async () => {
  const opened = await openValidationDatabase();
  validationDatabases.push(opened);
  return opened.db;
};
const filename = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}.svg`;
export const reference = (n: number) => `kozane-image:/api/images/${filename(n)}`;
const row = (n: number) => ({
  id: ["text", "n"] as const,
  name: ["text", reference(n)] as const,
  is_default: ["integer", "0"] as const,
});
export const directory = () => join(root, ".kozane", "recovery", "run-archives");
export const published = () => join(directory(), `${archive.checkpoint.sha256}.json`);
export const temporary = () => join(directory(), `.pending-${archive.checkpoint.sha256}.json`);
type Source = "local" | "shared" | "executions" | "actions" | "actionArchive";
export const sourceNames = ["local", "shared", "executions", "actions", "actionArchive"] as const;
const sourceDescriptor = (source: Source) =>
  source === "local"
    ? local.checkpoint
    : source === "shared"
      ? shared.checkpoint
      : source === "executions"
        ? executions.checkpoint
        : source === "actions"
          ? originals.checkpoint
          : originalArchive.checkpoint;
const sourceDirectory = (source: Source) =>
  join(
    root,
    ".kozane",
    "recovery",
    source === "local"
      ? "checkpoints"
      : source === "shared"
        ? "shared-history"
        : source === "executions"
          ? "executions"
          : source === "actions"
            ? "actions"
            : "action-archives",
  );
export const sourcePath = (source: Source) =>
  join(sourceDirectory(source), `${sourceDescriptor(source).sha256}.json`);
export const sourceTemporary = (source: Source) =>
  join(sourceDirectory(source), `.pending-${sourceDescriptor(source).sha256}.json`);
export const bytes = () => Buffer.from(JSON.stringify(archive.payload), "utf8");
export const options = () => ({
  root,
  db,
  expected: identity,
  localMaxBytes: local.checkpoint.byteLength,
  sharedMaxBytes: shared.checkpoint.byteLength,
  executionMaxBytes: executions.checkpoint.byteLength,
  actionMaxBytes: originals.checkpoint.byteLength,
  actionArchiveMaxBytes: originalArchive.checkpoint.byteLength,
  maxBytes: archive?.checkpoint.byteLength ?? 1,
  createValidationDatabase: factory,
});
export const save = () =>
  saveRegisteredSharedRecoveryRunArchivePayload({ ...options(), input: archive.payload });
export const load = () => loadRegisteredSharedRecoveryRunArchivePayload(options());
export const inspect = () => inspectRegisteredSharedRecoveryRunArchivePayload(root, db, key);
export const catalog = async () => ({
  archive: await db.values(
    sql`SELECT descriptor,local_descriptor,CAST(created_at AS TEXT) FROM local_recovery_run_archives`,
  ),
  actionArchive: await db.values(
    sql`SELECT descriptor,local_descriptor,CAST(created_at AS TEXT) FROM local_recovery_action_archives`,
  ),
  actions: await db.values(
    sql`SELECT descriptor,local_descriptor,CAST(created_at AS TEXT) FROM local_recovery_actions`,
  ),
  local: await db.values(
    sql`SELECT descriptor,CAST(created_at AS TEXT) FROM local_recovery_checkpoint`,
  ),
  shared: await db.values(
    sql`SELECT descriptor,local_descriptor,CAST(created_at AS TEXT) FROM local_recovery_shared_history`,
  ),
  executions: await db.values(
    sql`SELECT descriptor,local_descriptor,CAST(created_at AS TEXT) FROM local_recovery_executions`,
  ),
});
async function prepareFixture() {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-archive-payload-"));
  mainDatabase = await openDb(`file:${join(root, "db.sqlite")}`);
  db = mainDatabase.db;
  await migrateNodeDatabase(db, { migrationsFolder: resolve("drizzle") });
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','device-only','workspace_relative',9007199254740993)`,
  );
  local = await recovery.captureLocalRecoveryCheckpoint(db, identity, async () => ({
    baselineId: "baseline",
    effectSetIds: ["edit", "empty"],
  }));
  await recovery.rememberLocalRecoveryCheckpoint(db, local.checkpoint);
  shared = await recovery.describeSharedRecoveryHistory(
    {
      baseline: {
        id: "baseline",
        projection: {
          version: 1,
          rowEncodingVersion: 1,
          schemaId: identity.schemaId,
          tables: [
            "namespace",
            "partition",
            "layer",
            "scope",
            "taskspace",
            "inventory",
            "card",
            "glue",
            "glue_rel",
            "scope_rel",
            "scope_area",
            "warp",
          ].map((name) => ({ name, rows: [] })),
        },
      },
      effectSets: [
        {
          id: "edit",
          effects: [
            {
              ord: 0,
              table: "namespace",
              key: { id: ["text", "n"] },
              op: "I",
              before: null,
              after: row(1),
            },
            {
              ord: 1,
              table: "namespace",
              key: { id: ["text", "n"] },
              op: "U",
              before: row(1),
              after: row(2),
            },
            {
              ord: 2,
              table: "namespace",
              key: { id: ["text", "n"] },
              op: "D",
              before: row(2),
              after: null,
            },
          ],
        },
        { id: "empty", effects: [] },
      ],
    },
    identity,
    {
      baselineId: "baseline",
      effectSets: [
        { id: "edit", effectCount: 3 },
        { id: "empty", effectCount: 0 },
      ],
    },
  );
  await recovery.rememberSharedRecoveryCheckpoint(db, shared.checkpoint);
  const invocation = {
    id: "root",
    kind: "future.root",
    contractVersion: 99,
    input: { ref: reference(0), text: '\ufeff{"text":"exact"}\0🪁' },
  };
  const child = {
    id: "child",
    kind: "future.child",
    contractVersion: 99,
    input: { ref: reference(3) },
  };
  const empty = {
    id: "empty-root",
    kind: "future.noop",
    contractVersion: 99,
    input: { ref: reference(4) },
  };
  const generated = {
    child: { type: "child-id", value: "child" },
    unused: { type: "entity-id", value: "unused" },
    skipped: { type: "child-id", value: "skipped" },
  };
  executions = await recovery.describeSharedRecoveryExecutions({
    checkpoint: shared.checkpoint,
    sharedHistory: shared.payload,
    selection: {
      baselineId: "baseline",
      effectSets: [
        { id: "edit", rootId: "root", executionCount: 2 },
        { id: "empty", rootId: "empty-root", executionCount: 1 },
      ],
    },
    effectSets: [
      {
        id: "edit",
        invocation,
        generated,
        executions: [
          { ...invocation, parentId: null, executionOrd: 0, generated: { child: generated.child } },
          { ...child, parentId: "root", executionOrd: 1, generated: {} },
        ],
        effects: [
          { ord: 0, actionId: "root", executionOrd: 0 },
          { ord: 1, actionId: "child", executionOrd: 1 },
          { ord: 2, actionId: "root", executionOrd: 0 },
        ],
      },
      {
        id: "empty",
        invocation: empty,
        generated: {},
        executions: [{ ...empty, parentId: null, executionOrd: 0, generated: {} }],
        effects: [],
      },
    ],
  });
  await recovery.rememberSharedRecoveryExecutionCheckpoint(db, executions.checkpoint);
  const provenance = {
    deviceId: "first-record-device",
    epochId: identity.epochId,
    schemaId: identity.schemaId,
    hlc: "opaque:first-record",
  };
  originals = await recovery.describeSharedRecoveryActions({
    checkpoint: executions.checkpoint,
    executions: executions.payload,
    sharedHistory: shared.payload,
    selection: { actionIds: ["root", "child", "skipped", "empty-root"] },
    actions: [
      { ...invocation, rootId: "root", parentId: null, generated, seq: "1", ...provenance },
      {
        ...child,
        rootId: "root",
        parentId: "root",
        generated: {},
        input: { ref: reference(5) },
        seq: "2",
        ...provenance,
      },
      {
        id: "skipped",
        rootId: "root",
        parentId: "root",
        kind: "future.skipped",
        contractVersion: 99,
        input: { ref: reference(6) },
        generated: {},
        seq: "9007199254740993",
        ...provenance,
      },
      {
        ...empty,
        rootId: "empty-root",
        parentId: null,
        generated: {},
        seq: "9223372036854775807",
        ...provenance,
      },
    ],
  });
  await recovery.rememberSharedRecoveryActionCheckpoint(db, originals.checkpoint);
  originalArchive = await prepareOriginalArchive();
  await recovery.rememberSharedRecoveryActionArchiveCheckpoint(db, originalArchive.checkpoint);
  archive = await prepareRunArchive();
  await recovery.rememberSharedRecoveryRunArchiveCheckpoint(db, archive.checkpoint);
  await saveRegisteredLocalRecoveryPayload({ ...options(), input: local.snapshot });
  await sharedLoader.saveRegisteredSharedRecoveryPayload({ ...options(), input: shared.payload });
  await executionLoader.saveRegisteredSharedRecoveryExecutionPayload({
    ...options(),
    input: executions.payload,
  });
  await actionLoader.saveRegisteredSharedRecoveryActionPayload({
    ...options(),
    input: originals.payload,
  });
  await originalArchiveLoader.saveRegisteredSharedRecoveryActionArchivePayload({
    ...options(),
    input: originalArchive.payload,
  });
  return { root, local, shared, executions, originals, originalArchive, archive };
}

let fixtureRoot: string | undefined;
let fixture: ReturnType<typeof prepareFixture> | undefined;
let setup: Promise<void> | undefined;
function closeDatabases() {
  for (const opened of validationDatabases.splice(0)) opened.close();
  mainDatabase?.close();
  mainDatabase = undefined;
}
beforeAll(async () => {
  // Publish and validate the five prerequisite payloads once. Closing every connection
  // checkpoints the WAL before each test receives its own database and payload files.
  fixture = prepareFixture();
  try {
    fixtureRoot = (await fixture).root;
  } finally {
    fixtureRoot ??= root;
    closeDatabases();
  }
}, 60_000);
beforeEach(() => {
  setup = (async () => {
    if (!globalThis.crypto?.subtle)
      vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
    const prepared = await fixture!;
    ({ local, shared, executions, originals, originalArchive, archive } = prepared);
    root = await fs.mkdtemp(join(tmpdir(), "kozane-archive-payload-"));
    await fs.cp(prepared.root, root, { recursive: true });
    mainDatabase = await openDb(`file:${join(root, "db.sqlite")}`);
    db = mainDatabase.db;
  })();
  return setup;
});
afterEach(async () => {
  // A timed-out hook is still running. Drain it before closing or removing its files.
  await setup?.catch(() => {});
  closeDatabases();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});
afterAll(async () => {
  // Also wait for initial preparation if its hook timed out before returning the fixture.
  await fixture?.catch(() => {});
  closeDatabases();
  if (fixtureRoot) await fs.rm(fixtureRoot, { recursive: true, force: true });
});

export const clone = (input: unknown) => JSON.parse(JSON.stringify(input));
async function prepareOriginalArchive(actions?: unknown) {
  const current = originals.payload.actions;
  const provenance = {
    deviceId: "other-device",
    epochId: identity.epochId,
    schemaId: identity.schemaId,
    hlc: "opaque:detached",
  };
  const generated = {
    child: { type: "child-id", value: "detached-child" },
    grand: { type: "child-id", value: "detached-grand" },
    skipped: { type: "child-id", value: "detached-skipped" },
    unused: { type: "entity-id", value: "unused" },
    clock: { type: "clock", value: -100 },
  };
  const detached = [
    {
      id: "detached",
      rootId: "detached",
      parentId: null,
      kind: "future.unselected",
      contractVersion: 77,
      input: { ref: reference(17), text: '\ufeff{"exact":true}\0🪁' },
      generated,
      seq: "3",
      ...provenance,
    },
    {
      id: "detached-child",
      rootId: "detached",
      parentId: "detached",
      kind: "future.child",
      contractVersion: 77,
      input: { ref: reference(18) },
      generated: { grand: generated.grand },
      seq: "4",
      ...provenance,
    },
    {
      id: "detached-grand",
      rootId: "detached",
      parentId: "detached-child",
      kind: "future.grand",
      contractVersion: 77,
      input: { ref: reference(19) },
      generated: {},
      seq: "5",
      ...provenance,
    },
    {
      id: "detached-skipped",
      rootId: "detached",
      parentId: "detached",
      kind: "future.skipped",
      contractVersion: 77,
      input: { ref: reference(20) },
      generated: {},
      seq: "9223372036854775806",
      ...provenance,
    },
  ];
  const records = actions ?? [
    ...current.slice(0, 2),
    ...detached.slice(0, 3),
    current[2],
    detached[3],
    current[3],
  ];
  return recovery.describeSharedRecoveryActionArchive({
    checkpoint: originals.checkpoint,
    selection: {
      rootIds: ["root", "detached", "empty-root"],
      actionIds: (records as recovery.SharedRecoveryActionRecord[]).map((a) => a.id),
    },
    actions: records,
    originals: originals.payload,
    executions: executions.payload,
    sharedHistory: shared.payload,
  });
}

async function prepareRunArchive(records?: unknown) {
  if (records)
    return recovery.describeSharedRecoveryRunArchive({
      checkpoint: originalArchive.checkpoint,
      selection: {
        effectSets: (records as recovery.SharedRecoveryRetainedSet[]).map((set) => ({
          id: set.id,
          rootId: set.rootId,
          source: set.source,
          baselineId: set.history.selection.baselineId,
          effectCount: set.history.selection.effectSets[0].effectCount,
          executionCount: set.executions.selection.effectSets[0].executionCount,
        })),
      },
      effectSets: records,
      actionArchive: originalArchive.payload,
      originals: originals.payload,
      executions: executions.payload,
      sharedHistory: shared.payload,
    });
  const sets: recovery.SharedRecoveryRetainedSet[] = [];
  const inventory: recovery.SharedRecoveryRetainedSelection["effectSets"][number][] = [];
  const selectedBefore = new Map<string, recovery.SharedRecoveryProjection>();
  let currentBefore = shared.payload.history.baseline.projection;
  for (const set of shared.payload.history.effectSets) {
    selectedBefore.set(set.id, currentBefore);
    currentBefore = recovery.reconstructSharedRecoveryProjection(
      { baseline: { id: "cursor", projection: currentBefore }, effectSets: [set] },
      { baselineId: "cursor", effectSets: [{ id: set.id, effectCount: set.effects.length }] },
    );
  }
  const context = (n?: number) => ({
    ...shared.payload.history.baseline.projection,
    tables: shared.payload.history.baseline.projection.tables.map((t) => ({
      ...t,
      rows:
        t.name === "namespace" && n !== undefined ? [row(n)] : t.name === "namespace" ? [] : t.rows,
    })),
  });
  for (const [id, source, before, after, childRef, extra, skipped] of [
    ["origin", "origin", 7, 8, 5, false, true],
    ["empty", "authoritative", undefined, undefined, undefined, false, false],
    ["detached-origin", "origin", 21, 22, 18, true, true],
    ["superseded", "rebase", 9, 10, 11, false, false],
    ["detached-rebase", "rebase", 25, 26, 23, true, false],
    ["edit", "rebase", undefined, undefined, undefined, false, false],
    ["detached-authoritative", "authoritative", 29, undefined, 27, true, false],
  ] as const) {
    const selected = id === "edit" || id === "empty";
    const group = clone(executions.payload.effectSets[id === "empty" ? 1 : 0]);
    group.id = id;
    if (extra) {
      const originalsById = new Map(originalArchive.payload.actions.map((a) => [a.id, a]));
      const root = originalsById.get("detached")!,
        child = originalsById.get("detached-child")!,
        grand = originalsById.get("detached-grand")!,
        skip = originalsById.get("detached-skipped")!;
      group.invocation = {
        id: root.id,
        kind: root.kind,
        contractVersion: root.contractVersion,
        input: root.input,
      };
      group.generated = root.generated;
      group.executions = [
        {
          ...group.invocation,
          parentId: null,
          executionOrd: 0,
          generated: {
            child: root.generated.child,
            ...(skipped ? { skipped: root.generated.skipped } : {}),
          },
        },
        {
          id: child.id,
          kind: child.kind,
          contractVersion: child.contractVersion,
          parentId: root.id,
          executionOrd: 1,
          input: { ref: reference(childRef!) },
          generated: { grand: root.generated.grand },
        },
        {
          id: grand.id,
          kind: grand.kind,
          contractVersion: grand.contractVersion,
          parentId: child.id,
          executionOrd: 2,
          input: { ref: reference(childRef! + 1) },
          generated: {},
        },
        ...(skipped
          ? [
              {
                id: skip.id,
                kind: skip.kind,
                contractVersion: skip.contractVersion,
                parentId: root.id,
                executionOrd: 3,
                input: skip.input,
                generated: {},
              },
            ]
          : []),
      ];
      group.effects =
        after === undefined
          ? []
          : [
              { ord: 0, actionId: child.id, executionOrd: 1 },
              { ord: 1, actionId: grand.id, executionOrd: 2 },
            ];
    } else if (!selected) {
      group.executions[1].input = { ref: reference(childRef!) };
      group.effects = [
        { ord: 0, actionId: "child", executionOrd: 1 },
        { ord: 1, actionId: "root", executionOrd: 0 },
      ];
      if (skipped) {
        group.executions[0].generated.skipped = group.generated.skipped;
        group.executions.push({
          id: "skipped",
          kind: "future.skipped",
          contractVersion: 99,
          parentId: "root",
          executionOrd: 2,
          input: { ref: reference(6) },
          generated: {},
        });
      }
    }
    const fx = selected
      ? shared.payload.history.effectSets[id === "empty" ? 1 : 0].effects
      : after === undefined
        ? []
        : [
            {
              ord: 0,
              table: "namespace",
              key: { id: ["text", "n"] },
              op: "U",
              before: row(before!),
              after: row(after),
            },
            {
              ord: 1,
              table: "namespace",
              key: { id: ["text", "n"] },
              op: "D",
              before: row(after),
              after: null,
            },
          ];
    const history = await recovery.describeSharedRecoveryHistory(
      {
        baseline: {
          id: `before-${id}`,
          projection: selected ? selectedBefore.get(id)! : context(before),
        },
        effectSets: [{ id, effects: fx }],
      },
      identity,
      { baselineId: `before-${id}`, effectSets: [{ id, effectCount: fx.length }] },
    );
    const run = await recovery.describeSharedRecoveryExecutions({
      checkpoint: history.checkpoint,
      sharedHistory: history.payload,
      selection: {
        baselineId: `before-${id}`,
        effectSets: [{ id, rootId: group.invocation.id, executionCount: group.executions.length }],
      },
      effectSets: [group],
    });
    sets.push({
      id,
      rootId: group.invocation.id,
      source,
      history: history.payload,
      executions: run.payload,
    });
    inventory.push({
      id,
      rootId: group.invocation.id,
      source,
      baselineId: `before-${id}`,
      effectCount: fx.length,
      executionCount: group.executions.length,
    });
  }
  return recovery.describeSharedRecoveryRunArchive({
    checkpoint: originalArchive.checkpoint,
    selection: { effectSets: inventory },
    effectSets: sets,
    actionArchive: originalArchive.payload,
    originals: originals.payload,
    executions: executions.payload,
    sharedHistory: shared.payload,
  });
}

export async function replaceRunArchive(records: unknown) {
  archive = await prepareRunArchive(records);
}

export async function prepareMismatchedProjection() {
  const projection = recovery.parseSharedRecoveryProjection({
    ...shared.projection,
    tables: shared.projection.tables.map(({ name }) => ({
      name,
      rows:
        name === "namespace"
          ? [row(1)]
          : name === "warp"
            ? [
                {
                  id: ["text", "w"],
                  namespace_id: ["text", "n"],
                  pos_x: ["integer", "0"],
                  pos_y: ["real", "3ff0000000000000"],
                },
              ]
            : [],
    })),
  });
  shared = await recovery.describeSharedRecoveryHistory(
    {
      baseline: { id: "baseline", projection },
      effectSets: [
        { id: "edit", effects: [] },
        { id: "empty", effects: [] },
      ],
    },
    identity,
    {
      baselineId: "baseline",
      effectSets: [
        { id: "edit", effectCount: 0 },
        { id: "empty", effectCount: 0 },
      ],
    },
  );
  const groups = JSON.parse(JSON.stringify(executions.payload.effectSets));
  groups[0].effects = [];
  executions = await recovery.describeSharedRecoveryExecutions({
    checkpoint: shared.checkpoint,
    sharedHistory: shared.payload,
    selection: executions.payload.selection,
    effectSets: groups,
  });
  originals = await recovery.describeSharedRecoveryActions({
    checkpoint: executions.checkpoint,
    executions: executions.payload,
    sharedHistory: shared.payload,
    selection: originals.payload.selection,
    actions: originals.payload.actions,
  });
  originalArchive = await prepareOriginalArchive();
  archive = await prepareRunArchive();
}
