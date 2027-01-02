/** Inspect or explicitly activate an independently trusted staged recovery destination. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import {
  readActionHistoryRoot,
  inspectActionHistoryOrigin,
  type ActionHistoryRoot,
  type ActionHistoryOriginExpectation,
} from "@kozane/core/actions";
import {
  createDatabaseAdapter,
  withReadTx,
  type DatabaseHandle,
  type ReadTx,
} from "@kozane/core/database";
import { applyMigrations } from "@kozane/core/migrations";
import type { RecoveryActivationProgress } from "@kozane/core/recovery";
import { brandDb } from "../../db/tx.js";
import * as schema from "../../db/schema.js";
import { fileDbUrl } from "../../lib/db-url.js";
import { withRecoveryDestination } from "../lib/recovery-destination.js";
import { readRecoveryOriginExpectations } from "../lib/recovery-expectations.js";

function summary(progress: RecoveryActivationProgress) {
  return {
    phase: progress.phase,
    mode: progress.mode,
    destinationIdentity: progress.destinationIdentity,
    baselineId: progress.selection.baseline.id,
    effectSetCount: progress.selection.effectSets.length,
  };
}
function printProgress(progress: ReturnType<typeof summary>) {
  console.log(`Recovery phase: ${progress.phase}`);
  console.log(`Mode: ${progress.mode}`);
  console.log(`Workspace: ${progress.destinationIdentity.workspaceId}`);
  console.log(`Device: ${progress.destinationIdentity.deviceId}`);
  console.log(`Epoch: ${progress.destinationIdentity.epochId}`);
  console.log(`Checkpoint: ${progress.destinationIdentity.checkpointId}`);
  console.log(`Schema: ${progress.destinationIdentity.schemaId}`);
  console.log(`Baseline: ${progress.baselineId}`);
  console.log(`Applied effect sets: ${progress.effectSetCount}`);
}

export async function dbRecoveryInspect(file: string, options: { json?: boolean } = {}) {
  const json = options.json === true;
  const progress = await withRecoveryDestination(file, "inspect", async (destination) => {
    const { inspectStagedRecoveryActivationProgress } =
      await import("../../lib/server/staged-recovery-bundle.js");
    return inspectStagedRecoveryActivationProgress(destination);
  });
  if (json) console.log(JSON.stringify(summary(progress), null, 2));
  else printProgress(summary(progress));
}

function withInspectedRecoverySnapshot<T>(
  file: string,
  inspect: (tx: ReadTx, progress: RecoveryActivationProgress) => Promise<T>,
) {
  return withRecoveryDestination(file, "inspect", async (destination) =>
    withReadTx(destination.db, async (tx) => {
      // Reuse this snapshot for artifact inspection and history lookup. A later
      // capture must not change the selection between the two observations.
      const db = createDatabaseAdapter(new Proxy(destination.db, {}), {
        read: (read) => read(tx as unknown as DatabaseHandle),
        write: async () => {
          throw Error("Recovery history inspection attempted a write");
        },
      });
      const { inspectStagedRecoveryActivationProgress } =
        await import("../../lib/server/staged-recovery-bundle.js");
      const progress = await inspectStagedRecoveryActivationProgress({ ...destination, db });
      return inspect(tx, progress);
    }),
  );
}

function historySummary(
  progress: RecoveryActivationProgress,
  history: ActionHistoryRoot | null,
  rootId: string,
  status: "retained" | "recorded" | "absent",
) {
  return {
    ...summary(progress),
    rootId,
    status,
    root: history
      ? {
          kind: history.root.kind,
          contractVersion: history.root.contractVersion,
          deviceId: history.root.deviceId,
          epochId: history.root.epochId,
          hlc: history.root.hlc,
          sequence: history.root.seq,
          actionCount: history.actions.length,
        }
      : null,
    effectSets:
      history?.effectSets.map((set) => ({
        id: set.id,
        source: set.source,
        executionCount: set.execution.executions.length,
        effectCount: set.effects.length,
      })) ?? [],
    selectedEffectSets: progress.selection.effectSets
      .map((set, ordinal) => ({ id: set.id, rootId: set.rootId, ordinal }))
      .filter((set) => set.rootId === rootId)
      .map(({ id, ordinal }) => ({ id, ordinal })),
  };
}

function printHistory(result: ReturnType<typeof historySummary>) {
  printProgress(result);
  console.log(`Root: ${result.rootId}`);
  console.log(`History: ${result.status}`);
  if (result.root) {
    console.log(`Kind: ${result.root.kind} (version ${result.root.contractVersion})`);
    console.log(`Original sequence: ${result.root.sequence}`);
    console.log(`Recorded actions: ${result.root.actionCount}`);
    for (const set of result.effectSets)
      console.log(
        `Retained set: ${set.id} (${set.source}, ${set.executionCount} executions, ${set.effectCount} effects)`,
      );
  }
  for (const set of result.selectedEffectSets)
    console.log(`Selected set: ${set.id} (ordinal ${set.ordinal})`);
}

export async function dbRecoveryHistory(
  file: string,
  rootId: string,
  options: { json?: boolean } = {},
) {
  const json = options.json === true;
  const result = await withInspectedRecoverySnapshot(file, async (tx, progress) => {
    const history = await readActionHistoryRoot(tx, rootId);
    return historySummary(progress, history, rootId, history ? "retained" : "absent");
  });
  if (json) console.log(JSON.stringify(result, null, 2));
  else printHistory(result);
}

export async function dbRecoveryOrigin(
  file: string,
  originFile: string,
  options: { json?: boolean } = {},
) {
  const json = options.json === true;
  const trusted = readRecoveryOriginExpectations(originFile);
  const expected = trusted.expectations as ActionHistoryOriginExpectation;
  const result = await withInspectedRecoverySnapshot(file, async (tx, progress) => {
    trusted.assertUnchanged();
    const inspection = await inspectActionHistoryOrigin(tx, expected);
    trusted.assertUnchanged();
    return {
      ...historySummary(
        progress,
        inspection.status === "recorded" ? inspection.history : null,
        expected.invocation.id,
        inspection.status,
      ),
      originEffectSetId: expected.capture.id,
    };
  });
  trusted.assertUnchanged();
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    printHistory(result);
    console.log(`Expected origin set: ${result.originEffectSetId}`);
  }
}

export async function dbRecoveryActivate(
  file: string,
  options: { apply?: boolean; json?: boolean } = {},
) {
  if (options.apply !== true) throw Error("Recovery activation requires --apply");
  const json = options.json === true;
  const completed = await withRecoveryDestination(
    file,
    "activate",
    async (destination, assertIdentity) => {
      const { activateStagedRecoveryDestination } =
        await import("../../lib/server/recovery-action-history-installation.js");
      const { inspectStagedRecoveryActivationProgress } =
        await import("../../lib/server/staged-recovery-bundle.js");
      const clients: ReturnType<typeof createClient>[] = [];
      let validationRoot: string | undefined;
      let directory: Promise<string> | undefined;
      try {
        const activation = await activateStagedRecoveryDestination({
          ...destination,
          createValidationDatabase: async () => {
            assertIdentity();
            const area = await (directory ??= mkdtemp(
              join(tmpdir(), "kozane-recovery-validation-"),
            ).then((path) => {
              validationRoot = path;
              return path;
            }));
            const client = createClient({ url: fileDbUrl(join(area, `${clients.length}.sqlite`)) });
            clients.push(client);
            const db = brandDb(drizzle(client, { schema }));
            await applyMigrations(db);
            assertIdentity();
            return db;
          },
        });
        const progress = await inspectStagedRecoveryActivationProgress(destination);
        if (progress.phase !== "active")
          throw Error("Recovery activation did not reach the active phase");
        return {
          ...summary(progress),
          changed: activation.changed,
          historyChanged: activation.historyChanged,
          materializationChanged: activation.materializationChanged,
          writeBlockChanged: activation.writeBlockChanged,
          activationChanged: activation.activationChanged,
        };
      } finally {
        try {
          for (const client of clients) client.close();
        } finally {
          if (validationRoot) await rm(validationRoot, { recursive: true, force: true });
        }
      }
    },
  );
  if (json) console.log(JSON.stringify(completed, null, 2));
  else {
    printProgress(completed);
    console.log(
      completed.changed ? "Canonical capture activated." : "Canonical capture was already active.",
    );
  }
}
