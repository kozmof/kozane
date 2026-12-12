/** Reopen prepared payloads in a process with trusted descriptors and no captured arrays. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { applyMigrations } from "@kozane/core/migrations";
import { rememberActionHistoryCheckpoint } from "@kozane/core/recovery";
import { brandDb } from "../db/tx.js";
import * as schema from "../db/schema.js";
import {
  loadRegisteredActionHistoryCheckpointPayloads,
  loadUnregisteredActionHistoryCheckpointPayloads,
} from "../lib/server/action-history-checkpoint-payloads.js";

const request = JSON.parse(await readFile(process.argv[2], "utf8"));
const clients: ReturnType<typeof createClient>[] = [];
function open(url: string) {
  const client = createClient({ url });
  clients.push(client);
  return brandDb(drizzle(client, { schema }));
}
try {
  const db = open(request.url);
  const options = {
    db,
    root: request.root,
    expected: request.expected,
    limits: request.limits,
    createValidationDatabase: async () => {
      const validation = open(
        `file:${join(request.root, `resume-validation-${clients.length}.sqlite`)}`,
      );
      await applyMigrations(validation);
      return validation;
    },
  };
  const prepared = await loadUnregisteredActionHistoryCheckpointPayloads({
    ...options,
    checkpoints: request.checkpoints,
  });
  assert.equal((await rememberActionHistoryCheckpoint(db, prepared.checkpoints)).changed, true);
  const result = await loadRegisteredActionHistoryCheckpointPayloads(options);
  assert.deepEqual(result.payloads, prepared.payloads);
  assert.deepEqual(result.checkpoints, request.checkpoints);
  console.log("Prepared checkpoint resumed without captured arrays");
} finally {
  for (const client of clients) client.close();
}
