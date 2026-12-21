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
  const root = mkdtempSync(join(tmpdir(), "kozane-card-glue-e2e-"));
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
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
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

describe("card glue CLI", () => {
  it("deletes cards in argument order and cleans orphaned glue without changing retained cards", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const ids = ["First", "Second", "Retained"].map((content) =>
      outputId(cli(root, "card", "add", content)),
    );
    cli(root, "card", "glue", ids[0], ids[1]);
    const before = JSON.parse(cli(root, "db", "export"));
    const output = cli(root, "card", "delete", ids[1], ids[0]);
    expect(output).toContain("2 cards deleted.");
    expect([...output.matchAll(/card:\s+(\S+)/g)].map((match) => match[1])).toEqual([
      ids[1],
      ids[0],
    ]);
    const after = JSON.parse(cli(root, "db", "export"));
    expect(after.tables.card).toEqual(
      before.tables.card.filter((card: { content: string }) => card.content === "Retained"),
    );
    expect(after.tables.glue).toEqual([]);
    expect(after.tables.glue_rel).toEqual([]);
  }, 30_000);

  it("glues and individually unglues cards by short ID", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Glue namespace"));
    const first = outputId(cli(root, "card", "add", "First", "--namespace", namespaceId));
    const second = outputId(cli(root, "card", "add", "Second", "--namespace", namespaceId));
    expect(cli(root, "card", "glue", first, second)).toContain("2 cards glued.");
    const glued = JSON.parse(cli(root, "db", "export"));
    expect(glued.tables.glue).toHaveLength(1);
    expect(glued.tables.glue_rel).toHaveLength(2);
    expect(cli(root, "card", "unglue", first)).toContain("1 card unglued.");
    const unglued = JSON.parse(cli(root, "db", "export"));
    expect(unglued.tables.glue).toHaveLength(0);
    expect(unglued.tables.glue_rel).toHaveLength(0);
    const history = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const actions = history
        .prepare(
          "SELECT root_id,kind,input FROM action WHERE kind IN ('glues.create','glues.remove') ORDER BY seq",
        )
        .all();
      expect(actions.map((entry) => entry.kind)).toEqual(["glues.create", "glues.remove"]);
      const firstId = unglued.tables.card.find(
        (card: { content: string }) => card.content === "First",
      ).id;
      expect(JSON.parse(String(actions[1].input)).body.cardIds).toEqual([firstId]);
      for (const entry of actions) {
        expect(
          history
            .prepare("SELECT complete FROM action_effect_set WHERE id=?")
            .get(String(entry.root_id))!.complete,
        ).toBe(1);
        expect(
          history
            .prepare(
              "SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=?",
            )
            .get(String(entry.root_id))!.state,
        ).toBe("retained");
      }
    } finally {
      history.close();
    }
  }, 30_000);

  it("aligns glued cards as a vertical list in argument order", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "List namespace"));
    const first = outputId(
      cli(root, "card", "add", "First", "--namespace", namespaceId, "--x", "96", "--y", "48"),
    );
    const second = outputId(
      cli(root, "card", "add", "Second", "--namespace", namespaceId, "--x", "500", "--y", "400"),
    );
    const third = outputId(
      cli(root, "card", "add", "Third", "--namespace", namespaceId, "--x", "700", "--y", "600"),
    );

    const output = cli(root, "card", "glue", first, second, third, "--align-list");
    expect(output).toContain("layout: vertical list");
    const listed = cli(root, "card", "list", "--namespace", namespaceId);
    const positions = [...listed.matchAll(/\((\d+), (\d+)\)/g)].map((match) => [
      Number(match[1]),
      Number(match[2]),
    ]);
    expect(positions).toEqual([
      [96, 48],
      [96, 144],
      [96, 240],
    ]);
    const history = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const aligned = history
        .prepare("SELECT root_id,input FROM action WHERE kind='cards.updatePositions'")
        .get()!;
      const children = history
        .prepare("SELECT kind FROM action WHERE root_id=? AND parent_id IS NOT NULL ORDER BY seq")
        .all(String(aligned.root_id));
      expect(children.map((entry) => entry.kind)).toEqual([
        "glues.create",
        "cards.updatePositions",
      ]);
      const cards = history.prepare("SELECT id,pos_x,pos_y FROM card ORDER BY id").all();
      expect(JSON.parse(String(aligned.input)).body.positions).toEqual(
        cards.map((card) => ({ cardId: card.id, posX: card.pos_x, posY: card.pos_y })),
      );
      const rootAction = history
        .prepare("SELECT generated FROM action WHERE id=?")
        .get(String(aligned.root_id))!;
      const bindings = Object.values(JSON.parse(String(rootAction.generated))) as {
        type: string;
        value: unknown;
      }[];
      expect(bindings).toHaveLength(3);
      expect(bindings.filter((binding) => binding.type === "child-id")).toHaveLength(2);
      expect(bindings.filter((binding) => binding.type === "entity-id")).toHaveLength(1);
      expect(bindings.filter((binding) => binding.type === "clock")).toEqual([]);
      expect(
        history
          .prepare("SELECT complete FROM action_effect_set WHERE id=?")
          .get(String(aligned.root_id))!.complete,
      ).toBe(1);
    } finally {
      history.close();
    }
  }, 30_000);

  it("adds cards while preserving and merging existing glue groups", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Additive namespace"));
    const ids = ["First", "Second", "Third", "Fourth"].map((content) =>
      outputId(cli(root, "card", "add", content, "--namespace", namespaceId)),
    );
    cli(root, "card", "glue", ids[0], ids[1]);
    cli(root, "card", "glue", ids[2], ids[3]);

    const output = cli(root, "card", "glue", ids[0], ids[2], "--add");
    expect(output).toContain("4 cards glued.");
    expect(output).toContain("mode: additive");

    const exported = JSON.parse(cli(root, "db", "export"));
    expect(exported.tables.glue).toHaveLength(1);
    expect(exported.tables.glue_rel).toHaveLength(4);
    expect(
      new Set(exported.tables.glue_rel.map((rel: { glue_id: string }) => rel.glue_id)).size,
    ).toBe(1);

    const aligned = cli(root, "card", "glue", ids[1], ids[2], "--add", "--align-list");
    expect(aligned).toContain("4 cards glued.");
    expect(aligned).toContain("mode: additive");
    expect(aligned).toContain("layout: vertical list");
    const result = JSON.parse(cli(root, "db", "export"));
    expect(result.tables.glue).toHaveLength(1);
    expect(result.tables.glue_rel).toHaveLength(4);
    expect(new Set(result.tables.card.map((card: { pos_x: number }) => card.pos_x))).toEqual(
      new Set([0]),
    );
    expect(
      result.tables.card
        .map((card: { pos_y: number }) => card.pos_y)
        .sort((a: number, b: number) => a - b),
    ).toEqual([0, 96, 192, 288]);
  }, 30_000);

  it("rejects cards from different namespaces without changing glue data", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const firstNamespace = outputId(cli(root, "namespace", "create", "First namespace"));
    const secondNamespace = outputId(cli(root, "namespace", "create", "Second namespace"));
    const first = outputId(cli(root, "card", "add", "First", "--namespace", firstNamespace));
    const second = outputId(cli(root, "card", "add", "Second", "--namespace", secondNamespace));
    const result = runCli(root, "card", "glue", first, second);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Cards must belong to the same namespace.");
    const beforeDelete = JSON.parse(cli(root, "db", "export"));
    for (const cards of [
      [first, second],
      [first, first],
    ]) {
      const refused = runCli(root, "card", "delete", ...cards);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("Cards must belong to the same namespace.");
    }
    const exported = JSON.parse(cli(root, "db", "export"));
    expect(exported.tables).toEqual(beforeDelete.tables);
    expect(exported.tables.glue).toHaveLength(0);
    expect(exported.tables.glue_rel).toHaveLength(0);
  }, 30_000);
});
