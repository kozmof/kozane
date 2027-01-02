import { expect, it } from "vitest";
import {
  diskChanged,
  leftDiskUnchanged,
  readingOnly,
  readingOnlyAsync,
  singleChange,
  translated,
} from "./disk-unchanged.js";

const thrown = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected a failure");
};
const fail = (code?: string) => () => {
  throw Object.assign(new Error("failed"), code && { code });
};

it("knows that failed reads changed nothing", async () => {
  expect(leftDiskUnchanged(thrown(() => readingOnly(fail())))).toBe(true);
  const error = await readingOnlyAsync(async () => fail()()).catch((error: unknown) => error);
  expect(leftDiskUnchanged(error)).toBe(true);
});

it("trusts a single call only when the system refused it", () => {
  for (const code of ["EEXIST", "EACCES", "ENOENT"])
    expect(leftDiskUnchanged(thrown(() => singleChange(fail(code))))).toBe(true);
  for (const code of ["EIO", "ENOSPC", undefined])
    expect(leftDiskUnchanged(thrown(() => singleChange(fail(code))))).toBe(false);
});

it("carries the evidence to a translated error and withdraws it after an earlier change", () => {
  const refused = thrown(() => singleChange(fail("EEXIST")));
  const message = translated(refused, new Error("Already exists"));
  expect(leftDiskUnchanged(message)).toBe(true);
  expect(leftDiskUnchanged(translated(new Error("unknown"), new Error("other")))).toBe(false);
  expect(leftDiskUnchanged(diskChanged(message))).toBe(false);
  expect(leftDiskUnchanged("text")).toBe(false);
});
