import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { actionHistoryBundleFixture } from "../../test-utils/action-history-bundle.js";
import {
  RECOVERY_EXPECTATIONS_MAX_BYTES,
  parseRecoveryInspectionExpectations,
  readRecoveryInspectionExpectations,
  readRecoveryOriginExpectations,
} from "./recovery-expectations.js";
let root: string;
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-recovery-expectations-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});
async function request() {
  const f = await actionHistoryBundleFixture();
  const checkpoints = f.sources.checkpoints;
  return {
    version: 1,
    checkpoint: f.bundle.checkpoint,
    expected: checkpoints.local.identity,
    destinationExpected: { ...checkpoints.local.identity, deviceId: "receiving" },
    mode: "shared-only",
    localMaxBytes: checkpoints.local.byteLength,
    sharedMaxBytes: checkpoints.shared.byteLength,
    executionMaxBytes: checkpoints.executions.byteLength,
    actionMaxBytes: checkpoints.actions.byteLength,
    actionArchiveMaxBytes: f.captured.actionArchive.checkpoint.byteLength,
    runArchiveMaxBytes: f.captured.runArchive.checkpoint.byteLength,
    assetMaxBytes: f.assets.currentAssets.checkpoint.byteLength,
    runAssetMaxBytes: f.assets.runAssets.checkpoint.byteLength,
    maxBytes: f.bundle.checkpoint.byteLength,
  };
}
it("owns explicit recovery expectations and rejects malformed identities, fields and limits", async () => {
  const trusted = await request();
  const input = JSON.parse(JSON.stringify(trusted));
  const owned = parseRecoveryInspectionExpectations(input);
  input.expected.deviceId = "changed";
  input.checkpoint.sha256 = "f".repeat(64);
  input.localMaxBytes = 1;
  expect(owned.expected).toEqual(trusted.expected);
  expect(owned.checkpoint).toEqual(trusted.checkpoint);
  expect(owned.localMaxBytes).toBe(trusted.localMaxBytes);
  expect(Object.isFrozen(owned)).toBe(true);
  expect(Object.isFrozen(owned.checkpoint)).toBe(true);
  expect(
    parseRecoveryInspectionExpectations({
      ...trusted,
      mode: "complete",
      destinationExpected: trusted.expected,
    }).mode,
  ).toBe("complete");
  for (const invalid of [
    null,
    [],
    {},
    { ...trusted, version: 2 },
    { ...trusted, mode: "other" },
    { ...trusted, mode: "complete" },
    { ...trusted, root: root },
    { ...trusted, expected: { ...trusted.expected, workspaceId: "foreign" } },
    { ...trusted, destinationExpected: { ...trusted.destinationExpected, epochId: "foreign" } },
  ])
    expect(() => parseRecoveryInspectionExpectations(invalid)).toThrow();
  for (const name of Object.keys(trusted).filter(
    (name) => name.endsWith("MaxBytes") || name === "maxBytes",
  ))
    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", null])
      expect(() => parseRecoveryInspectionExpectations({ ...trusted, [name]: value })).toThrow(
        "positive safe integers",
      );
  const getter = vi.fn(() => {
    throw Error("Unexpected getter");
  });
  const withGetter = { ...trusted };
  Object.defineProperty(withGetter, "maxBytes", { enumerable: true, get: getter });
  expect(() => parseRecoveryInspectionExpectations(withGetter)).toThrow("plain data");
  expect(getter).not.toHaveBeenCalled();
});
it.each(["recovery", "origin"] as const)(
  "bounds %s expectation files, refuses unsafe input and detects replacement after reading",
  async (kind) => {
    const input =
      kind === "recovery"
        ? await request()
        : { version: 1, capture: {}, invocation: {}, generated: {} };
    const read =
      kind === "recovery" ? readRecoveryInspectionExpectations : readRecoveryOriginExpectations;
    const bytes = JSON.stringify(input);
    const file = join(root, "expectations.json");
    await fs.writeFile(file, bytes);
    const loaded = read(file);
    if (kind === "recovery")
      expect(loaded.expectations).toEqual(parseRecoveryInspectionExpectations(input));
    else expect(loaded.expectations).toEqual({ capture: {}, invocation: {}, generated: {} });
    loaded.assertUnchanged();
    await fs.rename(file, `${file}.prior`);
    await fs.writeFile(file, bytes);
    expect(() => loaded.assertUnchanged()).toThrow("identity changed");
    expect(await fs.readFile(`${file}.prior`, "utf8")).toBe(bytes);
    const alias = join(root, "alias.json");
    await fs.symlink(file, alias);
    expect(() => read(alias)).toThrow("regular file");
    expect(() => read(root)).toThrow("regular file");
    await fs.writeFile(file, Buffer.alloc(RECOVERY_EXPECTATIONS_MAX_BYTES + 1));
    expect(() => read(file)).toThrow("1048576");
    await fs.writeFile(file, "");
    expect(() => read(file)).toThrow("regular file");
    await fs.writeFile(file, Buffer.from([0xff, 0xfe]));
    expect(() => read(file)).toThrow();
    await fs.writeFile(file, "{");
    expect(() => read(file)).toThrow();
    await fs.writeFile(file, 'private-input {"secret":"payload"}');
    expect(() => read(file)).toThrow("valid UTF-8 JSON");
    await fs.writeFile(file, bytes);
    read(file).assertUnchanged();
  },
);

it("requires a closed versioned origin packet before delegating request validation to core", async () => {
  const file = join(root, "origin.json");
  for (const input of [
    null,
    [],
    {},
    { version: 2, capture: {}, invocation: {}, generated: {} },
    { version: 1, capture: {}, invocation: {}, generated: {}, extra: true },
  ]) {
    await fs.writeFile(file, JSON.stringify(input));
    expect(() => readRecoveryOriginExpectations(file)).toThrow();
  }
});
