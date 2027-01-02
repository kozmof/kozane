/** Observe staged activation commits and read snapshots in a separate process. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { readFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DB,
  type DatabaseHandle,
} from "@kozane/core/database";
import { createNativeValidationDatabaseFactory } from "./native-validation-factory.js";
import { captureActiveRecoveryCheckpoint } from "@kozane/core/recovery";
import { brandDb } from "../db/tx.js";
import * as schema from "../db/schema.js";

const [root, operation, stop = ""] = process.argv.slice(2);
const request = JSON.parse(await readFile(join(root, "activation-request.json"), "utf8"));
const clients: ReturnType<typeof createClient>[] = [];
const validations: Awaited<ReturnType<ReturnType<typeof createNativeValidationDatabaseFactory>>>[] =
  [];
const openValidation = createNativeValidationDatabaseFactory(root);
let reached = false;
function open(url: string) {
  const client = createClient({ url });
  clients.push(client);
  return brandDb(drizzle(client, { schema }));
}
async function boundary(name: string) {
  if (name !== stop) return;
  reached = true;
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

if (operation.startsWith("inspect-") && stop === "inspection-image-read") {
  const openFile = fs.promises.open;
  let paused = false;
  fs.promises.open = async (...args: Parameters<typeof openFile>) => {
    const handle = await openFile(...args);
    if (String(args[0]).startsWith(join(root, ".kozane/assets/images") + "/")) {
      const read = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof read>) => {
        const result = await read(...readArgs);
        if (!paused && result.bytesRead) {
          paused = true;
          await boundary("inspection-image-read");
        }
        return result;
      }) as typeof handle.read;
    }
    return handle;
  };
  syncBuiltinESMExports();
}

async function activate(destination: DB) {
  const { activateStagedRecoveryDestination } =
    await import("../lib/server/recovery-action-history-installation.js");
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
      const opened = await openValidation();
      validations.push(opened);
      return opened.db;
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
}
try {
  const destination = open(`file:${join(root, "destination.sqlite")}`);
  if (operation.startsWith("inspect-")) {
    const { inspectStagedRecoveryActivationProgress } =
      await import("../lib/server/staged-recovery-bundle.js");
    let reads = 0;
    const readOnly = createDatabaseAdapter(new Proxy(destination, {}), {
      read: (work) => {
        reads++;
        return withReadTx(destination, (tx) => work(tx as unknown as DatabaseHandle));
      },
      write: async () => {
        throw Error("Progress inspection attempted a write");
      },
    });
    const progress = await inspectStagedRecoveryActivationProgress({
      ...request,
      db: readOnly,
      root,
    });
    const captured = operation === "inspect-active-captured";
    assert.equal(progress.phase, captured ? "active" : operation.slice("inspect-".length));
    assert.deepEqual(
      progress.selection.effectSets.map((set) => set.id),
      captured ? ["later", "recovery-crash-set"] : ["later"],
    );
    assert.deepEqual(progress.destinationIdentity, request.destinationExpected);
    assert.equal(reads, 1);
    assert.equal(clients.length, 1, "Inspection must not allocate validation databases");
    assert.equal(Object.isFrozen(progress), true);
  } else {
    assert.equal(operation, "activate");
    await activate(destination);
  }
  if (stop && !reached) throw Error(`Activation work never reached ${stop}`);
} finally {
  for (const opened of validations) opened.close();
  for (const client of clients) client.close();
}
process.send!({ complete: true });
process.disconnect!();
