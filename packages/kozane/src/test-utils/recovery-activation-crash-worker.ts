/** Acknowledge each staged activation commit before the parent terminates this process. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { applyMigrations } from "@kozane/core/migrations";
import { captureActiveRecoveryCheckpoint } from "@kozane/core/recovery";
import { brandDb } from "../db/tx.js";
import * as schema from "../db/schema.js";
import { activateStagedRecoveryDestination } from "../lib/server/recovery-action-history-installation.js";

const [root, operation, stop = ""] = process.argv.slice(2);
const request = JSON.parse(await readFile(join(root, "activation-request.json"), "utf8"));
const clients: ReturnType<typeof createClient>[] = [];
function open(url: string) {
  const client = createClient({ url });
  clients.push(client);
  return brandDb(drizzle(client, { schema }));
}
async function boundary(name: string) {
  if (name !== stop) return;
  await new Promise<void>((resume) => {
    process.on("message", (message) => {
      if (message === "resume") resume();
    });
    setImmediate(() => {
      global.gc!();
      process.send!({ boundary: name });
    });
  });
}

try {
  assert.equal(operation, "activate");
  const destination = open(`file:${join(root, "destination.sqlite")}`);
  const phases = [
    ["history", "action"],
    ["materialization", "recovery_materialization_installation"],
    ["block", "recovery_write_block"],
    ["activation", "recovery_epoch_activation"],
  ] as const;
  const present = async (tx: DatabaseHandle) => {
    const result: boolean[] = [];
    for (const [, table] of phases)
      result.push(
        (await tx.values(sql`SELECT 1 FROM ${sql.identifier(table)} LIMIT 1`)).length > 0,
      );
    return result;
  };
  const before = await withReadTx(destination, (tx) => present(tx as unknown as DatabaseHandle));
  const observed = createDatabaseAdapter(new Proxy(destination, {}), {
    read: (work) => withReadTx(destination, (tx) => work(tx as unknown as DatabaseHandle)),
    write: async (work) => {
      let phase = "";
      const result = await withTx(destination, async (tx) => {
        const was = await present(tx);
        const value = await work(tx);
        const now = await present(tx);
        const changed = now.findIndex((exists, index) => exists && !was[index]);
        if (changed >= 0) {
          phase = phases[changed][0];
          await boundary(`${phase}-before-commit`);
        }
        return value;
      });
      if (phase) await boundary(`${phase}-committed`);
      return result;
    },
  });
  const result = await activateStagedRecoveryDestination({
    ...request,
    db: observed,
    root,
    createValidationDatabase: async () => {
      const validation = open(
        `file:${join(root, `activation-validation-${process.pid}-${clients.length}.sqlite`)}`,
      );
      await applyMigrations(validation);
      return validation;
    },
  });
  assert.equal(result.historyChanged, !before[0]);
  assert.equal(result.materializationChanged, !before[1]);
  assert.equal(result.writeBlockChanged, !before[2]);
  assert.equal(result.activationChanged, !before[3]);
  assert.equal(result.changed, !before[3]);
  assert.deepEqual(result.activation.destinationIdentity, request.destinationExpected);
  assert.equal((await destination.values(sql`SELECT 1 FROM action_capture_scope`)).length, 0);
  await assert.rejects(destination.run(sql`INSERT INTO scope VALUES('uncaptured','Refused')`));
  const checkpoint = await captureActiveRecoveryCheckpoint(
    destination,
    request.destinationExpected,
    "after-activation-crash",
  );
  assert.deepEqual(
    checkpoint.shared.payload.selection.effectSets.map((set) => set.id),
    ["later"],
  );
  if (stop) throw Error(`Activation never reached ${stop}`);
} finally {
  for (const client of clients) client.close();
}
process.send!({ complete: true });
process.disconnect!();
