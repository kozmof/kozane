import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { sql } from "drizzle-orm";
import { openDb, type OpenedDb } from "../../db/client.js";
import { migrateNodeDatabase } from "../../db/tx.js";
import { createServiceContext } from "../../db/database.js";
import { create as createNamespace } from "../../services/namespaces.js";
import { readActionWorkspaceEnrollment } from "@kozane/core/actions";
import { fileDbUrl } from "../db-url.js";
import { openServiceDb } from "./service-database.js";
import { recoveryTestTimeouts } from "../../test-utils/recovery-test-timeouts.js";

vi.setConfig({ ...recoveryTestTimeouts, testTimeout: 60_000 });
let root: string, url: string;
let source: OpenedDb;
const bytes = '<svg xmlns="http://www.w3.org/2000/svg"/>';
const loader = createRequire(resolve("package.json")).resolve("tsx");
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-managed-image-crash-"));
  await fs.mkdir(join(root, ".kozane"));
  url = fileDbUrl(join(root, ".kozane", "kozane.db"));
  const raw = await openDb(url);
  try {
    await migrateNodeDatabase(raw.db, { migrationsFolder: resolve("drizzle") });
  } finally {
    raw.close();
  }
  source = await openServiceDb(url);
  await createNamespace(source.db, createServiceContext(), { name: "Production crash" });
});
afterEach(async () => {
  source?.close();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});
const rows = async (query: ReturnType<typeof sql>) =>
  (await source.db.values(query)).map((row) => Array.from(row));
async function run(operation: string, stop = "") {
  await new Promise<void>((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--max-old-space-size=384",
        "--expose-gc",
        "--import",
        loader,
        resolve("packages/kozane/src/test-utils/image-crash-worker.ts"),
        root,
        "managed-" + operation,
        stop,
      ],
      {
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        env: { ...process.env, UV_THREADPOOL_SIZE: "1", TOKIO_WORKER_THREADS: "1" },
      },
    );
    let stderr = "",
      reached = false,
      completed = false;
    child.stderr!.on("data", (value) => {
      stderr += value.toString();
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(Error(`Managed ${operation} did not reach ${stop}: ${stderr}`));
    }, 45_000);
    child.on("message", (message) => {
      const event = message as { boundary?: string; complete?: boolean };
      if (event.boundary === stop && stop) {
        reached = true;
        child.kill("SIGKILL");
      }
      if (event.complete) completed = true;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (stop ? reached && signal === "SIGKILL" : completed && code === 0) done();
      else reject(Error(`Managed ${operation} exited ${code}/${signal}: ${stderr}`));
    });
  });
}

it.each(["reservation-committed", "before-file", "linked", "installed-committed"])(
  "preserves production upload intent and guards after process death at %s",
  async (stop) => {
    const enrollment = await readActionWorkspaceEnrollment(source.db);
    await run("upload", stop);
    const uploads = await rows(
      sql`SELECT filename,state,sha256,byte_length FROM local_image_upload`,
    );
    expect(uploads).toHaveLength(1);
    expect(uploads[0][1]).toBe(stop === "installed-committed" ? "installed" : "pending");
    const before = await rows(sql`SELECT * FROM local_image_upload`);
    await run(stop === "installed-committed" ? "same-day-maintenance" : "maintenance");
    expect(await rows(sql`SELECT * FROM local_image_upload`)).toEqual(before);
    expect(await readActionWorkspaceEnrollment(source.db)).toEqual(enrollment);
    await expect(source.db.run(sql`INSERT INTO namespace VALUES('raw','Raw',0)`)).rejects.toThrow();
    if (stop === "linked" || stop === "installed-committed")
      expect(
        await fs.readFile(join(root, ".kozane", "assets", "images", String(uploads[0][0])), "utf8"),
      ).toBe(bytes);
    else
      await expect(
        fs.lstat(join(root, ".kozane", "assets", "images", String(uploads[0][0]))),
      ).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it.each(["card-before-commit", "card-committed"])(
  "commits card history, image retention and upload completion together across process death at %s",
  async (stop) => {
    await run("upload");
    await run("card", stop);
    const committed = stop === "card-committed";
    expect(await rows(sql`SELECT id FROM card`)).toHaveLength(committed ? 1 : 0);
    expect(await rows(sql`SELECT id FROM action WHERE kind='cards.create'`)).toHaveLength(
      committed ? 1 : 0,
    );
    expect((await rows(sql`SELECT state FROM local_image_upload`))[0][0]).toBe(
      committed ? "completed" : "installed",
    );
    await run(committed ? "maintenance" : "same-day-maintenance");
    if (!committed) await run("card");
    expect(await rows(sql`SELECT id FROM action WHERE kind='cards.create'`)).toHaveLength(1);
    await run("remove");
    await run("maintenance");
    expect(await rows(sql`SELECT id FROM card`)).toEqual([]);
    const [upload] = await rows(sql`SELECT filename FROM local_image_upload`);
    expect(
      await fs.readFile(join(root, ".kozane", "assets", "images", String(upload[0])), "utf8"),
    ).toBe(bytes);
    const manifests = await rows(
      sql`SELECT m.state,m.manifest FROM action a JOIN local_asset_manifest m ON m.owner_kind='effect-set' AND m.owner_id=a.id WHERE a.kind IN ('cards.create','cards.removeOne')`,
    );
    expect(manifests).toHaveLength(2);
    for (const [state, text] of manifests) {
      expect(state).toBe("retained");
      expect(JSON.parse(String(text)).entries[0].name).toBe(`.kozane/assets/images/${upload[0]}`);
    }
  },
);
