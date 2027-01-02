/** Run the CLI from source in its own process, as the end-to-end tests do. */
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cliEntry = resolve("packages/kozane/src/cli/index.ts");
const tsxLoader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");

/** One command takes a few seconds in CI. */
const CLI_TIMEOUT_MS = 60_000;

/**
 * Wait for one command and return its result, including a nonzero status. `spawnSync` blocks the
 * test worker, so Vitest's own timeouts cannot end a command that never exits. Stop it here and
 * name it instead.
 */
export function spawnCli(
  cwd: string,
  args: readonly string[],
  {
    input,
    timeout = CLI_TIMEOUT_MS,
    entry = cliEntry,
  }: { input?: string; timeout?: number; entry?: string } = {},
): SpawnSyncReturns<string> {
  const result = spawnSync(process.execPath, ["--import", tsxLoader, entry, ...args], {
    cwd,
    encoding: "utf-8",
    ...(input !== undefined && { input }),
    env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
    timeout,
    // A process that is stuck in native code may not handle a softer signal.
    killSignal: "SIGKILL",
  });
  if (result.error)
    throw new Error(
      [
        `kozane ${args.join(" ")} did not finish: ${result.error.message}`,
        `stdout: ${result.stdout}`,
        `stderr: ${result.stderr}`,
      ].join("\n"),
      { cause: result.error },
    );
  return result;
}
