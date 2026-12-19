/** Pause real activated capture only after acknowledging the requested durable boundary. */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sql } from "drizzle-orm";
import {
  composeActionsV3,
  createActionBindings,
  createServiceActionRegistryV3,
  readActionHistoryRoot,
  inspectActionHistoryOrigin,
} from "@kozane/core/actions";
import {
  createDatabaseAdapter,
  createServiceContext,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import {
  captureActionHistoryCheckpoint,
  parseLocalRecoveryIdentity,
  readActiveRecoveryMaterialization,
} from "@kozane/core/recovery";
import { migrations } from "@kozane/core/migrations";
import { parseAssetManifest } from "@kozane/core";
import { brandDb } from "../db/tx.js";
import * as schema from "../db/schema.js";
import { classifyLibsqlFailure } from "../db/internal/classify-failure.js";
import { reserveAssetManifestInTx, releaseAssetManifestInTx } from "../db/api/asset-manifest.js";
import { createActionHistoryImageCapture } from "../lib/server/action-history-image-capture.js";
import { runWithCapturedActionImages } from "../lib/server/captured-action-images.js";
import {
  retainImageManifestInTx,
  verifyRetainedImageManifestInTx,
} from "../lib/server/image-manifest-retention.js";
import { collectUnusedImages, retryImageDeletions } from "../lib/server/image-assets.js";

const [root, operation, stop = ""] = process.argv.slice(2);
const request = JSON.parse(await readFile(join(root, "capture-request.json"), "utf8"));
const identity = parseLocalRecoveryIdentity(request.identity);
const catalog = parseAssetManifest(request.catalog);
const effect = { kind: "effect-set" as const, id: "recovery-crash-set" };
const staging = { kind: "pending-work" as const, id: "recovery-crash-staging" };
const rootId = "recovery-crash-root";
const captureMetadata = {
  id: effect.id,
  source: "origin" as const,
  deviceId: identity.deviceId,
  epochId: identity.epochId,
  hlc: "recovery-crash:0",
  schemaVersion: migrations.at(-1)!.idx,
};
const originFile = join(root, "captured-origin-expectations.json");
const client = createClient({ url: `file:${join(root, "destination.sqlite")}` });
const db = brandDb(drizzle(client, { schema }));
let reached = false;
async function boundary(name: string) {
  if (name !== stop) return;
  reached = true;
  // Keep the transaction reachable through IPC while the parent observes its lock.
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
  if (operation === "capture") {
    const observed = createDatabaseAdapter(new Proxy(db, {}), {
      read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
      write: async (work) => {
        const result = await withTx(db, async (tx) => {
          const value = await work(tx);
          await boundary("before-commit");
          return value;
        });
        await boundary("committed");
        return result;
      },
    });
    const recover = async () => {
      throw Error("Unexpected filesystem action");
    };
    const registry = createServiceActionRegistryV3({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    let childId = 0;
    await runWithCapturedActionImages({
      root,
      effectSetId: effect.id,
      capture: createActionHistoryImageCapture(captureMetadata, catalog),
      commitImages: async (tx, publication) => {
        await reserveAssetManifestInTx(tx, effect, publication.manifest);
        const retained = await retainImageManifestInTx(tx, root, effect);
        await boundary("owner-retained");
        const released = await releaseAssetManifestInTx(tx, staging, "Captured recovery action");
        await boundary("staging-released");
        return [retained.record, released.record];
      },
      execute: (persistence) =>
        composeActionsV3({
          db: observed,
          id: rootId,
          schemaVersion: migrations.at(-1)!.idx,
          registry,
          bindings: createActionBindings({
            mode: "record",
            allocateId: () => `recovery-crash-child-${++childId}`,
            now: () => 1700000000,
          }),
          value: createServiceContext(),
          readers: {},
          operation: async (actions) => {
            for (const [index, entry] of catalog.entries.entries())
              await actions.dispatch([String(index)], "cards.update", {
                args: { namespaceId: "n", cardId: "retained" },
                body: { content: "kozane-image:/api/images/" + entry.name.split("/").pop() },
              });
            await actions.dispatch(["remove"], "cards.remove", {
              args: { namespaceId: "n" },
              body: { cardIds: ["retained"] },
            });
            await boundary("handler-complete");
          },
          ...persistence,
          complete: async (tx, group) => {
            // Retain the trusted finalized request before history publication.
            // This fixture never obtains retry expectations from stored history.
            const bytes = JSON.stringify({
              version: 1,
              capture: captureMetadata,
              invocation: group.invocation,
              generated: group.generated,
            });
            try {
              await writeFile(originFile, bytes, { flag: "wx" });
            } catch (error) {
              if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
                throw error;
              assert.equal(await readFile(originFile, "utf8"), bytes);
            }
            await persistence.complete(tx, group);
            await boundary("capture-complete");
          },
        }),
    });
  } else if (operation === "inspect-origin-absent" || operation === "inspect-origin-recorded") {
    const packet = JSON.parse(await readFile(originFile, "utf8"));
    assert.equal(packet.version, 1);
    assert.deepEqual(Object.keys(packet).sort(), ["capture", "generated", "invocation", "version"]);
    const expected = {
      capture: packet.capture,
      invocation: packet.invocation,
      generated: packet.generated,
    };
    let reads = 0;
    const readOnly = createDatabaseAdapter(new Proxy(db, {}), {
      read: (work) => {
        reads++;
        return withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle));
      },
      write: async () => {
        throw Error("Origin inspection attempted a write");
      },
    });
    const result = await inspectActionHistoryOrigin(readOnly, expected);
    assert.equal(reads, 1);
    assert.equal(result.status, operation === "inspect-origin-absent" ? "absent" : "recorded");
    assert.equal(Object.isFrozen(result), true);
    if (result.status === "recorded") {
      assert.equal(result.origin.id, effect.id);
      assert.equal(result.history.root.id, rootId);
      assert.deepEqual(result.history.root.generated, expected.generated);
      assert.equal(result.history.actions.length, catalog.entries.length + 2);
      assert.equal(result.history.effectSets.length, 1);
      assert.ok(BigInt(result.history.root.seq) > 9007199254740991n);
      assert.ok(result.origin.effects.length > 0);
      for (const conflict of [
        { ...expected, capture: { ...expected.capture, id: "different-set" } },
        { ...expected, capture: { ...expected.capture, hlc: "different" } },
        { ...expected, generated: {} },
        {
          ...expected,
          invocation: { ...expected.invocation, input: { args: {}, body: { children: [] } } },
        },
        { ...expected, invocation: { ...expected.invocation, id: "unused-root" } },
      ])
        await assert.rejects(inspectActionHistoryOrigin(readOnly, conflict));
      assert.equal(reads, 6);
    }
  } else if (operation === "verify") {
    const current = await readActiveRecoveryMaterialization(db, identity);
    const recorded = await readActionHistoryRoot(db, rootId);
    assert.deepEqual(
      current.effectSets.map((set) => set.id),
      ["later", ...(recorded ? [effect.id] : [])],
    );
    assert.equal((await db.values(sql`SELECT 1 FROM action_capture_scope`)).length, 0);
    if (recorded) {
      assert.equal(recorded.effectSets.length, 1);
      await withTx(db, (tx) => verifyRetainedImageManifestInTx(tx, root, effect));
    }
    const next = await captureActionHistoryCheckpoint(
      db,
      { ...identity, checkpointId: "recovery-crash-next" },
      (tx) => readActiveRecoveryMaterialization(tx, identity),
    );
    assert.equal(next.executions.payload.effectSets.length, recorded ? 2 : 1);
    await assert.rejects(db.run(sql`INSERT INTO scope VALUES('uncaptured','Refused')`));
  } else if (operation === "cleanup" || operation === "contending-cleanup") {
    if (operation === "contending-cleanup") await client.execute("PRAGMA busy_timeout=1");
    for (const cleanup of [retryImageDeletions, collectUnusedImages]) {
      if (operation === "cleanup") await cleanup(root, db, Date.now() + 3 * 86400000);
      else {
        let refused = false;
        try {
          await cleanup(root, db, Date.now() + 3 * 86400000);
        } catch (error) {
          if (classifyLibsqlFailure(error).kind !== "transient") throw error;
          refused = true;
        }
        assert.equal(refused, true, `${cleanup.name} must respect the active writer`);
      }
    }
  } else throw Error(`Unknown recovery capture operation ${operation}`);
  if (stop && !reached) throw Error(`Recovery capture never reached ${stop}`);
} finally {
  client.close();
}
process.send!({ complete: true });
process.disconnect!();
