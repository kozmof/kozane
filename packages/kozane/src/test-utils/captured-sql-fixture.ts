/** Record deliberate shared fixture changes through the same capture and asset boundary as the host. */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileDbUrl } from "../lib/db-url.js";

export type FixtureStatement =
  | string
  | { readonly sql: string; readonly args?: readonly unknown[] };
export function capturedFixtureSql(url: string, statements: readonly FixtureStatement[]) {
  const result = spawnSync(
    process.execPath,
    [
      "--max-old-space-size=256",
      "--import",
      createRequire(resolve("package.json")).resolve("tsx"),
      resolve("packages/kozane/src/test-utils/captured-sql-fixture-worker.ts"),
    ],
    {
      input: JSON.stringify(
        { url: url.startsWith("file:") ? url : fileDbUrl(url), statements },
        (_key, value) =>
          typeof value === "bigint"
            ? { fixtureInteger: value.toString() }
            : value instanceof Uint8Array
              ? { fixtureBlob: Buffer.from(value).toString("hex") }
              : value,
      ),
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, UV_THREADPOOL_SIZE: "1", TOKIO_WORKER_THREADS: "1" },
    },
  );
  if (result.error || result.status !== 0)
    throw Error(`Captured fixture failed: ${result.stderr || result.stdout}`, {
      cause: result.error,
    });
}
