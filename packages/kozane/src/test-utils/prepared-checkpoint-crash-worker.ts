/** Acknowledge real file publication boundaries before the parent terminates preparation. */
import fs from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { applyMigrations } from "@kozane/core/migrations";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { brandDb } from "../db/tx.js";
import * as schema from "../db/schema.js";

const [requestFile, stop] = process.argv.slice(2);
const request = JSON.parse(await fs.promises.readFile(requestFile, "utf8"));
const area = join(request.root, ".kozane", "recovery", "checkpoints");
const temporary = join(area, `.pending-${request.checkpoints.local.sha256}.json`);
const published = join(area, `${request.checkpoints.local.sha256}.json`);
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
const openFile = fs.promises.open;
const link = fs.promises.link;
fs.promises.open = async (...args: Parameters<typeof openFile>) => {
  const handle = await openFile(...args);
  const path = String(args[0]);
  if (path === temporary && typeof args[1] === "number" && args[1] & fs.constants.O_WRONLY) {
    await boundary("temporary-created");
    const writeFile = handle.writeFile.bind(handle);
    handle.writeFile = async (...writeArgs) => {
      await writeFile(...writeArgs);
      await boundary("temporary-written");
    };
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      await sync();
      await boundary("temporary-synced");
    };
  }
  if (path === area) {
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      await sync();
      if (fs.existsSync(published) && !fs.existsSync(temporary)) await boundary("local-published");
    };
  }
  return handle;
};
fs.promises.link = async (...args: Parameters<typeof link>) => {
  await link(...args);
  if (String(args[1]) === published) await boundary("linked");
};
syncBuiltinESMExports();
const { saveUnregisteredActionHistoryCheckpointPayloads } =
  await import("../lib/server/action-history-checkpoint-payloads.js");
const clients: ReturnType<typeof createClient>[] = [];
function open(url: string) {
  const client = createClient({ url });
  clients.push(client);
  return brandDb(drizzle(client, { schema }));
}
try {
  const source = open(request.url);
  const db = createDatabaseAdapter(new Proxy(source, {}), {
    read: (work) => withReadTx(source, (tx) => work(tx as unknown as DatabaseHandle)),
    write: async (work) => {
      const result = await withTx(source, async (tx) => {
        const value = await work(tx);
        await boundary("before-commit");
        return value;
      });
      await boundary("committed");
      return result;
    },
  });
  await saveUnregisteredActionHistoryCheckpointPayloads({
    db,
    root: request.root,
    expected: request.expected,
    limits: request.limits,
    checkpoints: request.checkpoints,
    input: request.input,
    createValidationDatabase: async () => {
      const validation = open(
        `file:${join(request.root, `crash-validation-${clients.length}.sqlite`)}`,
      );
      await applyMigrations(validation);
      return validation;
    },
  });
  throw Error(`Preparation never reached ${stop}`);
} finally {
  for (const client of clients) client.close();
}
