/** Inspect or explicitly activate an independently trusted staged recovery destination. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { applyMigrations } from "@kozane/core/migrations";
import type { RecoveryActivationProgress } from "@kozane/core/recovery";
import { brandDb } from "../../db/tx.js";
import * as schema from "../../db/schema.js";
import { fileDbUrl } from "../../lib/db-url.js";
import { withRecoveryDestination } from "../lib/recovery-destination.js";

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
