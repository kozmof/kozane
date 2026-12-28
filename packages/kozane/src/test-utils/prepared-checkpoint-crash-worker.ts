/** Acknowledge preparation and registration boundaries before the parent terminates the process. */
import fs from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sql } from "drizzle-orm";
import { createNativeValidationDatabaseFactory } from "./native-validation-factory.js";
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
const {
  saveUnregisteredActionHistoryCheckpointPayloads,
  registerPreparedActionHistoryCheckpointPayloads,
} = await import("../lib/server/action-history-checkpoint-payloads.js");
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
  const registering = request.operation === "register";
  const db = createDatabaseAdapter(new Proxy(source, {}), {
    read: (work) => withReadTx(source, (tx) => work(tx as unknown as DatabaseHandle)),
    write: async (work) => {
      let registeringCommit = false;
      const result = await withTx(source, async (tx) => {
        const value = await work(tx);
        if (registering) {
          registeringCommit =
            (await tx.values(sql`SELECT 1 FROM local_recovery_actions`)).length > 0;
          if (registeringCommit) await boundary("registration-before-commit");
        } else await boundary("before-commit");
        return value;
      });
      if (registeringCommit) await boundary("registration-committed");
      else if (!registering) await boundary("committed");
      return result;
    },
  });
  const options = {
    db,
    root: request.root,
    expected: request.expected,
    limits: request.limits,
    checkpoints: request.checkpoints,
    createValidationDatabase: async () => {
      const opened = await openValidation();
      validations.push(opened);
      return opened.db;
    },
  };
  if (registering) await registerPreparedActionHistoryCheckpointPayloads(options);
  else await saveUnregisteredActionHistoryCheckpointPayloads({ ...options, input: request.input });
  throw Error(`Checkpoint work never reached ${stop}`);
} finally {
  for (const opened of validations) opened.close();
  for (const client of clients) client.close();
}
