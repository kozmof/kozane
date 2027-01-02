/**
 * Time complete board requests through the built server, without a network port.
 *
 * Run `pnpm build`, then:
 * node --expose-gc scripts/benchmark-operation-latency.mjs --actions=121,1000 --output=tmp/latency.json
 *
 * Options
 * --package    Built kozane package to measure. Defaults to packages/kozane.
 * --actions    Prior action counts, separated by commas. Defaults to 121.
 * --samples    Timed samples for each request. Defaults to 20.
 * --workspace  Copy this workspace instead of creating one. The source is never written.
 * --seeds      Directory that keeps prepared workspaces for later runs.
 * --directory  Parent of the temporary workspaces. Defaults to tmp, on the project disk.
 * --output     Write the raw samples as JSON.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const names = [
  "package",
  "actions",
  "samples",
  "workspace",
  "seeds",
  "directory",
  "output",
  "child",
];
const options = new Map(
  process.argv.slice(2).map((arg) => {
    const [, name, value] = /^--([a-z]+)=(.+)$/.exec(arg) ?? [];
    assert.ok(names.includes(name), `Invalid option ${arg}`);
    return [name, value];
  }),
);
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageRoot = resolve(options.get("package") ?? join(repository, "packages/kozane"));
const samples = Number(options.get("samples") ?? 20);
assert.ok(Number.isSafeInteger(samples) && samples > 0, "Samples must be a positive integer");
const databasePath = (workspace) => join(workspace, ".kozane", "kozane.db");

/** Copy a closed workspace without its running-server reservation. */
function copyWorkspace(source, target) {
  cpSync(source, target, {
    recursive: true,
    filter: (path) => basename(path) !== "server.json",
  });
}
async function query(workspace, statement) {
  const { createClient } = createRequire(join(packageRoot, "package.json"))("@libsql/client");
  const client = createClient({ url: `file:${databasePath(workspace)}` });
  try {
    return (await client.execute(statement)).rows;
  } finally {
    client.close();
  }
}
/** Root actions only. A database without action history reports zero. */
async function actionCount(workspace) {
  const tables = await query(
    workspace,
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='action'",
  );
  if (!tables.length) return 0;
  return Number((await query(workspace, "SELECT count(*) AS n FROM action WHERE id=root_id"))[0].n);
}

/** Serve one workspace from this process. SvelteKit reads the workspace from the environment. */
async function serve(workspace) {
  process.env.KOZANE_WORKSPACE_ROOT = workspace;
  delete process.env.DATABASE_URL;
  process.chdir(workspace);
  const output = join(packageRoot, ".svelte-kit/output/server");
  const load = (file) => import(pathToFileURL(join(output, file)).href);
  const [{ Server }, { manifest }] = [await load("index.js"), await load("manifest.js")];
  const server = new Server(manifest);
  await server.init({ env: process.env });
  const origin = "http://127.0.0.1:5173";
  const partition = (
    await query(workspace, "SELECT namespace_id AS namespace,id FROM partition LIMIT 1")
  )[0];
  const request = async (method, path, body) => {
    const started = performance.now();
    const response = await server.respond(
      new Request(origin + path, {
        method,
        headers: {
          origin,
          host: "127.0.0.1:5173",
          // A form sets its own type with a boundary.
          ...(!(body instanceof FormData) && { "content-type": "application/json" }),
        },
        body: body instanceof FormData ? body : body && JSON.stringify(body),
      }),
      { getClientAddress: () => "127.0.0.1" },
    );
    const text = await response.text();
    const elapsed = performance.now() - started;
    if (!response.ok) throw new Error(`${method} ${path} ${response.status} ${text}`);
    return { elapsed, value: JSON.parse(text) };
  };
  const cards = `/${partition.namespace}/api/cards`;
  return {
    add: (n) =>
      request("POST", cards, {
        content: `Benchmark ${n}`,
        posX: 10 * (n % 50),
        posY: 5,
        partitionId: partition.id,
      }),
    move: (cardId, n) =>
      request("PATCH", cards, { positions: [{ cardId, posX: 7, posY: n % 500 }] }),
    changes: () => request("GET", "/api/changes"),
    upload: () => {
      const form = new FormData();
      form.set("image", new File(["<svg/>"], "benchmark.svg", { type: "image/svg+xml" }));
      return request("POST", "/api/images", form);
    },
  };
}

const child = options.get("child") && JSON.parse(options.get("child"));
if (child?.task === "seed") {
  const server = await serve(child.workspace);
  // One card moves repeatedly, so history grows while the board stays the same size.
  const card = (await server.add(0)).value.id;
  for (let n = await actionCount(child.workspace); n < child.actions; n++)
    await server.move(card, n);
  process.exit(0);
}
if (child?.task === "warm") {
  const server = await serve(child.workspace);
  await server.changes();
  // The server verifies history in the background soon after its first request.
  await new Promise((resolve) => setTimeout(resolve, 5000));
  writeFileSync(child.result, JSON.stringify((await server.add(0)).elapsed));
  process.exit(0);
}
if (child?.task === "measure") {
  const server = await serve(child.workspace);
  const result = { firstWrite: 0, add: [], move: [], changes: [], upload: [], afterUpload: [] };
  await server.changes();
  const first = await server.add(0);
  result.firstWrite = first.elapsed;
  // Discard two rounds while the runtime compiles the request path.
  for (let n = 0; n < samples + 2; n++) {
    globalThis.gc?.();
    const added = await server.add(n + 1);
    const moved = await server.move(added.value.id, n);
    const changes = await server.changes();
    if (n < 2) continue;
    result.add.push(added.elapsed);
    result.move.push(moved.elapsed);
    result.changes.push(changes.elapsed);
  }
  // An upload writes local rows that no action records.
  for (let n = 0; n < Math.min(samples, 10); n++) {
    globalThis.gc?.();
    result.upload.push((await server.upload()).elapsed);
    result.afterUpload.push((await server.add(n)).elapsed);
  }
  result.peakRssKiB = process.resourceUsage().maxRSS;
  // A second edit can arrive before the first one commits.
  const started = performance.now();
  const overlapping = await Promise.allSettled([
    server.move(first.value.id, 1),
    server.move(first.value.id, 2),
  ]);
  result.overlapping = {
    elapsed: performance.now() - started,
    failed: overlapping.filter(({ status }) => status === "rejected").length,
  };
  writeFileSync(child.result, JSON.stringify(result));
  process.exit(0);
}

const counts = (options.get("actions") ?? "121").split(",").map(Number);
assert.ok(counts.every((n) => Number.isSafeInteger(n) && n > 0));
const directory = resolve(options.get("directory") ?? join(repository, "tmp"));
mkdirSync(directory, { recursive: true });
const temporary = mkdtempSync(join(directory, "operation-latency-"));
const seeds = resolve(options.get("seeds") ?? join(temporary, "seeds"));
mkdirSync(seeds, { recursive: true });
const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];
function run(task) {
  const { status, signal } = spawnSync(
    process.execPath,
    [
      "--expose-gc",
      fileURLToPath(import.meta.url),
      `--package=${packageRoot}`,
      `--samples=${samples}`,
      `--child=${JSON.stringify(task)}`,
    ],
    { stdio: "inherit" },
  );
  assert.equal(status, 0, `Benchmark process failed (${signal ?? status})`);
}
function createWorkspace(target) {
  if (options.has("workspace")) return copyWorkspace(resolve(options.get("workspace")), target);
  mkdirSync(target);
  execFileSync(process.execPath, [join(packageRoot, "bin/kozane.js"), "init"], {
    cwd: target,
    env: { ...process.env, INIT_CWD: target, KOZANE_WORKSPACE_ROOT: target, DATABASE_URL: "" },
    stdio: "ignore",
  });
}
const results = [];
try {
  for (const actions of counts) {
    const seed = join(seeds, `actions-${actions}`);
    if (!existsSync(seed)) {
      const preparing = join(temporary, `seed-${actions}`);
      createWorkspace(preparing);
      run({ task: "seed", workspace: preparing, actions });
      copyWorkspace(preparing, seed);
      rmSync(preparing, { recursive: true });
    }
    const workspace = join(temporary, `run-${actions}`);
    copyWorkspace(seed, workspace);
    const result = join(temporary, `result-${actions}.json`);
    const prior = await actionCount(workspace);
    run({ task: "measure", workspace, result });
    const observed = createRequire(import.meta.url)(result);
    const idle = join(temporary, `idle-${actions}`);
    copyWorkspace(seed, idle);
    run({ task: "warm", workspace: idle, result: result.replace("result-", "warm-") });
    observed.firstWriteAfterIdle = createRequire(import.meta.url)(
      result.replace("result-", "warm-"),
    );
    rmSync(idle, { recursive: true });
    results.push({ priorActions: prior, ...observed });
    const show = (values) =>
      `${median(values).toFixed(1)} ms (max ${Math.max(...values).toFixed(1)})`;
    console.log(
      [
        `${prior} prior actions`,
        `  add card          ${show(observed.add)}`,
        `  move card         ${show(observed.move)}`,
        `  change check      ${show(observed.changes)}`,
        `  upload image      ${show(observed.upload)}`,
        `  add after upload  ${show(observed.afterUpload)}`,
        `  first write       ${observed.firstWrite.toFixed(1)} ms`,
        `  after 5 s idle    ${observed.firstWriteAfterIdle.toFixed(1)} ms`,
        `  overlapping pair  ${observed.overlapping.elapsed.toFixed(1)} ms, ${observed.overlapping.failed} failed`,
        `  peak memory       ${(observed.peakRssKiB / 1024).toFixed(0)} MiB`,
      ].join("\n"),
    );
    rmSync(workspace, { recursive: true });
  }
  if (options.has("output")) {
    const output = resolve(options.get("output"));
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(
      output,
      `${JSON.stringify({ node: process.version, platform: process.platform, samples, results }, null, 2)}\n`,
    );
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
