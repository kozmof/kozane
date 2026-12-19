/** Native crash probe. The parent kills the process at an acknowledged transaction boundary. */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import {
  stageActionWorkspaceInitialization,
  runActionWorkspaceMigrationBatch,
  prepareActionWorkspaceBaseline,
  activateActionWorkspaceBaseline,
  type ActionWorkspaceTransition,
  type ActionWorkspaceInitialization,
} from "@kozane/core/recovery";
import { openDb } from "../db/client.js";
import { migrateNodeDatabase } from "../db/tx.js";
import { fileDbUrl } from "../lib/db-url.js";

const plan = JSON.parse(await readFile(process.argv[2], "utf8")) as {
  root: string;
  phase: "stage" | "batch" | "reservation" | "prepare" | "activate";
  side: "before" | "after";
  initialization?: ActionWorkspaceInitialization;
  request?: ActionWorkspaceTransition;
};
const source = await openDb(fileDbUrl(join(plan.root, ".kozane", "kozane.db")));
let writes = 0;
const pauseAt = plan.phase === "prepare" ? 2 : 1;
process.on("message", () => {});
async function pause() {
  await new Promise<void>((resolve, reject) =>
    process.send!({ paused: true, phase: plan.phase, side: plan.side }, (error) =>
      error ? reject(error) : resolve(),
    ),
  );
  await new Promise<never>(() => {});
}
const db = createDatabaseAdapter(new Proxy(source.db, {}) as unknown as DatabaseHandle, {
  read: (operation) => withReadTx(source.db, (tx) => operation(tx as unknown as DatabaseHandle)),
  write: async (operation) => {
    const number = ++writes;
    const result = await withTx(source.db, async (tx) => {
      const value = await operation(tx as unknown as DatabaseHandle);
      if (number === pauseAt && plan.side === "before") await pause();
      return value;
    });
    if (number === pauseAt && plan.side === "after") await pause();
    return result;
  },
});
async function validation() {
  const handle = await openDb(fileDbUrl(join(plan.root, "validation-" + randomUUID() + ".sqlite")));
  await migrateNodeDatabase(handle.db, { migrationsFolder: resolve("drizzle") });
  return handle.db;
}
if (plan.phase === "stage") await stageActionWorkspaceInitialization(db, plan.initialization!);
else if (plan.phase === "batch")
  await runActionWorkspaceMigrationBatch(db, plan.request!, 0, async (tx) => {
    await tx.run(sql`UPDATE namespace SET name='Candidate baseline'`);
  });
else if (plan.phase === "activate") await activateActionWorkspaceBaseline(db, plan.request!);
else await prepareActionWorkspaceBaseline(db, plan.request!, validation);
throw Error("Crash probe completed without reaching its requested boundary");
