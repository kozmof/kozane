/** Inspect an explicitly trusted staged recovery destination without running migrations. */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createDatabaseAdapter, withReadTx, type DatabaseHandle } from "@kozane/core/database";
import { brandDb } from "../../db/tx.js";
import * as schema from "../../db/schema.js";
import { dbPath, dbUrl } from "../lib/config.js";
import { requireWorkspace } from "../lib/workspace.js";
import { readRecoveryInspectionExpectations } from "../lib/recovery-expectations.js";

export async function dbRecoveryInspect(file: string, options: { json?: boolean } = {}) {
  const json = options.json === true;
  const trusted = readRecoveryInspectionExpectations(file);
  const { root } = requireWorkspace();
  const paths = [root, join(root, ".kozane"), dbPath(root)];
  const identities = paths.map((path, index) => {
    const stat = lstatSync(path, { bigint: true });
    if (stat.isSymbolicLink() || (index < 2 ? !stat.isDirectory() : !stat.isFile()))
      throw Error("Recovery inspection requires regular workspace directories and database");
    return stat;
  });
  const assertIdentity = () => {
    for (const [index, path] of paths.entries()) {
      const current = lstatSync(path, { bigint: true });
      if (
        current.isSymbolicLink() ||
        current.dev !== identities[index].dev ||
        current.ino !== identities[index].ino ||
        (index < 2 ? !current.isDirectory() : !current.isFile())
      )
        throw Error("Recovery inspection workspace or database identity changed");
    }
    trusted.assertUnchanged();
  };
  const client = createClient({ url: dbUrl(root) });
  try {
    assertIdentity();
    const destination = brandDb(drizzle(client, { schema }));
    const db = createDatabaseAdapter(new Proxy(destination, {}), {
      read: (work) => withReadTx(destination, (tx) => work(tx as unknown as DatabaseHandle)),
      write: async () => {
        throw Error("Recovery inspection attempted a write");
      },
    });
    const { inspectStagedRecoveryActivationProgress } =
      await import("../../lib/server/staged-recovery-bundle.js");
    const progress = await inspectStagedRecoveryActivationProgress({
      ...trusted.expectations,
      root,
      db,
    });
    assertIdentity();
    const summary = {
      phase: progress.phase,
      mode: progress.mode,
      destinationIdentity: progress.destinationIdentity,
      baselineId: progress.selection.baseline.id,
      effectSetCount: progress.selection.effectSets.length,
    };
    if (json) console.log(JSON.stringify(summary, null, 2));
    else {
      console.log(`Recovery phase: ${summary.phase}`);
      console.log(`Mode: ${summary.mode}`);
      console.log(`Workspace: ${summary.destinationIdentity.workspaceId}`);
      console.log(`Device: ${summary.destinationIdentity.deviceId}`);
      console.log(`Epoch: ${summary.destinationIdentity.epochId}`);
      console.log(`Checkpoint: ${summary.destinationIdentity.checkpointId}`);
      console.log(`Schema: ${summary.destinationIdentity.schemaId}`);
      console.log(`Baseline: ${summary.baselineId}`);
      console.log(`Applied effect sets: ${summary.effectSetCount}`);
    }
  } finally {
    client.close();
  }
}
