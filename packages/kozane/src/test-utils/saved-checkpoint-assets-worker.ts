/** Derive image metadata in a fresh process using saved checkpoint files and trusted expectations. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { applyMigrations } from "@kozane/core/migrations";
import { brandDb } from "../db/tx.js";
import * as schema from "../db/schema.js";
import {
  describeRegisteredActionHistoryCheckpointAssets,
  saveActionHistoryCheckpointAssets,
} from "../lib/server/action-history-checkpoint-assets.js";

const request = JSON.parse(await readFile(process.argv[2], "utf8"));
const clients: ReturnType<typeof createClient>[] = [];
function open(url: string) {
  const client = createClient({ url });
  clients.push(client);
  return brandDb(drizzle(client, { schema }));
}
try {
  const options = {
    db: open(request.url),
    root: request.root,
    expected: request.expected,
    limits: request.limits,
    createValidationDatabase: async () => {
      const db = open(
        `file:${join(request.root, `asset-validation-${process.pid}-${clients.length}.sqlite`)}`,
      );
      await applyMigrations(db);
      return db;
    },
  };
  const assets = await describeRegisteredActionHistoryCheckpointAssets(options, request.catalog);
  assert.deepEqual(assets.checkpoint, request.assetCheckpoint);
  if (request.save) {
    const saved = await saveActionHistoryCheckpointAssets(
      {
        ...options,
        localMaxBytes: request.limits.local,
        sharedMaxBytes: request.limits.shared,
        executionMaxBytes: request.limits.executions,
        actionMaxBytes: request.limits.actions,
        assetMaxBytes: request.assetCheckpoint.byteLength,
      },
      request.catalog,
    );
    assert.deepEqual(saved.checkpoint, request.assetCheckpoint);
    assert.equal(saved.registrationChanged, true);
    assert.equal(saved.changed, true);
    console.log("Saved checkpoint assets without captured arrays or image reads");
  }
  console.log("Derived assets from saved checkpoint without captured arrays or image reads");
} finally {
  for (const client of clients) client.close();
}
