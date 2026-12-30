import {
  fixture,
  runRecoveryCommand,
  prepareRecoveryCli,
  recoveryOriginRequest,
  interruptRecoveryCli,
  recoveryState,
  recoveryFiles,
} from "../../test-utils/action-history-recovery-staging.js";
import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { brandDb } from "../../db/tx.js";
import * as schema from "../../db/schema.js";
import { migrations } from "@kozane/core/migrations";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import { activateStagedRecoveryDestination } from "./recovery-action-history-installation.js";

it.each(["history", "origin"] as const)(
  "keeps CLI %s lookup in its inspected snapshot while another connection activates",
  async (operation) => {
    const f = await fixture("shared-only");
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const argument =
      operation === "history" ? "image-root" : join(f.destinationRoot, "trusted-origin.json");
    if (operation === "origin")
      await fs.writeFile(argument, JSON.stringify(recoveryOriginRequest(f)));
    const databaseFile = ".kozane/kozane.db";
    const setup = createClient({ url: `file:${join(f.destinationRoot, databaseFile)}` });
    try {
      await setup.execute("PRAGMA journal_mode=WAL");
    } finally {
      setup.close();
    }
    const files = await recoveryFiles(f.destinationRoot);
    let committed: Awaited<ReturnType<typeof recoveryState>> | undefined;
    const output = await interruptRecoveryCli(
      f.destinationRoot,
      expectations,
      async () => {
        const client = createClient({ url: `file:${join(f.destinationRoot, databaseFile)}` });
        try {
          await activateStagedRecoveryDestination({
            ...f.options,
            root: f.destinationRoot,
            db: brandDb(drizzle(client, { schema })),
          });
        } finally {
          client.close();
        }
        committed = await recoveryState(f.destinationRoot, databaseFile);
        expect(committed.tables.action).toHaveLength(4);
        expect(committed.tables.recovery_epoch_activation).toHaveLength(1);
      },
      { operation, argument },
    );
    expect(JSON.parse(output)).toMatchObject({
      phase: "staged",
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    const current = runRecoveryCommand(
      f.destinationRoot,
      operation,
      expectations,
      argument,
      "--json",
    );
    expect(current.status, current.stderr).toBe(0);
    expect(JSON.parse(current.stdout)).toMatchObject({
      phase: "active",
      status: operation === "history" ? "retained" : "recorded",
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(committed);
    const afterFiles = await recoveryFiles(f.destinationRoot);
    // The concurrent writer owns SQLite's database and WAL sidecars. All managed
    // recovery artifacts and image identities must remain unchanged.
    for (const name of [databaseFile, `${databaseFile}-wal`, `${databaseFile}-shm`]) {
      delete files[name];
      delete afterFiles[name];
    }
    expect(afterFiles).toEqual(files);
  },
  120_000,
);
it("refuses replaced origin expectations after an actual CLI image read without changing state", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const expectations = await prepareRecoveryCli(f);
  const originFile = join(f.destinationRoot, "trusted-origin.json");
  const bytes = JSON.stringify({
    version: 1,
    capture: {
      id: "unused-set",
      source: "origin",
      deviceId: f.options.destinationExpected.deviceId,
      epochId: f.options.destinationExpected.epochId,
      hlc: "1:0",
      schemaVersion: migrations.at(-1)!.idx,
    },
    invocation: {
      id: "unused-root",
      kind: "system.repair",
      contractVersion: 1,
      input: { args: {}, body: { target: "inventories" } },
    },
    generated: {},
  });
  await fs.writeFile(originFile, bytes);
  const before = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  const files = await recoveryFiles(f.destinationRoot);
  const output = await interruptRecoveryCli(
    f.destinationRoot,
    expectations,
    async () => {
      await fs.rename(originFile, `${originFile}.prior`);
      await fs.writeFile(originFile, bytes);
    },
    { operation: "origin", argument: originFile, exitCode: 1 },
  );
  expect(output).toContain("expectations file identity changed");
  expect(output).not.toContain('"status"');
  expect(await fs.readFile(`${originFile}.prior`, "utf8")).toBe(bytes);
  const reviewed = runRecoveryCommand(
    f.destinationRoot,
    "origin",
    expectations,
    originFile,
    "--json",
  );
  expect(reviewed.status, reviewed.stderr).toBe(0);
  expect(JSON.parse(reviewed.stdout)).toMatchObject({ phase: "staged", status: "absent" });
  expect(await recoveryState(f.destinationRoot, ".kozane/kozane.db")).toEqual(before);
  expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
}, 120_000);
it("resumes CLI activation after process death preserves committed history", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const expectations = await prepareRecoveryCli(f);
  const databaseFile = ".kozane/kozane.db";
  const files = await recoveryFiles(f.destinationRoot);
  await interruptRecoveryCli(f.destinationRoot, expectations);
  const prefix = await recoveryState(f.destinationRoot, databaseFile);
  expect(prefix.tables.action).toHaveLength(4);
  expect(prefix.tables.recovery_materialization_installation).toEqual([]);
  expect(prefix.tables.recovery_write_block).toEqual([]);
  expect(prefix.tables.recovery_epoch_activation).toEqual([]);
  const completed = runRecoveryCommand(
    f.destinationRoot,
    "activate",
    expectations,
    "--apply",
    "--json",
  );
  expect(completed.status, completed.stderr).toBe(0);
  expect(JSON.parse(completed.stdout)).toMatchObject({
    phase: "active",
    historyChanged: false,
    materializationChanged: true,
    writeBlockChanged: true,
    activationChanged: true,
    changed: true,
  });
  const after = await recoveryState(f.destinationRoot, databaseFile);
  for (const table of [
    "action",
    "action_effect_set",
    "action_execution",
    "action_effect",
    "sqlite_sequence",
  ])
    expect(after.tables[table]).toEqual(prefix.tables[table]);
  const afterFiles = await recoveryFiles(f.destinationRoot);
  delete files[databaseFile];
  delete afterFiles[databaseFile];
  expect(afterFiles).toEqual(files);
}, 120_000);
it("refuses replaced CLI expectations before committing the next activation phase", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const expectations = await prepareRecoveryCli(f);
  const bytes = await fs.readFile(expectations);
  const output = await interruptRecoveryCli(f.destinationRoot, expectations, async () => {
    await fs.rename(expectations, `${expectations}.prior`);
    await fs.writeFile(expectations, bytes);
  });
  expect(output).toContain("Recovery expectations file identity changed");
  const prefix = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  expect(prefix.tables.action).toHaveLength(4);
  expect(prefix.tables.recovery_materialization_installation).toEqual([]);
  expect(prefix.tables.recovery_write_block).toEqual([]);
  expect(prefix.tables.recovery_epoch_activation).toEqual([]);
  const completed = runRecoveryCommand(
    f.destinationRoot,
    "activate",
    expectations,
    "--apply",
    "--json",
  );
  expect(completed.status, completed.stderr).toBe(0);
  expect(JSON.parse(completed.stdout)).toMatchObject({
    phase: "active",
    historyChanged: false,
    changed: true,
  });
  const after = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  for (const table of [
    "action",
    "action_effect_set",
    "action_execution",
    "action_effect",
    "sqlite_sequence",
  ])
    expect(after.tables[table]).toEqual(prefix.tables[table]);
  expect(await fs.readFile(`${expectations}.prior`)).toEqual(bytes);
  expect(
    (await fs.readdir(join(f.destinationRoot, "validation-scratch"))).filter((name) =>
      name.startsWith("kozane-recovery-validation-"),
    ),
  ).toEqual([]);
}, 120_000);
