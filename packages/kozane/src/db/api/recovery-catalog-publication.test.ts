import { recoveryTestTimeouts } from "../../test-utils/recovery-test-timeouts.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { withTx, type Tx } from "@kozane/core/database";
import { namespaceTable } from "@kozane/core/schema";
import * as recovery from "@kozane/core/recovery";
import { createTestDB } from "../../test-utils/db.js";
import { runArchiveAssetFixture } from "../../test-utils/run-archive-assets.js";
import { retainedRecoveryAssetFixture } from "../../test-utils/retained-recovery-assets.js";
import { recoveryDestinationEvidence } from "../../test-utils/recovery-destination-evidence.js";

type Register = (tx: Tx, input: unknown) => Promise<{ changed: boolean }>;
const catalogs = {
  local: {
    table: "local_recovery_checkpoint",
    register: recovery.rememberLocalRecoveryCheckpointInTx,
    sources: [],
  },
  shared: {
    table: "local_recovery_shared_history",
    register: recovery.rememberSharedRecoveryCheckpointInTx,
    sources: ["local"],
  },
  executions: {
    table: "local_recovery_executions",
    register: recovery.rememberSharedRecoveryExecutionCheckpointInTx,
    sources: ["local", "shared"],
  },
  actions: {
    table: "local_recovery_actions",
    register: recovery.rememberSharedRecoveryActionCheckpointInTx,
    sources: ["local", "shared", "executions"],
  },
  actionArchive: {
    table: "local_recovery_action_archives",
    register: recovery.rememberSharedRecoveryActionArchiveCheckpointInTx,
    sources: ["local", "shared", "executions", "actions"],
  },
  runs: {
    table: "local_recovery_run_archives",
    register: recovery.rememberSharedRecoveryRunArchiveCheckpointInTx,
    sources: ["local", "shared", "executions", "actions", "actionArchive"],
  },
  retained: {
    table: "local_recovery_retained_history",
    register: recovery.rememberSharedRecoveryRetainedCheckpointInTx,
    sources: ["local", "shared", "executions", "actions"],
  },
  assets: {
    table: "local_recovery_assets",
    register: recovery.rememberRecoveryAssetCheckpointInTx,
    sources: ["local", "shared"],
  },
  runAssets: {
    table: "local_recovery_run_assets",
    register: recovery.rememberRunArchiveAssetCheckpointInTx,
    sources: ["local", "shared", "executions", "actions", "actionArchive", "runs", "assets"],
  },
  retainedAssets: {
    table: "local_recovery_retained_assets",
    register: recovery.rememberRetainedRecoveryAssetCheckpointInTx,
    sources: ["local", "shared", "executions", "actions", "retained", "assets"],
  },
} satisfies Record<string, { table: string; register: Register; sources: readonly string[] }>;
type Kind = keyof typeof catalogs;
const kinds = Object.keys(catalogs) as Kind[];
vi.setConfig(recoveryTestTimeouts);
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fixture(kind: Kind) {
  const retained = kind === "retained" || kind === "retainedAssets";
  const source = retained ? await retainedRecoveryAssetFixture() : await runArchiveAssetFixture();
  const final = retained
    ? await recovery.describeRetainedRecoveryAssets(source)
    : await recovery.describeRunArchiveAssets(source);
  const branch = source.binding.checkpoint;
  const actions = retained ? branch.checkpoint : branch.checkpoint.checkpoint;
  const inputs: Partial<Record<Kind, unknown>> = {
    local: source.binding.localCheckpoint,
    shared: source.assetCheckpoint.binding.checkpoint,
    executions: actions.checkpoint,
    actions,
    assets: source.assetCheckpoint,
    ...(retained
      ? { retained: branch, retainedAssets: final.checkpoint }
      : { actionArchive: branch.checkpoint, runs: branch, runAssets: final.checkpoint }),
  };
  const db = await createTestDB();
  for (const name of kinds) {
    if (name === kind) break;
    if (inputs[name])
      await withTx<{ changed: boolean }>(db, (tx) => catalogs[name].register(tx, inputs[name]));
  }
  const register = () =>
    withTx(db, async (tx) => {
      await tx.insert(namespaceTable).values({ id: "dependent", name: "Dependent write" });
      return catalogs[kind].register(tx, inputs[kind]);
    });
  return {
    db,
    register,
    retry: () =>
      withTx<{ changed: boolean }>(db, (tx) => catalogs[kind].register(tx, inputs[kind])),
  };
}
const cases = kinds.flatMap((kind) => {
  const table = catalogs[kind].table;
  const result: [Kind, string, string][] = [
    [kind, "ignored insert", `BEFORE INSERT ON ${table} BEGIN SELECT RAISE(IGNORE); END`],
    [kind, "deleted receipt", `AFTER INSERT ON ${table} BEGIN DELETE FROM ${table}; END`],
    [
      kind,
      "changed receipt",
      `AFTER INSERT ON ${table} BEGIN UPDATE ${table} SET descriptor=json_set(descriptor,'$.sha256','${"b".repeat(64)}'); END`,
    ],
  ];
  if (!["local", "assets", "runAssets", "retainedAssets"].includes(kind))
    result.push([
      kind,
      "changed local binding",
      `AFTER INSERT ON ${table} BEGIN UPDATE ${table} SET local_descriptor=json_set(local_descriptor,'$.sha256','${"b".repeat(64)}'); END`,
    ]);
  for (const source of catalogs[kind].sources as readonly Kind[]) {
    const prior = catalogs[source].table;
    result.push(
      [
        kind,
        `deleted ${source} source`,
        `AFTER INSERT ON ${table} BEGIN DELETE FROM ${prior}; END`,
      ],
      [
        kind,
        `changed ${source} source`,
        `AFTER INSERT ON ${table} BEGIN UPDATE ${prior} SET descriptor=json_set(descriptor,'$.sha256','${"b".repeat(64)}'); END`,
      ],
    );
  }
  return result;
});
it.each(cases)(
  "refuses %s registration after %s and rolls back dependent writes",
  async (kind, _change, trigger) => {
    const f = await fixture(kind);
    await f.db.run(sql.raw(`CREATE TRIGGER alter_registration ${trigger}`));
    const before = await recoveryDestinationEvidence(f.db);
    await expect(f.register()).rejects.toThrow();
    expect(await recoveryDestinationEvidence(f.db)).toEqual(before);
    await f.db.run(sql`DROP TRIGGER alter_registration`);
    expect((await f.register()).changed).toBe(true);
    const registered = await recoveryDestinationEvidence(f.db);
    expect((await f.retry()).changed).toBe(false);
    expect(await recoveryDestinationEvidence(f.db)).toEqual(registered);
  },
);
