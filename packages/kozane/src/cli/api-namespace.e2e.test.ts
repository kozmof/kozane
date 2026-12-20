import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";

const cliEntry = resolve("packages/kozane/src/cli/index.ts");
const tsxLoader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
const tempRoots: string[] = [];

function tempWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "kozane-api-namespace-e2e-"));
  tempRoots.push(root);
  return root;
}

function runCli(cwd: string, ...args: string[]): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ["--import", tsxLoader, cliEntry, ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
  });
}

function cli(cwd: string, ...args: string[]): string {
  const result = runCli(cwd, ...args);
  if (result.status !== 0) {
    throw new Error(
      [`kozane ${args.join(" ")} failed (${result.status})`, result.stdout, result.stderr]
        .filter(Boolean)
        .join("\n"),
    );
  }
  return result.stdout;
}

function outputId(output: string): string {
  const match = output.match(/^\s*id\s*:\s*(\S+)/m);
  if (!match) throw new Error(`Command output did not contain an ID:\n${output}`);
  return match[1];
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("API key CLI flow", () => {
  it("generates and refreshes a private API key", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const keyPath = join(root, ".kozane", "api.json");

    expect(runCli(root, "api", "key", "refresh")).toMatchObject({
      status: 1,
      stderr: expect.stringContaining("No API key exists"),
    });

    const generatedOutput = cli(root, "api", "key", "generate");
    const generated = JSON.parse(readFileSync(keyPath, "utf-8"));
    expect(generatedOutput).toContain(generated.apiKey);
    expect(generated.apiKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);

    expect(runCli(root, "api", "key", "generate")).toMatchObject({
      status: 1,
      stderr: expect.stringContaining("An API key already exists"),
    });

    const refreshedOutput = cli(root, "api", "key", "refresh");
    const refreshed = JSON.parse(readFileSync(keyPath, "utf-8"));
    expect(refreshedOutput).toContain(refreshed.apiKey);
    expect(refreshed.apiKey).not.toBe(generated.apiKey);
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
  }, 30_000);
});

describe("namespace, status, and doctor CLI flow", () => {
  it("deletes a namespace while retaining history images, surviving cards and the replacement default", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const initial = JSON.parse(cli(root, "db", "export")).tables;
    const target = initial.namespace.find((row: { is_default: number }) => row.is_default === 1);
    const survivor = outputId(cli(root, "namespace", "create", "Survivor"));
    cli(root, "namespace", "create", "Later");
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>';
    const source = join(root, "source.svg");
    writeFileSync(source, svg);
    const card = outputId(
      cli(root, "card", "add", "--type", "image", source, "--namespace", target.id),
    );
    const filename = cli(root, "card", "show", card).trim().split("/").pop()!;
    cli(root, "card", "add", "Retained", "--namespace", survivor);
    const before = JSON.parse(cli(root, "db", "export")).tables;
    const output = cli(root, "namespace", "delete", target.id);
    expect(output).toContain("Namespace deleted.");
    expect(target.id.replaceAll("-", "").slice(-12).startsWith(outputId(output))).toBe(true);
    const after = JSON.parse(cli(root, "db", "export")).tables;
    const surviving = before.namespace.filter((row: { id: string }) => row.id !== target.id);
    expect(after.namespace.map((row: { id: string }) => row.id).sort()).toEqual(
      surviving.map((row: { id: string }) => row.id).sort(),
    );
    expect(
      after.namespace
        .filter((row: { is_default: number }) => row.is_default === 1)
        .map((row: { id: string }) => row.id),
    ).toEqual([surviving.map((row: { id: string }) => row.id).sort()[0]]);
    expect(after.card).toEqual(
      before.card.filter((row: { content: string }) => row.content === "Retained"),
    );
    expect(
      after.partition.every((row: { namespace_id: string }) => row.namespace_id !== target.id),
    ).toBe(true);
    expect(
      after.layer.every((row: { namespace_id: string }) => row.namespace_id !== target.id),
    ).toBe(true);
    expect(readFileSync(join(root, ".kozane", "assets", "images", filename), "utf8")).toBe(svg);
    expect(
      after.local_asset_manifest.filter(
        (owner: { owner_kind: string; state: string; manifest: string }) =>
          owner.owner_kind === "effect-set" &&
          owner.state === "retained" &&
          JSON.parse(owner.manifest).entries.some(
            (entry: { name: string }) => entry.name === `.kozane/assets/images/${filename}`,
          ),
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(readFileSync(source, "utf8")).toBe(svg);
    const refused = runCli(root, "namespace", "delete", "missing");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("Namespace not found: missing");
    expect(JSON.parse(cli(root, "db", "export")).tables).toEqual(after);
  }, 30_000);

  it("deletes the final namespace while preserving workspace-wide scopes", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const initial = JSON.parse(cli(root, "db", "export")).tables;
    cli(root, "scope", "add", "Global scope");
    expect(cli(root, "namespace", "delete", initial.namespace[0].id)).toContain(
      "Namespace deleted.",
    );
    expect(cli(root, "namespace", "list")).toContain("No namespaces found.");
    const after = JSON.parse(cli(root, "db", "export")).tables;
    expect(after.namespace).toEqual([]);
    expect(after.partition).toEqual([]);
    expect(after.layer).toEqual([]);
    expect(after.scope.map((row: { name: string }) => row.name)).toContain("Global scope");
  }, 30_000);

  it("changes the default namespace and uses it for subsequent card commands", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const created = cli(root, "namespace", "create", "  New default  ");
    const namespaceId = outputId(created);
    expect(created).toContain("  name:   New default  \n");

    expect(cli(root, "namespace", "default", namespaceId)).toContain("Default namespace changed.");
    const namespaces = cli(root, "namespace", "list");
    expect(namespaces).toMatch(/New default\s+\(default\)/);
    expect(namespaces).not.toMatch(/main\s+\(default\)/);

    cli(root, "card", "add", "Implicitly routed");
    expect(cli(root, "card", "list", "--namespace", namespaceId)).toContain("Implicitly routed");

    const history = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const namespace = history.prepare("SELECT id FROM namespace WHERE name='New default'").get()!;
      const creation = history
        .prepare(
          "SELECT root_id FROM action WHERE kind='namespaces.create' AND json_extract(input,'$.body.name')=?",
        )
        .get("  New default  ");
      const selection = history
        .prepare(
          "SELECT root_id FROM action WHERE kind='namespaces.setDefault' AND json_extract(input,'$.args.namespaceId')=?",
        )
        .get(String(namespace.id));
      expect(creation).toBeDefined();
      expect(selection).toBeDefined();
      for (const action of [creation, selection]) {
        const rootId = String(action!.root_id);
        expect(
          history.prepare("SELECT complete FROM action_effect_set WHERE id=?").get(rootId),
        ).toEqual({ complete: 1 });
        expect(
          history
            .prepare(
              "SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=?",
            )
            .get(rootId),
        ).toEqual({ state: "retained" });
      }
    } finally {
      history.close();
    }

    const missing = runCli(root, "namespace", "default", "ffff");
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("Namespace not found: ffff");
  }, 30_000);

  it("creates complete namespaces with duplicate names and preserves the existing default", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const before = JSON.parse(cli(root, "db", "export")).tables;
    const original = before.namespace.find((row: { is_default: number }) => row.is_default === 1);
    cli(root, "namespace", "create", original.name);
    const after = JSON.parse(cli(root, "db", "export")).tables;
    expect(
      after.namespace.filter((row: { name: string }) => row.name === original.name),
    ).toHaveLength(2);
    expect(after.namespace.filter((row: { is_default: number }) => row.is_default === 1)).toEqual([
      original,
    ]);
    const created = after.namespace.find((row: { id: string }) => row.id !== original.id);
    expect(
      after.partition.filter(
        (row: { namespace_id: string; is_default: number }) =>
          row.namespace_id === created.id && row.is_default === 1,
      ),
    ).toHaveLength(1);
    expect(
      after.layer.filter(
        (row: { namespace_id: string; is_default: number; position: number }) =>
          row.namespace_id === created.id && row.is_default === 1 && row.position === 0,
      ),
    ).toHaveLength(1);
    const blank = runCli(root, "namespace", "create", "  ");
    expect(blank.status).toBe(1);
    expect(blank.stderr).toContain("name is required");
    const long = runCli(root, "namespace", "create", "x".repeat(256));
    expect(long.status).toBe(1);
    expect(long.stderr).toContain("name must be 255 characters or fewer");
    expect(JSON.parse(cli(root, "db", "export")).tables).toEqual(after);
  }, 30_000);

  it("reports workspace entity counts and healthy diagnostics", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Counted"));
    const scopeId = outputId(cli(root, "scope", "add", "Counted scope"));
    cli(root, "card", "add", "Counted card", "--namespace", namespaceId);
    cli(
      root,
      "taskspace",
      "create",
      "counted-taskspace",
      "--scope",
      scopeId,
      "--namespace",
      namespaceId,
    );

    const status = cli(root, "status");
    expect(status).toContain("Opening      : stopped");
    expect(status).toContain("Namespaces     : 2");
    expect(status).toContain("Partitions      : 2");
    expect(status).toContain("Cards        : 1");
    expect(status).toContain("Scopes       : 1");
    expect(status).toContain("Taskspaces   : 1");

    const configPath = join(root, ".kozane", "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf-8"));
    config.server.port = 0;
    writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
    const doctor = cli(root, "doctor");
    expect(doctor).toContain("✓  Kozane workspace found");
    expect(doctor).toContain("✓  DB migrations current");
    expect(doctor).toContain("✓  Port 0 available");
  }, 30_000);

  it("fails clearly outside a workspace and for an invalid workspace config", () => {
    const outside = tempWorkspace();
    for (const command of [["status"], ["doctor"], ["namespace", "list"]]) {
      const result = runCli(outside, ...command);
      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toContain("Kozane workspace");
    }

    // Report unreadable configuration as a failed check with guidance to run `doctor config`.
    const root = tempWorkspace();
    cli(root, "init");
    writeFileSync(join(root, ".kozane", "config.json"), "{ invalid json");
    const doctor = runCli(root, "doctor");
    expect(doctor.status).not.toBe(0);
    expect(doctor.stdout).toContain("✗  config.json valid — run kozane doctor config");
  }, 30_000);
});

describe("safe open CLI validation", () => {
  it("rejects unsafe remote binding combinations before starting a server", () => {
    const root = tempWorkspace();
    cli(root, "init");

    const noOptIn = runCli(root, "open", "--host", "0.0.0.0", "--no-open");
    expect(noOptIn.status).toBe(1);
    expect(noOptIn.stderr).toContain("Use --allow-remote");

    const noKey = runCli(root, "open", "--host", "0.0.0.0", "--allow-remote", "--no-open");
    expect(noKey.status).toBe(1);
    expect(noKey.stderr).toContain("--allow-remote requires an API key");

    cli(root, "api", "key", "generate");
    const opensBrowser = runCli(root, "open", "--host", "0.0.0.0", "--allow-remote");
    expect(opensBrowser.status).toBe(1);
    expect(opensBrowser.stderr).toContain("Run with --no-open");
  }, 30_000);
});
