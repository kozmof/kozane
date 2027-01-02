import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { spawnCli } from "./cli-process.js";

function script(source: string) {
  const root = mkdtempSync(join(tmpdir(), "kozane-cli-process-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, "entry.mjs");
  writeFileSync(entry, source);
  return { root, entry };
}

it("stops a command that never exits and reports what it printed", () => {
  const { root, entry } = script(
    `process.on("SIGTERM", () => {}); console.log("started"); setInterval(() => {}, 1000);`,
  );
  const started = performance.now();
  expect(() => spawnCli(root, ["card", "list"], { entry, timeout: 3_000 })).toThrow(
    /kozane card list did not finish: .*ETIMEDOUT[\s\S]*stdout: started/,
  );
  expect(performance.now() - started).toBeLessThan(10_000);
}, 20_000);

it("returns the status, output and input of a command that fails", () => {
  const { root, entry } = script(
    `process.stdin.on("data", (d) => { console.error("got " + d); process.exitCode = 3; });`,
  );
  const result = spawnCli(root, [], { entry, input: "text" });
  expect(result.status).toBe(3);
  expect(result.stderr).toBe("got text\n");
}, 20_000);
