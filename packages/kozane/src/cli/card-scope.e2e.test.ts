import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { removeServerState, writeServerState } from "../lib/server/runtime-state.js";

const cliEntry = resolve("packages/kozane/src/cli/index.ts");
const tsxLoader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
const tempRoots: string[] = [];

function tempWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "kozane-card-scope-e2e-"));
  tempRoots.push(root);
  return root;
}

function cli(cwd: string, ...args: string[]): string {
  const result = spawnSync(process.execPath, ["--import", tsxLoader, cliEntry, ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, TMPDIR: tmpdir() },
  });
  if (result.status !== 0) {
    throw new Error(
      [`kozane ${args.join(" ")} failed (${result.status})`, result.stdout, result.stderr]
        .filter(Boolean)
        .join("\n"),
    );
  }
  return result.stdout;
}

function cliWithInput(cwd: string, input: string, ...args: string[]): string {
  const result = spawnSync(process.execPath, ["--import", tsxLoader, cliEntry, ...args], {
    cwd,
    encoding: "utf-8",
    input,
    env: { ...process.env, TMPDIR: tmpdir() },
  });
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

describe("scoped card taskspace CLI flow", () => {
  it("routes scope commands to the active memory server database", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const sessionDb = join(root, ".kozane", "session.db");
    copyFileSync(join(root, ".kozane", "kozane.db"), sessionDb);
    const session = { memory: true, databaseUrl: `file:${sessionDb}` };
    writeServerState(root, process.pid, session);

    const scopeId = outputId(cli(root, "scope", "add", "Session scope"));
    expect(cli(root, "scope", "list")).toContain("Session scope");

    removeServerState(root);
    expect(cli(root, "scope", "list")).not.toContain("Session scope");

    writeServerState(root, process.pid, session);
    cli(root, "scope", "delete", scopeId);
    expect(cli(root, "scope", "list")).not.toContain("Session scope");
  }, 30_000);

  it("reads squash content from standard input", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Piped namespace"));

    const output = cliWithInput(
      root,
      "Piped first. パイプ二番目。",
      "card",
      "squash",
      "--namespace",
      namespaceId,
    );

    expect(output).toContain('2 cards added to inventory "Squash 1".');
    const listed = cli(root, "card", "list", "--namespace", namespaceId);
    expect(listed).toContain("Piped first");
    expect(listed).toContain("パイプ二番目");
    expect(
      cli(
        root,
        "card",
        "squash",
        "Next batch.|Last batch.",
        "--pattern",
        "\\|",
        "--namespace",
        namespaceId,
      ),
    ).toContain('2 cards added to inventory "Squash 2".');
  }, 30_000);

  it("squashes English and Japanese sentences into individual cards", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Squash namespace"));
    const scopeId = outputId(cli(root, "scope", "add", "Squash scope"));

    const output = cli(
      root,
      "card",
      "squash",
      "First thought. 第二の考え。  Third thought..",
      "--namespace",
      namespaceId,
      "--scope",
      scopeId,
    );

    expect(output).toContain('3 cards added to inventory "Squash 1".');
    const listed = cli(root, "card", "list", "--namespace", namespaceId);
    expect(listed).toContain("First thought");
    expect(listed).toContain("第二の考え");
    expect(listed).toContain("Third thought");

    const database = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const rows = database
        .prepare(
          "SELECT id, content, inventory_slot, created_at, updated_at FROM card ORDER BY inventory_slot",
        )
        .all();
      expect(rows.map(({ content }) => content)).toEqual([
        "First thought",
        "第二の考え",
        "Third thought..",
      ]);
      expect(rows.map(({ inventory_slot }) => inventory_slot)).toEqual([0, 1, 2]);
      expect(
        new Set(rows.flatMap(({ created_at, updated_at }) => [created_at, updated_at])).size,
      ).toBe(1);
      for (const { id } of rows)
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      database.close();
    }

    cli(root, "taskspace", "create", "squashed", "--scope", scopeId, "--namespace", namespaceId);
    const scoped = cli(join(root, "taskspaces", "Squash-namespace", "squashed"), "card", "list");
    expect(scoped).toContain("First thought");
    expect(scoped).toContain("第二の考え");
    expect(scoped).toContain("Third thought");
  }, 30_000);

  it("creates a scope, adds scoped cards, and lists them from the taskspace directory", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "E2E namespace"));
    const scopeId = outputId(cli(root, "scope", "add", "E2E scope"));

    cli(root, "card", "add", "First scoped card", "--namespace", namespaceId, "--scope", scopeId);
    cli(root, "card", "add", "Second scoped card", "--namespace", namespaceId, "--scope", scopeId);
    cli(root, "card", "add", "Unscoped card", "--namespace", namespaceId);

    cli(
      root,
      "taskspace",
      "create",
      "scope-taskspace",
      "--scope",
      scopeId,
      "--namespace",
      namespaceId,
    );

    const taskspaceDir = join(root, "taskspaces", "E2E-namespace", "scope-taskspace");
    expect(existsSync(join(taskspaceDir, ".taskspace.json"))).toBe(true);
    expect(existsSync(join(taskspaceDir, "cards.md"))).toBe(false);

    const listed = cli(taskspaceDir, "card", "list");
    expect(listed).toContain("First scoped card");
    expect(listed).toContain("Second scoped card");
    expect(listed).not.toContain("Unscoped card");
  }, 30_000);

  it("shows card content by its listed short ID", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Show namespace"));
    const content = "A small observation\nkeeps its line break.";
    const cardId = outputId(cli(root, "card", "add", content, "--namespace", namespaceId));

    expect(cli(root, "card", "show", cardId)).toBe(content + "\n");
    expect(() => cli(root, "card", "show", "ffff")).toThrow("Card not found: ffff");
  }, 30_000);

  it("lists cards by distance from a specified card", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Distance namespace"));
    const originId = outputId(
      cli(root, "card", "add", "Origin", "--namespace", namespaceId, "--x", "10", "--y", "10"),
    );
    cli(root, "card", "add", "Far", "--namespace", namespaceId, "--x", "16", "--y", "18");
    cli(root, "card", "add", "Near", "--namespace", namespaceId, "--x", "13", "--y", "14");

    const lines = cli(root, "card", "nearest", originId).trim().split("\n");
    expect(lines.map((line) => line.match(/(Origin|Near|Far)$/)?.[1])).toEqual([
      "Origin",
      "Near",
      "Far",
    ]);
    expect(lines[0]).toContain("0.00");
    expect(lines[1]).toContain("5.00");
    expect(lines[2]).toContain("10.00");
    expect(() => cli(root, "card", "nearest", "ffff")).toThrow("Card not found: ffff");
  }, 30_000);
});
