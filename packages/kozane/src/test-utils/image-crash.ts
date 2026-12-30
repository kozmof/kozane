import { tmpdir } from "node:os";
import { beforeEach, beforeAll, expect } from "vitest";
import * as fs from "node:fs/promises";
import { createTestWorkspace } from "./workspace.js";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { brandDb, migrateNodeDatabase } from "../db/tx.js";
import * as schema from "../db/schema.js";
import { createNamespace } from "../db/api/namespace.js";

const worker = resolve("packages/kozane/src/test-utils/image-crash-worker.ts");
const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
export const bytes = '<svg xmlns="http://www.w3.org/2000/svg"/>';
export let root: string;
let template: Buffer;
export const images = () => join(root, ".kozane", "assets", "images");
beforeAll(async () => {
  const directory = await fs.mkdtemp(join(tmpdir(), "kozane-crash-template-"));
  const path = join(directory, "db.sqlite");
  try {
    const client = createClient({ url: "file:" + path });
    try {
      const db = brandDb(drizzle(client, { schema }));
      await migrateNodeDatabase(db, { migrationsFolder: resolve("drizzle") });
      await createNamespace({ db, name: "Crash recovery" });
    } finally {
      client.close();
    }
    template = await fs.readFile(path);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
beforeEach(async () => {
  root = createTestWorkspace("kozane-image-crash-");
  await fs.writeFile(join(root, "db.sqlite"), template, { flag: "wx" });
});

/** Kill only after the worker acknowledges the precise boundary. Never use timing sleeps. */
export async function run(operation: string, stop = "", atBoundary?: () => Promise<void>) {
  await new Promise<void>((resolveRun, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--max-old-space-size=384",
        "--expose-gc",
        "--import",
        loader,
        worker,
        root,
        operation,
        stop,
      ],
      {
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: { ...process.env, KOZANE_MEMORY_MODE: "0" },
      },
    );
    let output = "";
    let reached = false;
    let complete = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Timed out during ${operation} at ${stop}\n${output}`));
    }, 15000);
    child.stdout!.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr!.on("data", (chunk) => {
      output += chunk;
    });
    child.on("message", (message: { boundary?: string; complete?: boolean }) => {
      if (stop && message.boundary === stop) {
        reached = true;
        Promise.resolve()
          .then(atBoundary)
          .then(
            () => child.kill("SIGKILL"),
            (error) => {
              child.kill("SIGKILL");
              reject(error);
            },
          );
      }
      if (message.complete) complete = true;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (stop ? reached && signal === "SIGKILL" : complete && code === 0) resolveRun();
      else
        reject(new Error(`Unexpected ${operation} exit ${code}/${signal} at ${stop}\n${output}`));
    });
  });
}
export async function snapshot() {
  // Every observation opens a new connection to the committed state.
  const client = createClient({ url: `file:${join(root, "db.sqlite")}` });
  try {
    const uploads = (
      await client.execute("SELECT * FROM local_image_upload ORDER BY filename")
    ).rows.map((row) => ({ ...row }));
    const cards = (await client.execute("SELECT id,content FROM card ORDER BY id")).rows.map(
      (row) => ({ ...row }),
    );
    expect((await client.execute("PRAGMA integrity_check")).rows[0].integrity_check).toBe("ok");
    expect((await client.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
    return { uploads, cards };
  } finally {
    client.close();
  }
}
export async function contents(path: string) {
  return fs.readFile(path, "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

export async function identity(path: string) {
  const stat = await fs.lstat(path, { bigint: true });
  return [stat.dev, stat.ino, stat.mtimeNs];
}

export async function capturedState() {
  const client = createClient({ url: `file:${join(root, "db.sqlite")}` });
  try {
    const rows = async (table: string) =>
      (await client.execute(`SELECT * FROM ${table} ORDER BY 1,2`)).rows.map((row) => ({ ...row }));
    return {
      owners: await rows("local_asset_manifest"),
      runs: await rows("action_effect_set"),
      originals: await rows("action"),
      buffers: await rows("kozane_action_capture_context"),
      effectsBuffer: await rows("kozane_action_capture_effect"),
      executions: await rows("action_execution"),
      effects: await rows("action_effect"),
      selection: await rows("action_workspace_selection"),
      context: await rows("action_context"),
      baseline: await rows("action_workspace_baseline"),
      epoch: await rows("action_workspace_enrollment"),
    };
  } finally {
    client.close();
  }
}

export async function initializationState() {
  const connection = createClient({ url: `file:${join(root, "db.sqlite")}`, intMode: "bigint" });
  try {
    const definitions = (
      await connection.execute(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name",
      )
    ).rows.map((row) => ({ ...row }));
    const tables: Record<string, Record<string, unknown>[]> = {};
    for (const definition of definitions.filter((row) => row.type === "table")) {
      const name = String(definition.name).replaceAll('"', '""');
      const result = await connection.execute(`SELECT * FROM "${name}" ORDER BY 1`);
      tables[String(definition.name)] = result.rows.map((row) => ({ ...row }));
    }
    expect((await connection.execute("PRAGMA integrity_check")).rows[0].integrity_check).toBe("ok");
    expect((await connection.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
    return { definitions, tables };
  } finally {
    connection.close();
  }
}
