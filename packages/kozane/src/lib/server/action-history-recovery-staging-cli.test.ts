import {
  fixture,
  writeActivationRequest,
  runRecoveryCommand,
  runRecoveryCli,
  prepareRecoveryCli,
  recoveryOriginRequest,
  interruptRecoveryCli,
  recoveryState,
  recoveryFiles,
} from "../../test-utils/action-history-recovery-staging.js";
import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { brandDb } from "../../db/tx.js";
import * as schema from "../../db/schema.js";
import { createServiceContext } from "@kozane/core/database";
import {
  composeActionsV3,
  createServiceActionRegistryV3,
  createActionBindings,
  createActionHistoryCaptureHooks,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import {
  installStagedRecoveryActionHistory,
  installStagedRecoveryMaterialization,
  blockStagedRecoveryWrites,
  activateStagedRecoveryEpoch,
  activateStagedRecoveryDestination,
} from "./recovery-action-history-installation.js";

it.each(["complete", "shared-only"] as const)(
  "activates staged %s recovery through the CLI and preserves matching retries",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const databaseFile = ".kozane/kozane.db";
    const before = await recoveryState(f.destinationRoot, databaseFile);
    const files = await recoveryFiles(f.destinationRoot);
    const denied = runRecoveryCommand(f.destinationRoot, "activate", expectations, "--json");
    expect(denied.status).toBe(1);
    expect(denied.stderr).toContain("--apply");
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    const activated = runRecoveryCommand(
      f.destinationRoot,
      "activate",
      expectations,
      "--apply",
      "--json",
    );
    expect(activated.status, activated.stderr).toBe(0);
    expect(JSON.parse(activated.stdout)).toMatchObject({
      phase: "active",
      mode,
      effectSetCount: 1,
      destinationIdentity: f.options.destinationExpected,
      changed: true,
      historyChanged: true,
      materializationChanged: true,
      writeBlockChanged: true,
      activationChanged: true,
    });
    const finished = await recoveryState(f.destinationRoot, databaseFile);
    expect(finished.definitions).toEqual(before.definitions);
    for (const [table, rows] of Object.entries(before.tables))
      if (
        ![
          "action",
          "action_effect_set",
          "action_execution",
          "action_effect",
          "sqlite_sequence",
          "recovery_materialization_installation",
          "recovery_write_block",
          "recovery_epoch_activation",
          "recovery_materialization",
          "action_workspace_run_context",
        ].includes(table)
      )
        expect(finished.tables[table]).toEqual(rows);
    expect(finished.tables.action).toHaveLength(4);
    const contexts = f.source.captured.runArchive.payload.effectSets.map((run) => {
      const context = {
        version: 2,
        identity: {
          workspaceId: f.options.destinationExpected.workspaceId,
          deviceId: f.options.destinationExpected.deviceId,
          epochId: f.options.destinationExpected.epochId,
        },
        baseline: run.history.history.baseline,
      };
      return {
        effect_set_id: run.id,
        descriptor: JSON.stringify({
          ...context,
          sha256: createHash("sha256").update(JSON.stringify(context)).digest("hex"),
        }),
      };
    });
    expect(finished.tables.action_workspace_run_context).toHaveLength(contexts.length);
    expect(finished.tables.action_workspace_run_context).toEqual(expect.arrayContaining(contexts));
    expect(finished.tables.recovery_epoch_activation).toHaveLength(1);
    const retried = runRecoveryCommand(
      f.destinationRoot,
      "activate",
      expectations,
      "--apply",
      "--json",
    );
    expect(retried.status, retried.stderr).toBe(0);
    expect(JSON.parse(retried.stdout)).toMatchObject({
      phase: "active",
      changed: false,
      historyChanged: false,
      materializationChanged: false,
      writeBlockChanged: false,
      activationChanged: false,
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(finished);
    const afterFiles = await recoveryFiles(f.destinationRoot);
    delete files[databaseFile];
    delete afterFiles[databaseFile];
    expect(afterFiles).toEqual(files);
    const inspection = runRecoveryCli(f.destinationRoot, expectations, "--json");
    expect(inspection.status, inspection.stderr).toBe(0);
    expect(JSON.parse(inspection.stdout).phase).toBe("active");
    const client = createClient({ url: `file:${join(f.destinationRoot, databaseFile)}` });
    try {
      await expect(
        client.execute("INSERT INTO scope VALUES('uncaptured','Refused')"),
      ).rejects.toThrow();
      const schemaVersion = migrations.at(-1)!.idx;
      const db = brandDb(drizzle(client, { schema }));
      const recover = async () => {
        throw Error("Unexpected filesystem recovery");
      };
      const registry = createServiceActionRegistryV3({
        "taskspaces.createFile": { recover },
        "taskspaces.saveFile": { recover },
        "taskspaces.createDirectory": { recover },
        "taskspaces.renameEntry": { recover },
        "taskspaces.removeEntry": { recover },
      });
      await composeActionsV3({
        db,
        registry,
        schemaVersion,
        id: "cli-activation-root",
        value: createServiceContext(),
        readers: {},
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => "cli-activation-child",
          now: () => {
            throw Error("Unexpected clock");
          },
        }),
        operation: async (actions) => {
          await actions.dispatch(["rename"], "namespaces.rename", {
            args: { namespaceId: "n" },
            body: { name: "After CLI activation" },
          });
        },
        ...createActionHistoryCaptureHooks({
          id: "cli-activation-set",
          source: "origin",
          deviceId: f.options.destinationExpected.deviceId,
          epochId: f.options.destinationExpected.epochId,
          schemaVersion,
          hlc: "cli:0",
        }),
      });
    } finally {
      client.close();
    }
    const captured = await recoveryState(f.destinationRoot, databaseFile);
    const history = runRecoveryCommand(
      f.destinationRoot,
      "history",
      expectations,
      "cli-activation-root",
      "--json",
    );
    expect(history.status, history.stderr).toBe(0);
    expect(JSON.parse(history.stdout)).toMatchObject({
      phase: "active",
      effectSetCount: 2,
      rootId: "cli-activation-root",
      status: "retained",
      root: { kind: "system.compose", contractVersion: 3, actionCount: 2 },
      effectSets: [
        { id: "cli-activation-set", source: "origin", executionCount: 2, effectCount: 1 },
      ],
      selectedEffectSets: [{ id: "cli-activation-set", ordinal: 1 }],
    });
    expect(history.stdout).not.toContain("After CLI activation");
    const acknowledged = runRecoveryCommand(
      f.destinationRoot,
      "activate",
      expectations,
      "--apply",
      "--json",
    );
    expect(acknowledged.status, acknowledged.stderr).toBe(0);
    expect(JSON.parse(acknowledged.stdout)).toMatchObject({
      phase: "active",
      changed: false,
      effectSetCount: 2,
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(captured);
    expect(
      (await fs.readdir(join(f.destinationRoot, "validation-scratch"))).filter((name) =>
        name.startsWith("kozane-recovery-validation-"),
      ),
    ).toEqual([]);
    expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "inspects retained %s root history through the CLI without exposing payloads or changing state",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const databaseFile = ".kozane/kozane.db";
    const inspect = (id: string, ...flags: string[]) =>
      runRecoveryCommand(f.destinationRoot, "history", expectations, id, ...flags);
    const staged = await recoveryState(f.destinationRoot, databaseFile);
    const stagedFiles = await recoveryFiles(f.destinationRoot);
    const missing = inspect("image-root", "--json");
    expect(missing.status, missing.stderr).toBe(0);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      phase: "staged",
      rootId: "image-root",
      status: "absent",
      root: null,
      effectSets: [],
      // The trusted bundle selection is already known before history installation.
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(staged);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(stagedFiles);
    const options = { ...f.options, root: f.destinationRoot, db: f.destination };
    await activateStagedRecoveryDestination(options);
    await fs.copyFile(
      join(f.destinationRoot, "destination.sqlite"),
      join(f.destinationRoot, databaseFile),
    );
    const before = await recoveryState(f.destinationRoot, databaseFile);
    const files = await recoveryFiles(f.destinationRoot);
    const selected = inspect("image-root", "--json");
    expect(selected.status, selected.stderr).toBe(0);
    expect(JSON.parse(selected.stdout)).toMatchObject({
      phase: "active",
      status: "retained",
      root: {
        kind: "root",
        contractVersion: 1,
        deviceId: "device",
        sequence: "9007199254740993",
        actionCount: 3,
      },
      effectSets: [
        { id: "later", source: "rebase", executionCount: 2 },
        { id: "origin", source: "origin", executionCount: 3 },
      ],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    const unselected = inspect("unselected-image-root", "--json");
    expect(unselected.status, unselected.stderr).toBe(0);
    expect(JSON.parse(unselected.stdout)).toMatchObject({
      status: "retained",
      root: { kind: "extra", actionCount: 1 },
      effectSets: [{ id: "unselected-origin", source: "origin" }],
      selectedEffectSets: [],
    });
    const absent = inspect("never-recorded", "--json");
    expect(absent.status, absent.stderr).toBe(0);
    expect(JSON.parse(absent.stdout)).toMatchObject({
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [],
    });
    for (const id of ["generated-1", " "]) {
      const refused = inspect(id, "--json");
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
    }
    const text = inspect("image-root");
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain("Original sequence: 9007199254740993");
    expect(text.stdout).toContain("Selected set: later (ordinal 0)");
    for (const output of [selected.stdout, unselected.stdout, text.stdout])
      for (const privateField of [
        "kozane-image:",
        '"input"',
        '"generated"',
        '"before"',
        '"after"',
        '"projection"',
      ])
        expect(output).not.toContain(privateField);
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
    expect(await fs.readdir(join(f.destinationRoot, "validation-scratch"))).toEqual([]);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "matches trusted %s origin requests through the CLI without exposing payloads or changing state",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const originFile = join(f.destinationRoot, "trusted-origin.json");
    const request = recoveryOriginRequest(f);
    await fs.writeFile(originFile, JSON.stringify(request));
    const inspect = (...flags: string[]) =>
      runRecoveryCommand(f.destinationRoot, "origin", expectations, originFile, ...flags);
    const databaseFile = ".kozane/kozane.db";
    const staged = await recoveryState(f.destinationRoot, databaseFile);
    const stagedFiles = await recoveryFiles(f.destinationRoot);
    const missing = inspect("--json");
    expect(missing.status, missing.stderr).toBe(0);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      phase: "staged",
      rootId: "image-root",
      originEffectSetId: "origin",
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(staged);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(stagedFiles);
    await activateStagedRecoveryDestination({
      ...f.options,
      root: f.destinationRoot,
      db: f.destination,
    });
    await fs.copyFile(
      join(f.destinationRoot, "destination.sqlite"),
      join(f.destinationRoot, databaseFile),
    );
    const before = await recoveryState(f.destinationRoot, databaseFile);
    const files = await recoveryFiles(f.destinationRoot);
    const matched = inspect("--json");
    expect(matched.status, matched.stderr).toBe(0);
    expect(JSON.parse(matched.stdout)).toMatchObject({
      phase: "active",
      status: "recorded",
      rootId: "image-root",
      originEffectSetId: "origin",
      root: { sequence: "9007199254740993", actionCount: 3 },
      effectSets: [
        { id: "later", source: "rebase" },
        { id: "origin", source: "origin" },
      ],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    const text = inspect();
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain("History: recorded");
    expect(text.stdout).toContain("Expected origin set: origin");
    for (const output of [matched.stdout, text.stdout])
      for (const hidden of [
        "kozane-image:",
        '"input"',
        '"generated"',
        '"before"',
        '"after"',
        '"projection"',
      ])
        expect(output).not.toContain(hidden);
    for (const conflict of [
      { ...request, capture: { ...request.capture, id: "later" } },
      { ...request, capture: { ...request.capture, deviceId: "foreign" } },
      { ...request, capture: { ...request.capture, source: "rebase" } },
      { ...request, generated: {} },
      { ...request, invocation: { ...request.invocation, input: { changed: "private-input" } } },
      { ...request, invocation: { ...request.invocation, id: "missing-root" } },
    ]) {
      await fs.writeFile(originFile, JSON.stringify(conflict));
      const refused = inspect("--json");
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).not.toContain("private-input");
    }
    await fs.writeFile(
      originFile,
      JSON.stringify({
        ...request,
        capture: { ...request.capture, id: "unused-set" },
        invocation: {
          id: "unused-root",
          kind: "system.repair",
          contractVersion: 3,
          input: { args: {}, body: { target: "inventories" } },
        },
        generated: {},
      }),
    );
    const absent = inspect("--json");
    expect(absent.status, absent.stderr).toBe(0);
    expect(JSON.parse(absent.stdout)).toMatchObject({
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [],
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
    expect(await fs.readdir(join(f.destinationRoot, "validation-scratch"))).toEqual([]);
  },
  120_000,
);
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
      contractVersion: 3,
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
