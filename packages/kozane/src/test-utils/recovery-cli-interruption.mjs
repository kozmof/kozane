/** Pause the real CLI after history commits, during the next protected image read. */
import fs from "node:fs";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { syncBuiltinESMExports } from "node:module";
import { createClient } from "@libsql/client";
const root = process.env.KOZANE_RECOVERY_CLI_TEST_ROOT;
if (!root) throw Error("Missing recovery CLI test root");
const openFile = fs.promises.open;
let paused = false;
fs.promises.open = async (...args) => {
  const handle = await openFile(...args);
  if (String(args[0]).startsWith(join(root, ".kozane/assets/images") + sep)) {
    const read = handle.read.bind(handle);
    handle.read = async (...readArgs) => {
      const result = await Reflect.apply(read, handle, readArgs);
      if (!paused && result.bytesRead) {
        const client = createClient({ url: pathToFileURL(join(root, ".kozane/kozane.db")).href });
        let history, bookkeeping;
        try {
          history = (await client.execute("SELECT 1 FROM action LIMIT 1")).rows.length;
          bookkeeping = (
            await client.execute("SELECT 1 FROM recovery_materialization_installation LIMIT 1")
          ).rows.length;
        } finally {
          client.close();
        }
        if (history && !bookkeeping) {
          paused = true;
          await new Promise((resume) => {
            process.on("message", (message) => {
              if (message === "resume") resume(undefined);
            });
            if (!process.send) throw Error("Recovery CLI interruption requires IPC");
            process.send({ boundary: "history-committed" });
          });
        }
      }
      return result;
    };
  }
  return handle;
};
syncBuiltinESMExports();
