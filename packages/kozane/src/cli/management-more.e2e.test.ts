import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";

const cliEntry = resolve("packages/kozane/src/cli/index.ts");
const tsxLoader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
const tempRoots: string[] = [];

function tempWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "kozane-management-more-e2e-"));
  tempRoots.push(root);
  return root;
}

function runCli(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, ["--import", tsxLoader, cliEntry, ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
  });
}

function cli(cwd: string, ...args: string[]): string {
  const result = runCli(cwd, ...args);
  if (result.status !== 0)
    throw new Error(
      [`kozane ${args.join(" ")} failed (${result.status})`, result.stdout, result.stderr]
        .filter(Boolean)
        .join("\n"),
    );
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

describe("additional card lifecycle commands", () => {
  it("creates distinct destination partitions and layers for a namespace move", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const source = outputId(cli(root, "namespace", "create", "Source"));
    const target = outputId(cli(root, "namespace", "create", "Target"));
    const alpha = outputId(cli(root, "partition", "add", "Alpha", "--namespace", source));
    const beta = outputId(cli(root, "partition", "add", "Beta", "--namespace", source));
    cli(root, "layer", "add", "Draft", "--namespace", source);
    cli(root, "layer", "add", "Review", "--namespace", source);
    const first = outputId(
      cli(
        root,
        "card",
        "add",
        "First",
        "--namespace",
        source,
        "--partition",
        alpha,
        "--layer",
        "Draft",
      ),
    );
    const second = outputId(
      cli(
        root,
        "card",
        "add",
        "Second",
        "--namespace",
        source,
        "--partition",
        beta,
        "--layer",
        "Review",
      ),
    );
    expect(cli(root, "card", "namespace", target, first, second)).toContain(
      "2 cards moved to namespace.",
    );
    const tables = JSON.parse(cli(root, "db", "export")).tables;
    const destination = tables.namespace.find((row: { name: string }) => row.name === "Target").id;
    const partitions = tables.partition.filter(
      (row: { namespace_id: string }) => row.namespace_id === destination,
    );
    const layers = tables.layer.filter(
      (row: { namespace_id: string }) => row.namespace_id === destination,
    );
    expect(partitions.map((row: { name: string }) => row.name).sort()).toEqual([
      "Alpha",
      "Beta",
      "General",
    ]);
    expect(layers.map((row: { name: string }) => row.name).sort()).toEqual([
      "Base",
      "Draft",
      "Review",
    ]);
    for (const [content, partition, layer] of [
      ["First", "Alpha", "Draft"],
      ["Second", "Beta", "Review"],
    ]) {
      expect(tables.card.find((row: { content: string }) => row.content === content)).toMatchObject(
        {
          partition_id: partitions.find((row: { name: string }) => row.name === partition).id,
          layer_id: layers.find((row: { name: string }) => row.name === layer).id,
        },
      );
    }
    const refused = runCli(root, "card", "namespace", target, first);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("Target namespace must differ from source");
    expect(JSON.parse(cli(root, "db", "export")).tables).toEqual(tables);
    const history = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const actions = history
        .prepare("SELECT root_id,contract_ver,input FROM action WHERE kind='cards.move'")
        .all();
      expect(actions).toHaveLength(1);
      const move = actions[0],
        input = JSON.parse(String(move.input));
      expect(move.contract_ver).toBe(1);
      expect(input.args.namespaceId).toBe(
        tables.namespace.find((row: { name: string }) => row.name === "Source").id,
      );
      expect(input.body).toEqual({
        targetNamespaceId: destination,
        cardIds: ["First", "Second"].map(
          (name) => tables.card.find((row: { content: string }) => row.content === name).id,
        ),
      });
      const rootAction = history
        .prepare("SELECT generated FROM action WHERE id=?")
        .get(String(move.root_id))!;
      const bindings = Object.values(JSON.parse(String(rootAction.generated))) as {
        type: string;
        value: unknown;
      }[];
      expect(bindings).toHaveLength(5);
      expect(bindings.filter((binding) => binding.type === "clock")).toEqual([]);
      expect(
        bindings.filter((binding) => binding.type === "entity-id").map((binding) => binding.value),
      ).toEqual(
        expect.arrayContaining([
          ...partitions
            .filter((row: { name: string }) => row.name !== "General")
            .map((row: { id: string }) => row.id),
          ...layers
            .filter((row: { name: string }) => row.name !== "Base")
            .map((row: { id: string }) => row.id),
        ]),
      );
      expect(
        history
          .prepare("SELECT complete FROM action_effect_set WHERE id=?")
          .get(String(move.root_id))!.complete,
      ).toBe(1);
      expect(
        history
          .prepare(
            "SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=?",
          )
          .get(String(move.root_id))!.state,
      ).toBe("retained");
    } finally {
      history.close();
    }
  }, 30_000);

  it("reassigns a partition batch and refuses mixed namespaces without changing rows", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const source = outputId(cli(root, "namespace", "create", "Source"));
    const other = outputId(cli(root, "namespace", "create", "Other"));
    const target = outputId(cli(root, "partition", "add", "Archive", "--namespace", source));
    const first = outputId(cli(root, "card", "add", "First", "--namespace", source));
    const second = outputId(cli(root, "card", "add", "Second", "--namespace", source));
    const foreign = outputId(cli(root, "card", "add", "Foreign", "--namespace", other));
    const before = JSON.parse(cli(root, "db", "export")).tables;
    const refused = runCli(root, "card", "partition", target, first, foreign);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("Cards must belong to the same namespace.");
    expect(JSON.parse(cli(root, "db", "export")).tables).toEqual(before);
    expect(cli(root, "card", "partition", target, first, second)).toContain(
      "2 cards moved to partition.",
    );
    const tables = JSON.parse(cli(root, "db", "export")).tables;
    const partition = tables.partition.find((row: { name: string }) => row.name === "Archive");
    expect(
      tables.card.filter((row: { partition_id: string }) => row.partition_id === partition.id),
    ).toHaveLength(2);
    expect(tables.card.find((row: { content: string }) => row.content === "Foreign")).toMatchObject(
      before.card.find((row: { content: string }) => row.content === "Foreign"),
    );
    const history = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const actions = history
        .prepare("SELECT root_id,input FROM action WHERE kind='cards.setPartition'")
        .all();
      expect(actions).toHaveLength(1);
      const assigned = actions[0];
      const input = JSON.parse(String(assigned.input));
      expect(input.body.partitionId).toBe(partition.id);
      expect(input.body.cardIds).toEqual(
        before.card
          .filter((row: { content: string }) => row.content === "First" || row.content === "Second")
          .map((row: { id: string }) => row.id),
      );
      expect(
        history
          .prepare("SELECT complete FROM action_effect_set WHERE id=?")
          .get(String(assigned.root_id)),
      ).toEqual({ complete: 1 });
      expect(
        history
          .prepare(
            "SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=?",
          )
          .get(String(assigned.root_id)),
      ).toEqual({ state: "retained" });
    } finally {
      history.close();
    }
  }, 30000);

  it("edits, re-partitions, moves between namespaces, and deletes cards by short ID", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const source = outputId(cli(root, "namespace", "create", "Source"));
    const target = outputId(cli(root, "namespace", "create", "Target"));
    const ideas = outputId(cli(root, "partition", "add", "Ideas", "--namespace", source));
    const cardId = outputId(cli(root, "card", "add", "Draft", "--namespace", source));

    expect(cli(root, "card", "edit", cardId, "Revised")).toContain("Card updated.");
    expect(cli(root, "card", "show", cardId)).toBe("Revised\n");

    expect(cli(root, "card", "partition", ideas, cardId)).toContain("moved to partition");
    expect(cli(root, "card", "list", "--namespace", source)).toContain("Ideas");

    expect(cli(root, "card", "namespace", target, cardId)).toContain("moved to namespace");
    expect(cli(root, "card", "list", "--namespace", source)).not.toContain("Revised");
    expect(cli(root, "card", "list", "--namespace", target)).toContain("Ideas");

    expect(cli(root, "card", "delete", cardId)).toContain("1 card deleted.");
    expect(cli(root, "card", "list", "--namespace", target)).not.toContain("Revised");
  }, 30_000);
});

describe("partition commands", () => {
  it("lists, adds, and safely deletes a non-default partition", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespace = outputId(cli(root, "namespace", "create", "Partitions"));
    const partition = outputId(
      cli(root, "partition", "add", "Temporary", "--namespace", namespace),
    );
    const duplicate = runCli(root, "partition", "add", "Temporary", "--namespace", namespace);
    expect(duplicate.status).toBe(1);
    expect(duplicate.stderr).toContain('A partition named "Temporary" already exists');
    const card = outputId(
      cli(root, "card", "add", "Bundled card", "--namespace", namespace, "--partition", partition),
    );

    expect(cli(root, "partition", "list", "--namespace", namespace)).toContain("Temporary");
    expect(cli(root, "partition", "delete", partition, "--namespace", namespace)).toContain(
      "Partition deleted.",
    );
    const listed = cli(root, "card", "list", "--namespace", namespace);
    expect(listed).toContain("General");
    expect(listed).toContain("Bundled card");
    expect(() => cli(root, "card", "show", card)).not.toThrow();
  }, 30_000);
});

describe("scope membership commands", () => {
  it("normalizes new scope names and retains creation errors without changing rows", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const added = cli(root, "scope", "add", "  Review  ");
    expect(added).toContain("Scope added.\n");
    expect(added).toContain("  name: Review\n");
    expect(cli(root, "scope", "list")).toMatch(/Review\s+\(unused\)/);
    const before = JSON.parse(cli(root, "db", "export")).tables;
    for (const [name, message] of [
      ["  Review  ", 'A scope named "Review" already exists'],
      ["  ", "Scope name cannot be empty."],
      ["x".repeat(256), "name must be 255 characters or fewer"],
    ]) {
      const refused = runCli(root, "scope", "add", name);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(message);
    }
    expect(JSON.parse(cli(root, "db", "export")).tables).toEqual(before);
  }, 30_000);

  it("adds and removes cards from a scope", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespace = outputId(cli(root, "namespace", "create", "Scoped"));
    const scope = outputId(cli(root, "scope", "add", "Review"));
    const card = outputId(cli(root, "card", "add", "Review me", "--namespace", namespace));

    expect(cli(root, "scope", "add-cards", scope, card, "--namespace", namespace)).toContain(
      "added to scope",
    );
    let exported = JSON.parse(cli(root, "db", "export"));
    expect(exported.tables.scope_rel).toHaveLength(1);

    expect(cli(root, "scope", "remove-cards", scope, card, "--namespace", namespace)).toContain(
      "removed from scope",
    );
    exported = JSON.parse(cli(root, "db", "export"));
    expect(exported.tables.scope_rel).toHaveLength(0);
  }, 30_000);
});

describe("warp commands", () => {
  it("adds, lists, and deletes warps by short ID", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespace = outputId(cli(root, "namespace", "create", "Warps"));
    const warp = outputId(
      cli(root, "warp", "add", "--namespace", namespace, "--x", "120", "--y", "340"),
    );
    const second = outputId(
      cli(root, "warp", "add", "--namespace", namespace, "--x", "560", "--y", "780"),
    );

    const listed = cli(root, "warp", "list", "--namespace", namespace);
    expect(listed.trim().split("\n")).toEqual([
      `${warp}  1  (120, 340)`,
      `${second}  2  (560, 780)`,
    ]);
    expect(cli(root, "warp", "delete", warp, "--namespace", namespace)).toContain("Warp deleted.");
    expect(cli(root, "warp", "list", "--namespace", namespace).trim()).toBe(
      `${second}  1  (560, 780)`,
    );
    cli(root, "warp", "delete", second, "--namespace", namespace);
    expect(cli(root, "warp", "list", "--namespace", namespace)).toContain("No warps found.");
  }, 30_000);
});
