/** Reopen prepared payloads in a process with trusted descriptors and no captured arrays. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createNativeValidationDatabaseFactory } from "./native-validation-factory.js";
import { brandDb } from "../db/tx.js";
import * as schema from "../db/schema.js";
import {
  loadRegisteredActionHistoryCheckpointPayloads,
  registerPreparedActionHistoryCheckpointPayloads,
} from "../lib/server/action-history-checkpoint-payloads.js";

const request = JSON.parse(await readFile(process.argv[2], "utf8"));
const clients: ReturnType<typeof createClient>[] = [];
const validations: Awaited<ReturnType<ReturnType<typeof createNativeValidationDatabaseFactory>>>[] =
  [];
const openValidation = createNativeValidationDatabaseFactory(request.root);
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
      const opened = await openValidation();
      validations.push(opened);
      return opened.db;
    },
  };
  const prepared = await registerPreparedActionHistoryCheckpointPayloads({
    ...options,
    checkpoints: request.checkpoints,
  });
  assert.equal(prepared.changed, request.expectChanged ?? true);
  const result = await loadRegisteredActionHistoryCheckpointPayloads(options);
  assert.deepEqual(result.payloads, prepared.payloads);
  assert.deepEqual(result.checkpoints, request.checkpoints);
  console.log("Prepared checkpoint resumed without captured arrays");
} finally {
  for (const opened of validations) opened.close();
  for (const client of clients) client.close();
}
