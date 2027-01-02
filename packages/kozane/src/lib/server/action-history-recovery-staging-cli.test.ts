import {
  fixture,
  runRecoveryCommand,
  runRecoveryCli,
  prepareRecoveryCli,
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
  composeActions,
  createServiceActionRegistry,
  createActionBindings,
  createActionHistoryCaptureHooks,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";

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
      const registry = createServiceActionRegistry({
        "taskspaces.createFile": { recover },
        "taskspaces.saveFile": { recover },
        "taskspaces.createDirectory": { recover },
        "taskspaces.renameEntry": { recover },
        "taskspaces.removeEntry": { recover },
      });
      await composeActions({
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
      root: { kind: "system.compose", contractVersion: 1, actionCount: 2 },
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
