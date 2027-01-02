import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DB } from "../../db/database.js";

const admitted = vi.hoisted(() => vi.fn());
vi.mock("./enrollment-admission.js", () => ({ admittedWorkspaceEnrollment: admitted }));
import { scheduleHistoryWarmup } from "./history-warmup.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  admitted.mockReset();
});

it("prepares each handle once, after the first page has had time to load", async () => {
  admitted.mockResolvedValue(null);
  const first = {} as DB;
  const second = {} as DB;
  for (const db of [first, first, second]) scheduleHistoryWarmup(db);
  await vi.advanceTimersByTimeAsync(900);
  expect(admitted).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  scheduleHistoryWarmup(first);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(admitted.mock.calls).toEqual([[first], [second]]);
});

it("leaves a failed preparation to the first edit", async () => {
  admitted.mockRejectedValue(new Error("unreadable"));
  const rejected = vi.fn();
  process.on("unhandledRejection", rejected);
  try {
    scheduleHistoryWarmup({} as DB);
    await vi.advanceTimersByTimeAsync(1_100);
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(admitted).toHaveBeenCalledOnce();
    expect(rejected).not.toHaveBeenCalled();
  } finally {
    process.off("unhandledRejection", rejected);
  }
});
