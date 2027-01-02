import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packageRoot = resolve(import.meta.dirname, "../packages/kozane");
const workspace = mkdtempSync(join(tmpdir(), "kozane-browser-e2e-"));
const port = String(20_000 + Math.floor(Math.random() * 20_000));
const baseUrl = `http://127.0.0.1:${port}`;
let server: ChildProcess | undefined;
let apiKey = "";

function cli(...args: string[]): void {
  const result = spawnSync(process.execPath, [join(packageRoot, "bin", "kozane.js"), ...args], {
    cwd: workspace,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  if (result.status !== 0) {
    throw new Error(
      `kozane ${args.join(" ")} failed\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    );
  }
}

async function waitForServer(): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/health`, {
        headers: { authorization: `Bearer ${apiKey}` },
      });
      if (response.ok) return;
    } catch {
      // The server may still be starting.
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new Error("Kozane browser test server did not start");
}

test.beforeAll(async () => {
  cli("init");
  cli("namespace", "create", "Browser namespace");
  cli("api", "key", "generate");
  apiKey = JSON.parse(readFileSync(join(workspace, ".kozane", "api.json"), "utf8")).apiKey;

  server = spawn(process.execPath, [join(packageRoot, "build", "index.js")], {
    cwd: packageRoot,
    env: {
      ...process.env,
      DATABASE_URL: `file:${join(workspace, ".kozane", "kozane.db")}`,
      KOZANE_WORKSPACE_ROOT: workspace,
      HOST: "127.0.0.1",
      PORT: port,
      // Matches what `kozane open` sets for a loopback binding so SvelteKit's
      // CSRF origin check accepts the login form POST over HTTP.
      ORIGIN: baseUrl,
    },
    stdio: "pipe",
  });
  await waitForServer();
});

test.afterAll(() => {
  if (server && !server.killed) server.kill("SIGTERM");
  rmSync(workspace, { recursive: true, force: true });
});

test("authenticates, hydrates, creates, and persists a card", async ({ page }) => {
  await page.goto(`${baseUrl}/?api_key=${encodeURIComponent(apiKey)}`);
  await expect(page).toHaveURL(`${baseUrl}/`);
  await page.getByRole("link", { name: "Browser namespace" }).click();

  // Not focused on arrival, so the board's single-key shortcuts work straight away.
  const composer = page.getByLabel("Write a card");
  await expect(composer).not.toBeFocused();
  await composer.fill("Created in a real browser");
  await page.getByRole("button", { name: "Create card" }).click();
  const card = page.getByRole("button", { name: "Card: Created in a real browser" });
  await expect(card).toBeVisible();

  // The card appears before the server saves it. Wait for the saved card before reloading.
  await expect(card).toHaveAttribute("data-card-id", /.+/);
  await page.reload();
  await expect(card).toBeVisible();
});

test("redirects an unauthenticated browser to the login page and logs in", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();

  // A browser navigation to a protected page lands on the login form.
  await page.goto(`${baseUrl}/`);
  await expect(page).toHaveURL(`${baseUrl}/login?next=${encodeURIComponent("/")}`);
  await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();

  // A machine-readable request is still rejected with 401, not redirected.
  const apiResponse = await context.request.get(`${baseUrl}/health`, {
    headers: { accept: "application/json" },
  });
  expect(apiResponse.status()).toBe(401);

  // A wrong key surfaces an inline error instead of authenticating.
  await page.getByLabel("API key").fill("wrong-key");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("alert")).toContainText("Invalid API key");

  // Entering the correct key authenticates and returns to the target page.
  await page.getByLabel("API key").fill(apiKey);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(`${baseUrl}/`);
  await expect(page.getByRole("link", { name: "Browser namespace" })).toBeVisible();

  await context.close();
});

test("creates a namespace from the list page and opens it", async ({ page }) => {
  await page.goto(`${baseUrl}/?api_key=${encodeURIComponent(apiKey)}`);

  // A blank name is refused without leaving the page.
  await page.getByRole("button", { name: "Create namespace" }).click();
  await expect(page.getByRole("alert")).toContainText("Namespace name is required");

  await page.getByLabel("New namespace name").fill("Made in the browser");
  await page.getByRole("button", { name: "Create namespace" }).click();

  const created = page.getByRole("link", { name: "Made in the browser" });
  await expect(created).toBeVisible();
  // The input clears so the next namespace can be typed straight away.
  await expect(page.getByLabel("New namespace name")).toHaveValue("");

  // The default partition and layer came with it, so the canvas is usable.
  await created.click();
  await expect(page.getByLabel("Write a card")).toBeVisible();
});

test("edits and moves a card, and keeps both changes after a reload", async ({ page }) => {
  await page.goto(`${baseUrl}/?api_key=${encodeURIComponent(apiKey)}`);
  // An empty board keeps other cards out of the way of the drag.
  await page.getByLabel("New namespace name").fill("Edit and move");
  await page.getByRole("button", { name: "Create namespace" }).click();
  await page.getByRole("link", { name: "Edit and move" }).click();

  await page.getByLabel("Write a card").fill("Before the edit");
  await page.getByRole("button", { name: "Create card" }).click();
  const created = page.getByRole("button", { name: "Card: Before the edit" });
  await expect(created).toHaveAttribute("data-card-id", /.+/);
  const id = await created.getAttribute("data-card-id");
  const card = page.locator(`[data-card-id="${id}"]`);
  const saved = () =>
    page.waitForResponse((response) => response.request().method() === "PATCH" && response.ok());

  await card.dblclick();
  await page.getByLabel("Edit card", { exact: true }).fill("After the edit");
  const edited = saved();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card).toHaveAttribute("aria-label", "Card: After the edit");
  await edited;

  const position = () =>
    card.evaluate((element) => [element.style.left, element.style.top] as const);
  const before = await position();
  const box = (await card.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const moved = saved();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 96, y - 72, { steps: 8 });
  await page.mouse.up();
  await moved;
  const after = await position();
  expect(parseFloat(after[0])).toBeLessThan(parseFloat(before[0]));
  expect(parseFloat(after[1])).toBeLessThan(parseFloat(before[1]));

  await page.reload();
  await expect(card).toHaveAttribute("aria-label", "Card: After the edit");
  expect(await position()).toEqual(after);
});
