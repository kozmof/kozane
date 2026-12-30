import {
  fixture,
  writeActivationRequest,
  runRecoveryCommand,
  runRecoveryCli,
  recoveryOriginRequest,
  recoveryState,
  recoveryFiles,
} from "../../test-utils/action-history-recovery-staging.js";
import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import {
  installStagedRecoveryActionHistory,
  installStagedRecoveryMaterialization,
  blockStagedRecoveryWrites,
  activateStagedRecoveryEpoch,
} from "./recovery-action-history-installation.js";

it.each(["complete", "shared-only"] as const)(
  "inspects staged %s recovery through the CLI without changing records or artifacts",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const { writeServerState } = await import("./runtime-state.js");
    await fs.writeFile(
      join(f.destinationRoot, ".kozane/config.json"),
      JSON.stringify({ name: "Recovered", taskspace: { searchRoots: ["."] } }),
    );
    writeServerState(f.destinationRoot, process.pid, {
      memory: true,
      databaseUrl: `file:${join(f.destinationRoot, "ignored-memory.sqlite")}`,
    });
    const request = await writeActivationRequest(f);
    const expectations = join(f.destinationRoot, "trusted-expectations.json");
    await fs.writeFile(expectations, JSON.stringify({ version: 1, ...request }));
    const databaseFile = ".kozane/kozane.db";
    const databasePath = join(f.destinationRoot, databaseFile);
    const options = { ...f.options, db: f.destination, root: f.destinationRoot };
    const check = async (phase: string) => {
      await fs.copyFile(join(f.destinationRoot, "destination.sqlite"), databasePath);
      const before = await recoveryState(f.destinationRoot, databaseFile);
      const files = await recoveryFiles(f.destinationRoot);
      const trustedBytes = await fs.readFile(expectations);
      const result = runRecoveryCli(f.destinationRoot, expectations, "--json");
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        phase,
        mode,
        destinationIdentity: f.options.destinationExpected,
        baselineId: "baseline",
        effectSetCount: 1,
      });
      expect(result.stdout).not.toContain("projection");
      expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
      expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
      expect(await fs.readFile(expectations)).toEqual(trustedBytes);
      expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
      expect(existsSync(join(f.destinationRoot, "ignored-memory.sqlite"))).toBe(false);
    };
    await check("staged");
    await installStagedRecoveryActionHistory(options);
    await check("history");
    await installStagedRecoveryMaterialization(options);
    await check("materialization");
    await blockStagedRecoveryWrites(options);
    await check("blocked");
    await activateStagedRecoveryEpoch(options);
    await check("active");
    const result = runRecoveryCli(f.destinationRoot, expectations);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Recovery phase: active");
    expect(result.stdout).toContain("Applied effect sets: 1");
  },
  120_000,
);
it("refuses recovery CLI failures without creating, migrating or repairing the destination", async () => {
  const f = await fixture("shared-only");
  const staged = await stage(f.options);
  await fs.writeFile(
    join(f.destinationRoot, ".kozane/config.json"),
    JSON.stringify({ name: "Recovered", taskspace: { searchRoots: ["."] } }),
  );
  const request = await writeActivationRequest(f);
  const expectations = join(f.destinationRoot, "trusted-expectations.json");
  await fs.writeFile(expectations, JSON.stringify({ version: 1, ...request }));
  const originFile = join(f.destinationRoot, "trusted-origin.json");
  await fs.writeFile(originFile, JSON.stringify(recoveryOriginRequest(f)));
  const databasePath = join(f.destinationRoot, ".kozane/kozane.db");
  let result = runRecoveryCli(f.destinationRoot, expectations);
  expect(result.status).toBe(1);
  expect(existsSync(databasePath)).toBe(false);
  await fs.copyFile(join(f.destinationRoot, "destination.sqlite"), databasePath);
  const before = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  const assertRefused = () => {
    const failed = runRecoveryCli(f.destinationRoot, expectations);
    expect(failed.status).toBe(1);
    expect(failed.stdout).toBe("");
    const history = runRecoveryCommand(
      f.destinationRoot,
      "history",
      expectations,
      "image-root",
      "--json",
    );
    expect(history.status).toBe(1);
    expect(history.stdout).toBe("");
    const origin = runRecoveryCommand(
      f.destinationRoot,
      "origin",
      expectations,
      originFile,
      "--json",
    );
    expect(origin.status).toBe(1);
    expect(origin.stdout).toBe("");
    return failed;
  };
  await fs.writeFile(expectations, JSON.stringify({ version: 2, ...request }));
  expect(assertRefused().stderr).toContain("Unsupported recovery expectations version");
  await fs.writeFile(expectations, JSON.stringify({ version: 1, ...request }));
  const prior = `${databasePath}.prior`;
  await fs.rename(databasePath, prior);
  await fs.symlink(prior, databasePath);
  expect(assertRefused().stderr).toContain("regular");
  await fs.unlink(databasePath);
  await fs.rename(prior, databasePath);
  const pending = join(
    f.destinationRoot,
    ".kozane/recovery/staged-bundles",
    `.pending-${request.checkpoint.sha256}.json`,
  );
  await fs.writeFile(pending, "Interrupted evidence");
  expect(assertRefused().stderr).toContain("Temporary");
  expect(await fs.readFile(pending, "utf8")).toBe("Interrupted evidence");
  await fs.unlink(pending);
  const image = join(f.destinationRoot, staged.bundle.index.manifest.entries[0].name);
  const originalImage = await fs.readFile(image);
  await fs.writeFile(image, "Changed bytes");
  assertRefused();
  await fs.mkdir(join(f.destinationRoot, "validation-scratch"));
  const refusedActivation = runRecoveryCommand(
    f.destinationRoot,
    "activate",
    expectations,
    "--apply",
  );
  expect(refusedActivation.status).toBe(1);
  expect(refusedActivation.stdout).toBe("");
  expect(await fs.readFile(image, "utf8")).toBe("Changed bytes");
  expect(await recoveryState(f.destinationRoot, ".kozane/kozane.db")).toEqual(before);
  result = runRecoveryCli(f.destinationRoot, expectations, "--apply");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("unknown option");
  await fs.writeFile(image, originalImage);
  const client = createClient({ url: `file:${databasePath}` });
  try {
    await client.execute(
      'DELETE FROM "__drizzle_migrations" WHERE created_at=(SELECT max(created_at) FROM "__drizzle_migrations")',
    );
  } finally {
    client.close();
  }
  const incomplete = await recoveryState(f.destinationRoot, ".kozane/kozane.db");
  expect(incomplete.tables.__drizzle_migrations).toHaveLength(
    before.tables.__drizzle_migrations.length - 1,
  );
  expect(assertRefused().stderr.toLowerCase()).toContain("migration");
  const incompleteActivation = runRecoveryCommand(
    f.destinationRoot,
    "activate",
    expectations,
    "--apply",
  );
  expect(incompleteActivation.status).toBe(1);
  expect(incompleteActivation.stderr.toLowerCase()).toContain("migration");
  expect(await recoveryState(f.destinationRoot, ".kozane/kozane.db")).toEqual(incomplete);
}, 120_000);
