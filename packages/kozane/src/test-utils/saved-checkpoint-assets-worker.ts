/** Derive image metadata in a fresh process using saved checkpoint files and trusted expectations. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createNativeValidationDatabaseFactory } from "./native-validation-factory.js";
import { brandDb } from "../db/tx.js";
import * as schema from "../db/schema.js";
const [requestFile, stop = ""] = process.argv.slice(2);
const request = JSON.parse(await fs.promises.readFile(requestFile, "utf8"));
const area = join(request.root, ".kozane/recovery/asset-manifests");
const temporary = join(area, `.pending-${request.assetCheckpoint.sha256}.json`);
const published = join(area, `${request.assetCheckpoint.sha256}.json`);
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
const openFile = fs.promises.open,
  link = fs.promises.link;
fs.promises.open = async (...args: Parameters<typeof openFile>) => {
  const handle = await openFile(...args);
  const path = String(args[0]);
  if (path === join(request.root, request.catalog.entries[0].name)) {
    const read = handle.read.bind(handle);
    handle.read = (async (...readArgs: Parameters<typeof read>) => {
      const result = await read(...readArgs);
      await boundary("image-read");
      return result;
    }) as typeof handle.read;
  }
  if (path === temporary && typeof args[1] === "number" && args[1] & fs.constants.O_WRONLY) {
    await boundary("manifest-temporary-created");
    const writeFile = handle.writeFile.bind(handle);
    handle.writeFile = async (...writeArgs) => {
      await writeFile(...writeArgs);
      await boundary("manifest-temporary-written");
    };
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      await sync();
      await boundary("manifest-temporary-synced");
    };
  }
  if (path === area) {
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      await sync();
      if (fs.existsSync(published) && !fs.existsSync(temporary))
        await boundary("manifest-published");
    };
  }
  return handle;
};
fs.promises.link = async (...args: Parameters<typeof link>) => {
  await link(...args);
  if (String(args[1]) === published) await boundary("manifest-linked");
};
syncBuiltinESMExports();
const {
  describeRegisteredActionHistoryCheckpointAssets,
  saveActionHistoryCheckpointAssets,
  reserveActionHistoryCheckpointAssets,
  retainActionHistoryCheckpointAssets,
} = await import("../lib/server/action-history-checkpoint-assets.js");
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
  const source = open(request.url);
  const observed = createDatabaseAdapter(new Proxy(source, {}), {
    read: (work) => withReadTx(source, (tx) => work(tx as unknown as DatabaseHandle)),
    write: async (work) => {
      let phase = "";
      const result = await withTx(source, async (tx) => {
        const value = await work(tx);
        if (value && typeof value === "object" && "checkpoint" in value && "changed" in value) {
          phase = "path" in value ? "manifest" : "asset-registration";
          await boundary(`${phase}-before-commit`);
        } else if (value && typeof value === "object" && "state" in value && "owner" in value) {
          phase = value.state === "retained" ? "retention" : "reservation";
          await boundary(`${phase}-before-commit`);
        }
        return value;
      });
      if (phase) await boundary(`${phase}-committed`);
      return result;
    },
  });
  const options = {
    db: observed,
    root: request.root,
    expected: request.expected,
    limits: request.limits,
    createValidationDatabase: async () => {
      const opened = await openValidation();
      validations.push(opened);
      return opened.db;
    },
  };
  const assets = await describeRegisteredActionHistoryCheckpointAssets(options, request.catalog);
  assert.deepEqual(assets.checkpoint, request.assetCheckpoint);
  if (request.save) {
    const saveOptions = {
      ...options,
      localMaxBytes: request.limits.local,
      sharedMaxBytes: request.limits.shared,
      executionMaxBytes: request.limits.executions,
      actionMaxBytes: request.limits.actions,
      assetMaxBytes: request.assetCheckpoint.byteLength,
    };
    let saved: Awaited<ReturnType<typeof saveActionHistoryCheckpointAssets>>;
    if (request.retain) {
      const completed = await retainActionHistoryCheckpointAssets(saveOptions, request.catalog);
      saved = completed.saved;
      assert.equal(completed.reservation.state, request.expectReservationState ?? "pending");
      if (request.expectReservationChanged !== undefined)
        assert.equal(completed.reservation.changed, request.expectReservationChanged);
      assert.equal(completed.retention.state, "retained");
      if (request.expectRetentionChanged !== undefined)
        assert.equal(completed.retention.changed, request.expectRetentionChanged);
      assert.deepEqual(completed.retention.manifest, assets.payload.manifest);
      console.log("Retained checkpoint images from saved sources without captured arrays");
    } else if (request.reserve) {
      const completed = await reserveActionHistoryCheckpointAssets(saveOptions, request.catalog);
      saved = completed.saved;
      assert.equal(completed.reservation.state, "pending");
      console.log("Reserved checkpoint images without captured arrays or image reads");
    } else saved = await saveActionHistoryCheckpointAssets(saveOptions, request.catalog);
    assert.deepEqual(saved.checkpoint, request.assetCheckpoint);
    assert.equal(saved.registrationChanged, request.expectRegistrationChanged ?? true);
    assert.equal(saved.changed, request.expectFileChanged ?? true);
    if (!request.retain)
      console.log("Saved checkpoint assets without captured arrays or image reads");
  }
  if (!request.retain)
    console.log("Derived assets from saved checkpoint without captured arrays or image reads");
  if (stop) throw Error(`Asset workflow never reached ${stop}`);
} finally {
  for (const opened of validations) opened.close();
  for (const client of clients) client.close();
}
