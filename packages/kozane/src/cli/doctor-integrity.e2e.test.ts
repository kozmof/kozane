import { writeFileSync, readFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createClient } from "@libsql/client";
import { afterEach, describe, expect, it } from "vitest";
import { DROP_CARD_GUARDS_SQL } from "../test-utils/db.js";
import { contentHash, localClaimIntent } from "../lib/server/local-file-operations.js";
import { directoryEvidence } from "../lib/server/taskspace-directory-operations.js";
import { TASKSPACE_MARKER_FILE, taskspaceMarkerText } from "../lib/taskspace-marker.js";
import { unloggedFixtureSql } from "../test-utils/unlogged-sql-fixture.js";

/**
 * Test `kozane doctor` through the CLI, including SQLite integrity checks and reports of rows
 * beyond workspace limits.
 *
 * Create invalid rows through a raw client to reproduce writes that bypass application
 * validation. Share initialized workspaces where the cases do not interfere, since each
 * initialization runs migrations.
 */

const cliEntry = resolve("packages/kozane/src/cli/index.ts");
const tsxLoader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
const tempRoots: string[] = [];

function runCli(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, ["--import", tsxLoader, cliEntry, ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
  });
  if (args[0] === "init" && result.status === 0) {
    // These fixtures exercise database/layout checks, independent of local servers.
    const path = join(cwd, ".kozane", "config.json");
    const config = JSON.parse(readFileSync(path, "utf8"));
    config.server = { ...config.server, port: 0 };
    writeFileSync(path, JSON.stringify(config));
  }
  return result;
}

/** An initialised workspace, migrated, with its default namespace in place. */
function initWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "kozane-doctor-integrity-e2e-"));
  tempRoots.push(root);
  const init = runCli(root, "init");
  expect(init.status).toBe(0);
  return root;
}

function dbUrlOf(root: string): string {
  return `file:${join(root, ".kozane", "kozane.db")}`;
}

/** Insert invalid fixture rows directly, bypassing application validation. */
async function withRawDb(
  root: string,
  write: (client: ReturnType<typeof createClient>) => Promise<void>,
  corruptShared = false,
) {
  const client = createClient({ url: dbUrlOf(root) });
  try {
    if (corruptShared) await unloggedFixtureSql(client, () => write(client));
    else await write(client);
  } finally {
    client.close();
  }
}

/** Default workspace IDs used to insert fixture rows directly. */
async function defaults(root: string): Promise<{ partitionId: string; layerId: string }> {
  let ids = { partitionId: "", layerId: "" };
  await withRawDb(root, async (client) => {
    const partition = await client.execute("SELECT id FROM partition LIMIT 1");
    const layer = await client.execute("SELECT id FROM layer LIMIT 1");
    ids = {
      partitionId: String(partition.rows[0].id),
      layerId: String(layer.rows[0].id),
    };
  });
  return ids;
}

const INSERT_CARD =
  "INSERT INTO card (id, partition_id, layer_id, content, pos_x, pos_y, z_index, created_at, updated_at) " +
  "VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1)";

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("kozane doctor — integrity and limits", () => {
  it("reports interrupted directory work without retrying it with --fix", async () => {
    const root = initWorkspace();
    mkdirSync(join(root, "pending-directory"));
    const marker = join(root, "pending-directory", TASKSPACE_MARKER_FILE);
    const contents = taskspaceMarkerText("missing", "missing", true);
    writeFileSync(marker, contents);
    const evidence = directoryEvidence(root, "pending-directory", "missing");
    expect(evidence.state).toBe("owned");
    if (evidence.state !== "owned") throw new Error("Expected an owned fixture directory");
    await withRawDb(root, async (client) => {
      await client.execute({
        sql: "INSERT INTO local_file_operation(id,kind,version,taskspace_id,namespace_id,path,path_kind,state,intent,created_at) VALUES('pending-directory','taskspace.directory',1,'missing','missing','pending-directory','workspace_relative','pending',?,1)",
        args: [JSON.stringify({ operation: "remove", before: {}, directory: evidence.identity })],
      });
    });
    for (const args of [[], ["--fix"]]) {
      const result = runCli(root, "doctor", ...args);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("Taskspace directory operations complete");
      expect(result.stdout).toContain("pending-directory (source-present)");
      expect(result.stdout).toContain("inspect with kozane taskspace recover <operationId>");
      expect(result.stdout).toContain("--fix does not retry directory operations");
      expect(readFileSync(marker, "utf8")).toBe(contents);
    }
    await withRawDb(root, async (client) => {
      expect((await client.execute("SELECT state FROM local_file_operation")).rows[0].state).toBe(
        "pending",
      );
    });
  });
  it("reports pending file work without confirming or repeating it with --fix", async () => {
    const root = initWorkspace();
    const file = join(root, "pending-file.txt");
    writeFileSync(file, "");
    await withRawDb(root, async (client) => {
      await client.execute({
        sql: "INSERT INTO local_file_operation(id,kind,version,taskspace_id,namespace_id,path,path_kind,state,intent,created_at) VALUES('pending-file','taskspace.file',1,'absent','absent','pending-file.txt','workspace_relative','pending',?,1)",
        args: [
          JSON.stringify({
            operation: "create-file",
            requestedPath: "pending-file.txt",
            contentHash: contentHash(""),
          }),
        ],
      });
    });
    for (const args of [[], ["--fix"]]) {
      const result = runCli(root, "doctor", ...args);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("Taskspace file operations complete");
      expect(result.stdout).toContain("pending-file (matching-content)");
      expect(result.stdout).toContain("--fix does not retry file operations");
      expect(readFileSync(file, "utf8")).toBe("");
    }
    await withRawDb(root, async (client) => {
      expect((await client.execute("SELECT state FROM local_file_operation")).rows[0].state).toBe(
        "pending",
      );
    });
  });
  it("reports interrupted directory claims without retrying them with --fix", async () => {
    const root = initWorkspace();
    await withRawDb(root, (client) =>
      client
        .execute({
          sql: "INSERT INTO local_file_operation(id,kind,version,taskspace_id,namespace_id,path,path_kind,state,intent,created_at) VALUES('interrupted','taskspace.claim',1,'absent','absent','pending-directory','workspace_relative','pending',?,1)",
          args: [
            localClaimIntent("absent", "absent", {
              adoptExisting: false,
              parentsInside: true,
              ownIfCreated: true,
            }),
          ],
        })
        .then(() => undefined),
    );
    for (const args of [[], ["--fix"]]) {
      const result = runCli(root, "doctor", ...args);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("Local directory claims complete");
      expect(result.stdout).toContain("interrupted (absent)");
      expect(result.stdout).toContain("--fix does not retry claims");
    }
    await withRawDb(root, async (client) => {
      expect((await client.execute("SELECT state FROM local_file_operation")).rows[0].state).toBe(
        "pending",
      );
    });
  });
  it("passes both checks on a workspace kozane itself wrote", () => {
    const root = initWorkspace();
    expect(runCli(root, "card", "add", "ordinary").status).toBe(0);

    const result = runCli(root, "doctor");
    expect(result.stdout).toContain("✓  Database integrity");
    expect(result.stdout).toContain("✓  Rows within workspace limits");
    expect(result.status).toBe(0);
  });

  /**
   * Verify that the foreign-key check finds a dangling reference in a structurally valid
   * database.
   */
  it("reports a row referencing a parent that does not exist", async () => {
    const root = initWorkspace();
    const { layerId } = await defaults(root);

    await withRawDb(
      root,
      async (client) => {
        // Disable foreign-key enforcement explicitly so this connection can insert a dangling
        // reference.
        await client.execute("PRAGMA foreign_keys = OFF");
        await client.execute({
          sql: INSERT_CARD,
          args: ["orphan-card", "no-such-partition", layerId, "stranded", 0],
        });
      },
      true,
    );

    const result = runCli(root, "doctor");
    expect(result.stdout).toContain("✗  Database integrity");
    expect(result.stdout).toContain("referencing a row that does not exist");
    expect(result.stdout).toContain("card");
    expect(result.status).toBe(1);
  });

  /**
   * Verify that diagnostics find rows beyond current limits. Imports accept these rows to
   * allow restores across workspaces with different settings and warn about them separately.
   */
  it("reports a card past ui.contentMax, one off the canvas, and an over-long name", async () => {
    const root = initWorkspace();
    const { partitionId, layerId } = await defaults(root);

    await withRawDb(
      root,
      async (client) => {
        await client.execute("PRAGMA foreign_keys = ON");
        await client.execute({
          sql: INSERT_CARD,
          args: ["over-long", partitionId, layerId, "x".repeat(200_001), 0],
        });
        await client.execute({
          sql: INSERT_CARD,
          args: ["off-board", partitionId, layerId, "somewhere else", 999_999],
        });
        await client.execute({
          sql: "INSERT INTO scope (id, name) VALUES (?, ?)",
          args: ["wide-scope", "n".repeat(300)],
        });
      },
      true,
    );

    const result = runCli(root, "doctor");
    expect(result.stdout).toContain("✗  Rows within workspace limits");
    expect(result.stdout).toContain("1 card over ui.contentMax");
    expect(result.stdout).toContain("1 card off the canvas");
    expect(result.stdout).toContain("1 name over 255 characters");
    expect(result.stdout).toContain("scope wide-scope");
    expect(result.stdout).toContain("editing one will refuse it");
    expect(result.status).toBe(1);

    // Valid references distinguish limit violations from foreign-key failures.
    expect(result.stdout).toContain("✓  Database integrity");
  });

  it("reports a namespace without a default partition or layer", async () => {
    const root = initWorkspace();
    expect(runCli(root, "doctor").stdout).toContain("✓  Namespace defaults present");

    await withRawDb(
      root,
      async (client) => {
        await client.execute("UPDATE layer SET is_default = 0");
      },
      true,
    );

    const result = runCli(root, "doctor");
    expect(result.stdout).toContain("✗  Namespace defaults present");
    expect(result.stdout).toContain("1 namespace without a default layer");
    expect(result.stdout).not.toContain("without a default partition");
    expect(result.status).toBe(1);
  });

  it("reports legacy half-placement and refuses repair under a noncanonical schema", async () => {
    const root = initWorkspace();
    const { partitionId, layerId } = await defaults(root);

    await withRawDb(
      root,
      async (client) => {
        await client.execute({
          sql: INSERT_CARD,
          args: ["half-placed", partitionId, layerId, "halfway", 0],
        });
        // Migration 0019 refuses such a row. A database from before it can still hold one.
        for (const statement of DROP_CARD_GUARDS_SQL) await client.execute(statement);
        await client.execute("UPDATE card SET inventory_slot = 4 WHERE id = 'half-placed'");
      },
      true,
    );

    const before = runCli(root, "doctor");
    expect(before.stdout).toContain("✗  Inventories consistent");
    expect(before.stdout).toContain("1 card with only one of inventory_id and inventory_slot set");
    expect(before.status).toBe(1);

    const repair = runCli(root, "inventory", "repair");
    expect(repair.status).toBe(1);
    expect(repair.stderr).toContain("canonical destination schema");

    expect(runCli(root, "doctor").stdout).toContain(
      "1 card with only one of inventory_id and inventory_slot set",
    );
  });
});
