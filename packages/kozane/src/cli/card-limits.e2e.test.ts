import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { CONTENT_MAX } from "../lib/constants.js";
import { DatabaseSync } from "node:sqlite";

/** Verify that CLI card writes enforce the same text limit and workspace bounds as HTTP writes. */

const cliEntry = resolve("packages/kozane/src/cli/index.ts");
const tsxLoader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
const tempRoots: string[] = [];

function tempWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "kozane-card-limits-e2e-"));
  tempRoots.push(root);
  return root;
}

function run(cwd: string, args: string[], input?: string): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ["--import", tsxLoader, cliEntry, ...args], {
    cwd,
    encoding: "utf-8",
    ...(input !== undefined && { input }),
    env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
  });
}

function cli(cwd: string, ...args: string[]): string {
  const result = run(cwd, args);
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

function configureUi(root: string, overrides: Record<string, unknown>): void {
  const path = join(root, ".kozane", "config.json");
  const config = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
  const ui = (config.ui ?? {}) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...config, ui: { ...ui, ...overrides } }));
}

function configureCanvas(root: string, canvasWidth: number, canvasHeight: number): void {
  configureUi(root, { canvasWidth, canvasHeight });
}

/** Cards as printed by `card list`, with ID, partition, coordinates, and text. */
function listedPositions(root: string): { posX: number; posY: number }[] {
  return cli(root, "card", "list")
    .split("\n")
    .flatMap((line) => {
      const match = line.match(/\((-?\d+), (-?\d+)\)/);
      return match ? [{ posX: Number(match[1]), posY: Number(match[2]) }] : [];
    });
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * Use a configured limit small enough to pass card text as a command-line argument. The
 * built-in `CONTENT_MAX` exceeds the platform's single-argument limit. `constants.test.ts`
 * checks the default, and the stdin-based `card squash` test exercises it without that
 * restriction.
 */
const ARGV_SAFE_MAX = 20_000;

describe("card add", () => {
  it("accepts text at the limit", () => {
    const root = tempWorkspace();
    cli(root, "init");
    configureUi(root, { contentMax: ARGV_SAFE_MAX });
    const content = "x".repeat(ARGV_SAFE_MAX);
    expect(cli(root, "card", "add", content)).toContain("Card added.");
    const database = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const child = database
        .prepare("SELECT root_id,input FROM action WHERE kind='cards.create'")
        .get()!;
      const input = JSON.parse(String(child.input));
      expect(input.body.content).toBe(content);
      const card = database.prepare("SELECT id,created_at,updated_at FROM card").get()!;
      const rootAction = database
        .prepare("SELECT generated FROM action WHERE id=?")
        .get(String(child.root_id))!;
      const bindings = Object.values(JSON.parse(String(rootAction.generated))) as {
        type: string;
        value: unknown;
      }[];
      expect(bindings).toHaveLength(3);
      expect(bindings.find((binding) => binding.type === "entity-id")!.value).toBe(card.id);
      expect(bindings.find((binding) => binding.type === "clock")!.value).toBe(card.created_at);
      expect(card.updated_at).toBe(card.created_at);
      expect(
        database
          .prepare("SELECT complete FROM action_effect_set WHERE id=?")
          .get(String(child.root_id))!.complete,
      ).toBe(1);
    } finally {
      database.close();
    }
  });

  it("refuses text past the limit, in the same words the API uses", () => {
    const root = tempWorkspace();
    cli(root, "init");
    configureUi(root, { contentMax: ARGV_SAFE_MAX });
    const result = run(root, ["card", "add", "x".repeat(ARGV_SAFE_MAX + 1)]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`content must be a string under ${ARGV_SAFE_MAX} characters`);
    expect(cli(root, "card", "list")).toContain("No cards found.");
  });

  it("trims text and refuses blank text, as the API does", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const id = outputId(cli(root, "card", "add", "  Padded  "));
    expect(cli(root, "card", "show", id)).toMatch(/^Padded$/m);

    const blank = run(root, ["card", "add", "   "]);
    expect(blank.status).not.toBe(0);
    expect(blank.stderr).toContain("content must not be empty");

    const blankEdit = run(root, ["card", "edit", id, "  "]);
    expect(blankEdit.status).not.toBe(0);
    expect(blankEdit.stderr).toContain("content must not be empty");

    cli(root, "card", "edit", id, "  Edited  ");
    expect(cli(root, "card", "show", id)).toMatch(/^Edited$/m);
    // Allow extra time on CI for seven separate CLI process startups.
  }, 20_000);

  // The same text must fail under the lower configured limit and succeed under the higher one.
  it("accepts text a lower ui.contentMax would refuse once it is raised", () => {
    const root = tempWorkspace();
    cli(root, "init");
    configureUi(root, { contentMax: 5_000 });
    const refused = run(root, ["card", "add", "x".repeat(8_000)]);
    expect(refused.status).not.toBe(0);

    configureUi(root, { contentMax: 10_000 });
    expect(cli(root, "card", "add", "x".repeat(8_000))).toContain("Card added.");
  });

  it("refuses text the built-in default would accept once ui.contentMax is lowered", () => {
    const root = tempWorkspace();
    cli(root, "init");
    configureUi(root, { contentMax: 280 });
    const result = run(root, ["card", "add", "x".repeat(281)]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("content must be a string under 280 characters");
    expect(cli(root, "card", "list")).toContain("No cards found.");
  });

  it("holds --x and --y inside the workspace's board", () => {
    const root = tempWorkspace();
    cli(root, "init");
    configureCanvas(root, 900, 700);
    cli(root, "card", "add", "--x", "999999", "--y", "999999", "far away");
    expect(listedPositions(root)).toEqual([{ posX: 900, posY: 700 }]);
  });

  it("pulls a negative position back to the origin", () => {
    const root = tempWorkspace();
    cli(root, "init");
    cli(root, "card", "add", "--x", "-500", "--y", "-500", "behind the board");
    expect(listedPositions(root)).toEqual([{ posX: 0, posY: 0 }]);
  });

  it("leaves a position already on the board alone", () => {
    const root = tempWorkspace();
    cli(root, "init");
    configureCanvas(root, 900, 700);
    cli(root, "card", "add", "--x", "120", "--y", "340", "on the board");
    expect(listedPositions(root)).toEqual([{ posX: 120, posY: 340 }]);
  });
});

describe("card squash", () => {
  it("refuses when one segment is past the limit, naming which", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const result = run(root, ["card", "squash"], `short. ${"x".repeat(CONTENT_MAX + 1)}. tail`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Card 2 of 3");
    expect(result.stderr).toContain(`content must be a string under ${CONTENT_MAX} characters`);
    // Refused before anything was written, so the workspace is as it was.
    expect(cli(root, "card", "list")).toContain("No cards found.");
  });

  it("holds each segment to the workspace's own ui.contentMax", () => {
    const root = tempWorkspace();
    cli(root, "init");
    configureUi(root, { contentMax: 280 });
    const result = run(root, ["card", "squash"], `short. ${"x".repeat(281)}. tail`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Card 2 of 3");
    expect(result.stderr).toContain("content must be a string under 280 characters");
    expect(cli(root, "card", "list")).toContain("No cards found.");
  });

  it("lays out against the workspace's board rather than the built-in default", () => {
    const root = tempWorkspace();
    cli(root, "init");
    // Narrow enough to hold a single 280px column, so every card wraps to its own row.
    configureCanvas(root, 400, 4000);
    cli(root, "card", "squash", "one. two. three");

    const positions = listedPositions(root);
    expect(positions).toHaveLength(3);
    expect(positions.every(({ posX }) => posX <= 400)).toBe(true);
    expect(new Set(positions.map(({ posY }) => posY)).size).toBe(3);
  });

  // A single column wraps nothing, so the rows run straight down past the foot of the
  // shortest board the config allows. They are clamped back onto it rather than stored
  // somewhere the viewport cannot scroll to.
  it("keeps every card inside the board when the rows run past its foot", () => {
    const root = tempWorkspace();
    cli(root, "init");
    configureCanvas(root, 400, 400);
    cli(root, "card", "squash", "one. two. three. four. five");

    const positions = listedPositions(root);
    expect(positions).toHaveLength(5);
    expect(positions.every(({ posX, posY }) => posX <= 400 && posY <= 400)).toBe(true);
    // Keep the spacing of rows that fit. Clamp only rows beyond the edge.
    expect(positions.map(({ posY }) => posY).sort((a, b) => a - b)).toEqual([
      0, 160, 320, 400, 400,
    ]);
  });

  it("still adds every segment of a piped file", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const result = run(root, ["card", "squash"], "one. two. three. four");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('4 cards added to inventory "Squash 1".');
    const database = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const child = database
        .prepare("SELECT root_id,contract_ver,input FROM action WHERE kind='cards.createBatch'")
        .get()!;
      expect(child.contract_ver).toBe(1);
      const input = JSON.parse(String(child.input));
      const cards = database
        .prepare(
          "SELECT id,content,partition_id,layer_id,created_at,updated_at FROM card ORDER BY inventory_slot",
        )
        .all();
      expect(input.body.contents).toEqual(cards.map((card) => card.content));
      expect(cards).toHaveLength(4);
      expect(
        cards.every(
          (card) =>
            card.partition_id === input.body.partitionId && card.layer_id === input.body.layerId,
        ),
      ).toBe(true);
      const rootAction = database
        .prepare("SELECT generated FROM action WHERE id=?")
        .get(String(child.root_id))!;
      const bindings = Object.values(JSON.parse(String(rootAction.generated))) as {
        type: string;
        value: unknown;
      }[];
      expect(bindings).toHaveLength(7);
      const clock = bindings.find((binding) => binding.type === "clock")!.value;
      expect(cards.every((card) => card.created_at === clock && card.updated_at === clock)).toBe(
        true,
      );
      const inventory = database.prepare("SELECT id FROM inventory").get()!;
      expect(
        bindings.filter((binding) => binding.type === "entity-id").map((binding) => binding.value),
      ).toEqual(expect.arrayContaining([inventory.id, ...cards.map((card) => card.id)]));
      expect(
        database
          .prepare("SELECT complete FROM action_effect_set WHERE id=?")
          .get(String(child.root_id))!.complete,
      ).toBe(1);
      expect(
        database
          .prepare(
            "SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=?",
          )
          .get(String(child.root_id))!.state,
      ).toBe("retained");
    } finally {
      database.close();
    }
  });
});

describe("card move", () => {
  it("moves a card by short ID to the requested position", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const cardId = outputId(cli(root, "card", "add", "moving card"));

    const output = cli(root, "card", "move", cardId, "--x", "120", "--y", "340");

    expect(output).toContain("Card moved.");
    expect(output).toContain("position: (120, 340)");
    expect(listedPositions(root)).toEqual([{ posX: 120, posY: 340 }]);
  });

  it("holds a moved card inside the workspace's configured board", () => {
    const root = tempWorkspace();
    cli(root, "init");
    configureCanvas(root, 900, 700);
    const cardId = outputId(cli(root, "card", "add", "bounded card"));

    cli(root, "card", "move", cardId, "--x", "999999", "--y", "-500");

    expect(listedPositions(root)).toEqual([{ posX: 900, posY: 0 }]);
  });

  it("moves each axis relative to its current position", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const cardId = outputId(cli(root, "card", "add", "relative card", "--x", "120", "--y", "340"));

    const output = cli(root, "card", "move", cardId, "--x", "current+100", "--y", "current-20");

    expect(output).toContain("position: (220, 320)");
    expect(listedPositions(root)).toEqual([{ posX: 220, posY: 320 }]);
    const history = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const card = history.prepare("SELECT id FROM card WHERE content='relative card'").get()!;
      const move = history
        .prepare("SELECT root_id,input FROM action WHERE kind='cards.updatePositions'")
        .get()!;
      expect(JSON.parse(String(move.input)).body).toEqual({
        positions: [{ cardId: card.id, posX: 220, posY: 320 }],
      });
      const generated = history
        .prepare("SELECT generated FROM action WHERE id=?")
        .get(String(move.root_id))!;
      expect(Object.values(JSON.parse(String(generated.generated)))).toEqual([
        { type: "child-id", value: expect.any(String) },
      ]);
      expect(
        history
          .prepare("SELECT complete FROM action_effect_set WHERE id=?")
          .get(String(move.root_id)),
      ).toEqual({ complete: 1 });
      expect(
        history
          .prepare(
            "SELECT state FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=?",
          )
          .get(String(move.root_id)),
      ).toEqual({ state: "retained" });
    } finally {
      history.close();
    }
  }, 30_000);

  it("moves only the specified axis", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const cardId = outputId(cli(root, "card", "add", "one-axis card", "--x", "120", "--y", "340"));

    cli(root, "card", "move", cardId, "--x", "current+10");
    expect(listedPositions(root)).toEqual([{ posX: 130, posY: 340 }]);

    cli(root, "card", "move", cardId, "--y", "200");
    expect(listedPositions(root)).toEqual([{ posX: 130, posY: 200 }]);
  }, 20_000);

  it("requires at least one axis", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const cardId = outputId(cli(root, "card", "add", "stationary card"));

    const result = run(root, ["card", "move", cardId]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("card move requires --x or --y.");
    expect(listedPositions(root)).toEqual([{ posX: 0, posY: 0 }]);
  });

  it("rejects malformed relative positions", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const cardId = outputId(cli(root, "card", "add", "stationary card"));

    const result = run(root, ["card", "move", cardId, "--x", "current*2", "--y", "current+20"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Must be an integer or relative position");
    expect(listedPositions(root)).toEqual([{ posX: 0, posY: 0 }]);
  });
});

describe("card add --type image", () => {
  it("retains an installed upload pin and bytes when card creation fails", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const source = join(root, "drawing.svg");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    writeFileSync(source, svg);
    const result = run(root, ["card", "add", "--type", "image", source, "--namespace", "missing"]);
    expect(result.status).toBe(1);
    const database = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const row = database.prepare("SELECT * FROM local_image_upload").get()!;
      expect(row.state).toBe("installed");
      expect(database.prepare("SELECT count(*) AS n FROM card").get()!.n).toBe(0);
      expect(
        readFileSync(join(root, ".kozane", "assets", "images", String(row.filename)), "utf8"),
      ).toBe(svg);
      expect(readFileSync(source, "utf8")).toBe(svg);
    } finally {
      database.close();
    }
  });
  it("copies an image into workspace assets and creates a card reference", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const source = join(root, "drawing.SVG");
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"><rect width="80" height="40"/></svg>';
    writeFileSync(source, svg);
    const id = outputId(
      cli(root, "card", "add", "--type", "image", source, "--x", "120", "--y", "80"),
    );
    const content = cli(root, "card", "show", id).trim();
    expect(content).toMatch(/^kozane-image:\/api\/images\/[a-f0-9-]{36}\.svg$/);
    const name = content.split("/").pop()!;
    expect(readFileSync(join(root, ".kozane", "assets", "images", name), "utf8")).toBe(svg);
    expect(readFileSync(source, "utf8")).toBe(svg);
    const database = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      expect(
        database.prepare("SELECT state FROM local_image_upload WHERE filename=?").get(name)!.state,
      ).toBe("completed");
      const child = database
        .prepare("SELECT root_id,input FROM action WHERE kind='cards.create'")
        .get()!;
      expect(JSON.parse(String(child.input)).body.content).toBe(content);
      const owner = database
        .prepare(
          "SELECT state,manifest FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=?",
        )
        .get(String(child.root_id))!;
      expect(owner.state).toBe("retained");
      expect(
        JSON.parse(String(owner.manifest)).entries.map((entry: { name: string }) => entry.name),
      ).toEqual([`.kozane/assets/images/${name}`]);
    } finally {
      database.close();
    }
    expect(cli(root, "card", "delete", id)).toContain("deleted");
    expect(readFileSync(join(root, ".kozane", "assets", "images", name), "utf8")).toBe(svg);
    const history = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const owners = history
        .prepare(
          "SELECT manifest FROM local_asset_manifest WHERE owner_kind='effect-set' AND state='retained'",
        )
        .all();
      expect(
        owners.filter((owner) =>
          JSON.parse(String(owner.manifest)).entries.some(
            (entry: { name: string }) => entry.name === `.kozane/assets/images/${name}`,
          ),
        ),
      ).toHaveLength(2);
    } finally {
      history.close();
    }
    expect(readFileSync(source, "utf8")).toBe(svg);
  });

  it("rejects unsupported and empty files", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const unsupported = join(root, "image.gif");
    writeFileSync(unsupported, "GIF89a");
    expect(run(root, ["card", "add", "--type", "image", unsupported]).status).not.toBe(0);
    expect(run(root, ["card", "add", "hello", "--type", "video"]).status).not.toBe(0);
    const empty = join(root, "empty.png");
    writeFileSync(empty, "");
    expect(run(root, ["card", "add", "--type", "image", empty]).status).not.toBe(0);
  });
});
