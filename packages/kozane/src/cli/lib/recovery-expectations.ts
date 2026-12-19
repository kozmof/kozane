/** Independently retained expectations for staged recovery commands. */
import { constants, openSync, closeSync, readSync, fstatSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import { parseRecoveryBundleCheckpoint, parseLocalRecoveryIdentity } from "@kozane/core/recovery";
import type { StagedRecoveryBundleReadOptions } from "../../lib/server/staged-recovery-bundle.js";
import { sameFile } from "../../lib/server/recovery-payload-files.js";

export const RECOVERY_EXPECTATIONS_MAX_BYTES = 1024 * 1024;
const limitNames = [
  "localMaxBytes",
  "sharedMaxBytes",
  "executionMaxBytes",
  "actionMaxBytes",
  "actionArchiveMaxBytes",
  "runArchiveMaxBytes",
  "assetMaxBytes",
  "runAssetMaxBytes",
  "maxBytes",
] as const;
export type RecoveryInspectionExpectations = Readonly<
  Omit<StagedRecoveryBundleReadOptions, "db" | "root">
>;
function fields(input: unknown, names: readonly string[]): Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) ||
    Reflect.ownKeys(input).length !== names.length
  )
    throw Error("Invalid recovery expectations fields");
  const result: Record<string, unknown> = {};
  for (const name of names) {
    const property = Object.getOwnPropertyDescriptor(input, name);
    if (!property || !("value" in property) || !property.enumerable)
      throw Error("Recovery expectations require plain data fields");
    result[name] = property.value;
  }
  return result;
}
export function parseRecoveryInspectionExpectations(
  input: unknown,
): RecoveryInspectionExpectations {
  const data = fields(input, [
    "version",
    "checkpoint",
    "expected",
    "destinationExpected",
    "mode",
    ...limitNames,
  ]);
  if (data.version !== 1) throw Error("Unsupported recovery expectations version");
  if (data.mode !== "complete" && data.mode !== "shared-only")
    throw Error("Recovery expectations require an explicit complete or shared-only mode");
  const limits = {} as Pick<StagedRecoveryBundleReadOptions, (typeof limitNames)[number]>;
  for (const name of limitNames) {
    const value = data[name];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
      throw Error("Recovery read limits must be positive safe integers");
    limits[name] = value;
  }
  const checkpoint = parseRecoveryBundleCheckpoint(data.checkpoint);
  const expected = parseLocalRecoveryIdentity(data.expected);
  const destinationExpected = parseLocalRecoveryIdentity(data.destinationExpected);
  if (
    JSON.stringify(checkpoint.runAssetCheckpoint.binding.localCheckpoint.identity) !==
    JSON.stringify(expected)
  )
    throw Error("Recovery expectations do not match the originating checkpoint identity");
  const { deviceId: _originDevice, ...origin } = expected;
  const { deviceId: _receivingDevice, ...receiving } = destinationExpected;
  if (
    JSON.stringify(origin) !== JSON.stringify(receiving) ||
    (data.mode === "complete" && JSON.stringify(expected) !== JSON.stringify(destinationExpected))
  )
    throw Error("Recovery destination identity does not match the staging mode");
  return Object.freeze({ ...limits, checkpoint, expected, destinationExpected, mode: data.mode });
}

/** Read bounded UTF-8 JSON and retain its physical identity through the command. */
function readExpectations<T>(file: string, parse: (input: unknown) => T) {
  const path = resolve(file);
  const before = lstatSync(path, { bigint: true });
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.size < 1n ||
    before.size > BigInt(RECOVERY_EXPECTATIONS_MAX_BYTES)
  )
    throw Error("Recovery expectations require a regular file of 1 to 1048576 bytes");
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || !sameFile(opened, before))
      throw Error("Recovery expectations file identity changed");
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let total = 0;
    while (total < buffer.length) {
      const count = readSync(fd, buffer, total, buffer.length - total, total);
      if (!count) break;
      total += count;
    }
    const assertUnchanged = () => {
      const current = lstatSync(path, { bigint: true });
      if (!current.isFile() || current.isSymbolicLink() || !sameFile(current, before))
        throw Error("Recovery expectations file identity changed");
    };
    if (BigInt(total) !== before.size || !sameFile(fstatSync(fd, { bigint: true }), before))
      throw Error("Recovery expectations file changed during reading");
    assertUnchanged();
    let value: unknown;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          buffer.subarray(0, total),
        ),
      );
    } catch {
      throw Error("Recovery expectations require valid UTF-8 JSON");
    }
    return Object.freeze({
      expectations: parse(value),
      assertUnchanged,
    });
  } finally {
    closeSync(fd);
  }
}

export function readRecoveryInspectionExpectations(file: string) {
  return readExpectations(file, parseRecoveryInspectionExpectations);
}

/** Core origin inspection validates and owns the request before querying SQL. */
export function readRecoveryOriginExpectations(file: string) {
  return readExpectations(file, (input) => {
    const data = fields(input, ["version", "capture", "invocation", "generated"]);
    if (data.version !== 1) throw Error("Unsupported recovery origin expectations version");
    return Object.freeze({
      capture: data.capture,
      invocation: data.invocation,
      generated: data.generated,
    });
  });
}
