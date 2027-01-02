import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createClient } from "@libsql/client";
import { afterEach, expect, it } from "vitest";
import { taskspaceMarkerText } from "../lib/taskspace-marker.js";
import { capturedFixtureSql } from "../test-utils/captured-sql-fixture.js";

const cliEntry = resolve("packages/kozane/src/cli/index.ts");
const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
const roots: string[] = [];
const taskspaceId = "12345678-1234-4234-8234-123456789abc";
function run(root: string, ...args: string[]) {
  return spawnSync(process.execPath, ["--import", loader, cliEntry, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 30000,
  });
}
async function workspace() {
  const root = mkdtempSync(join(tmpdir(), "kozane-cli-attach-"));
  roots.push(root);
  expect(run(root, "init").status).toBe(0);
  const client = createClient({ url: `file:${join(root, ".kozane", "kozane.db")}` });
  const namespaceId = String((await client.execute("SELECT id FROM namespace LIMIT 1")).rows[0].id);
  capturedFixtureSql(join(root, ".kozane", "kozane.db"), [
    {
      sql: "INSERT INTO taskspace(id,namespace_id,name,created_at,updated_at) VALUES(?,?,?,123,456)",
      args: [taskspaceId, namespaceId, "Shared taskspace"],
    },
  ]);
  return { root, client, namespaceId };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("attaches an unmarked user directory to a shared short ID without changing shared data", async () => {
  const { root, client, namespaceId } = await workspace();
  try {
    mkdirSync(join(root, "notes"));
    writeFileSync(join(root, "notes", "user.txt"), "Keep this");
    const shared = (await client.execute("SELECT * FROM taskspace")).rows;
    const attached = run(
      root,
      "taskspace",
      "attach",
      "1234567",
      "--dir",
      "notes",
      "--namespace",
      namespaceId,
    );
    expect(attached.status, attached.stderr).toBe(0);
    expect(attached.stdout).toContain("Attached 1234567 to notes (workspace_relative)");
    expect((await client.execute("SELECT * FROM taskspace")).rows).toEqual(shared);
    expect(
      (await client.execute("SELECT taskspace_id,path,path_kind FROM taskspace_local")).rows,
    ).toEqual([{ taskspace_id: taskspaceId, path: "notes", path_kind: "workspace_relative" }]);
    expect((await client.execute("SELECT kind,state FROM local_file_operation")).rows).toEqual([
      { kind: "taskspace.claim", state: "confirmed" },
    ]);
    expect(readFileSync(join(root, "notes", ".taskspace.json"), "utf8")).toBe(
      taskspaceMarkerText(taskspaceId, namespaceId, false),
    );
    expect(readFileSync(join(root, "notes", "user.txt"), "utf8")).toBe("Keep this");
    const repeated = run(root, "taskspace", "attach", taskspaceId, "--dir", "different");
    expect(repeated.status).toBe(1);
    expect(repeated.stderr).toContain("already has a directory attachment");
    expect((await client.execute("SELECT * FROM local_file_operation")).rows).toHaveLength(1);
  } finally {
    client.close();
  }
}, 30000);

it("recovers interrupted attachment of a new external directory without recreating it", async () => {
  const { root, client } = await workspace();
  const external = mkdtempSync(join(tmpdir(), "kozane-cli-attach-external-"));
  roots.push(external);
  const target = join(external, "notes");
  try {
    capturedFixtureSql(join(root, ".kozane", "kozane.db"), [
      "UPDATE taskspace SET created_at=9007199254740993,updated_at=9007199254740995",
    ]);
    const sharedQuery =
      "SELECT id,namespace_id,scope_id,name,CAST(created_at AS TEXT) AS created_at,CAST(updated_at AS TEXT) AS updated_at FROM taskspace";
    const shared = (await client.execute(sharedQuery)).rows;
    await client.execute(
      "CREATE TRIGGER interrupt_claim AFTER UPDATE ON local_file_operation WHEN NEW.state='confirmed' AND OLD.state='pending' BEGIN UPDATE taskspace_local SET path='different'; END",
    );
    const attached = run(root, "taskspace", "attach", taskspaceId, "--dir", target);
    expect(attached.status).toBe(1);
    expect(attached.stderr).toContain("needs recovery");
    const operation = (await client.execute("SELECT * FROM local_file_operation")).rows[0];
    expect(operation).toMatchObject({ state: "pending", path: target, path_kind: "absolute" });
    expect(attached.stderr).toContain(String(operation.id));
    expect((await client.execute("SELECT * FROM taskspace_local")).rows).toEqual([]);
    const marker = readFileSync(join(target, ".taskspace.json"));
    await client.execute("DROP TRIGGER interrupt_claim");
    const preview = run(root, "taskspace", "recover", String(operation.id));
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain("Rerun with --apply");
    expect((await client.execute("SELECT state FROM local_file_operation")).rows[0].state).toBe(
      "pending",
    );
    const applied = run(root, "taskspace", "recover", String(operation.id), "--apply");
    expect(applied.status, applied.stderr).toBe(0);
    expect(applied.stdout).toContain("attachment confirmed");
    expect((await client.execute("SELECT path,path_kind FROM taskspace_local")).rows).toEqual([
      { path: target, path_kind: "absolute" },
    ]);
    expect((await client.execute(sharedQuery)).rows).toEqual(shared);
    expect(readFileSync(join(target, ".taskspace.json"))).toEqual(marker);
    expect(JSON.parse(marker.toString("utf8"))).not.toHaveProperty("ownsDirectory");
  } finally {
    client.close();
  }
}, 30000);

it("requires an explicit directory and a matching namespaced identity before recording intent", async () => {
  const { root, client } = await workspace();
  try {
    const missing = run(root, "taskspace", "attach", taskspaceId);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("required option '--dir <path>'");
    const mismatch = run(
      root,
      "taskspace",
      "attach",
      taskspaceId,
      "--dir",
      "notes",
      "--namespace",
      "missing",
    );
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toContain("Namespace");
    capturedFixtureSql(join(root, ".kozane", "kozane.db"), [
      "UPDATE taskspace SET namespace_id=NULL",
    ]);
    const unplaced = run(root, "taskspace", "attach", taskspaceId, "--dir", "notes");
    expect(unplaced.status).toBe(1);
    expect(unplaced.stderr).toContain("must belong to a namespace");
    expect((await client.execute("SELECT * FROM local_file_operation")).rows).toEqual([]);
    expect((await client.execute("SELECT * FROM taskspace_local")).rows).toEqual([]);
  } finally {
    client.close();
  }
}, 30000);

it("creates and attaches taskspaces through a symlink, and records the real directory", async () => {
  const { root, client } = await workspace();
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "kozane-cli-outside-")));
  roots.push(outside);
  try {
    symlinkSync(outside, join(root, "link"));
    const created = run(root, "taskspace", "create", "Linked", "--no-scope", "--dir", "link/new");
    expect(created.status, created.stderr).toBe(0);
    const attached = run(root, "taskspace", "attach", taskspaceId, "--dir", "link");
    expect(attached.status, attached.stderr).toBe(0);
    const { rows } = await client.execute(
      "SELECT path,path_kind FROM taskspace_local ORDER BY length(path)",
    );
    expect(rows).toMatchObject([
      { path: outside, path_kind: "absolute" },
      { path: join(outside, "new"), path_kind: "absolute" },
    ]);
    const states = await client.execute("SELECT state FROM local_file_operation");
    expect(states.rows).toMatchObject([{ state: "confirmed" }, { state: "confirmed" }]);
  } finally {
    client.close();
  }
});

it("scans taskspaces behind symlinks at their real directories", async () => {
  const { root, client } = await workspace();
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "kozane-cli-outside-")));
  roots.push(outside);
  const stored = async () =>
    (await client.execute("SELECT taskspace_id,path,path_kind FROM taskspace_local ORDER BY path"))
      .rows;
  try {
    // One link leaves the workspace. The other sorts after the real folder, so the walk ends on it.
    symlinkSync(outside, join(root, "link"));
    mkdirSync(join(root, "notes"));
    symlinkSync(join(root, "notes"), join(root, "z-link"));
    const created = run(root, "taskspace", "create", "Linked", "--no-scope", "--dir", "link");
    expect(created.status, created.stderr).toBe(0);
    const attached = run(root, "taskspace", "attach", taskspaceId, "--dir", "notes");
    expect(attached.status, attached.stderr).toBe(0);
    const before = await stored();
    expect(before).toMatchObject([
      { path: outside, path_kind: "absolute" },
      { path: "notes", path_kind: "workspace_relative" },
    ]);

    const scan = run(root, "taskspace", "scan");
    expect(scan.status, scan.stderr).toBe(0);
    expect(scan.stdout).toContain("Nothing to apply");
    expect(scan.stdout).not.toContain("moved");
    expect(run(root, "taskspace", "scan", "--apply").stdout).toContain("0 updated");
    expect(await stored()).toEqual(before);

    // An orphan found through the link is reattached at the directory the link leads to.
    const marker = join(outside, ".taskspace.json");
    const orphan = { ...JSON.parse(readFileSync(marker, "utf8")), taskspaceId: "orphan-taskspace" };
    writeFileSync(marker, JSON.stringify(orphan));
    const reattached = run(root, "taskspace", "scan", "--apply", "--reattach");
    expect(reattached.status, reattached.stderr).toBe(0);
    expect(reattached.stdout).toContain("→ reattached");
    expect(await stored()).toContainEqual(
      expect.objectContaining({
        taskspace_id: "orphan-taskspace",
        path: outside,
        path_kind: "absolute",
      }),
    );
  } finally {
    client.close();
  }
}, 30000);
