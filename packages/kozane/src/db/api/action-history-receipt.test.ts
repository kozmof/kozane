import { expect, it, vi } from "vitest";
import type { ReadTx } from "../../../../core/src/database.js";
import { observeActionHistoryReceipt } from "../../../../core/src/actions/history-writer.js";

const first =
  '{"seq":["integer","9007199254740993"],"input":["text-utf8","00efbbbf65cc81f09faa81"]}';
const second = '{"seq":["integer","9007199254740994"]}';

it("compares fresh exact observations independently of their order and retains multiplicity", async () => {
  let rows = [
    ["action", first],
    ["action", second],
    ["action", first],
  ];
  const values = vi.fn(async () => rows);
  const matches = await observeActionHistoryReceipt({ values } as unknown as ReadTx);
  rows = [
    ["action", second],
    ["action", first],
    ["action", first],
  ];
  expect(await matches()).toBe(true);
  rows = [
    ["action", first.replace("efbbbf", "")],
    ["action", second],
    ["action", first],
  ];
  expect(await matches()).toBe(false);
  rows = [
    ["action", first],
    ["action", second],
    ["action", second],
  ];
  expect(await matches()).toBe(false);
  rows = [
    ["action", first],
    ["action", second],
  ];
  expect(await matches()).toBe(false);
  rows = [
    ["action", first],
    ["action", second],
    ["action_execution", first],
  ];
  expect(await matches()).toBe(false);
  rows = [
    ["action", first],
    ["action", second],
    ["action", first],
  ];
  expect(await matches()).toBe(true);
  expect(values).toHaveBeenCalledTimes(7);
});

it("validates the initial captured encoding before retaining a snapshot", async () => {
  const values = vi.fn(async () => [["action", '{"input":["text-utf8","ff"]}']]);
  await expect(observeActionHistoryReceipt({ values } as unknown as ReadTx)).rejects.toThrow(
    "UTF-8",
  );
});

it("isolates overlapping fresh reads and recovers after a partial comparison fails", async () => {
  const original = [
    ["action", first],
    ["action", first],
    ["action", second],
  ];
  const values = vi.fn().mockResolvedValueOnce(original);
  const matches = await observeActionHistoryReceipt({ values } as unknown as ReadTx);
  let finish!: (rows: string[][]) => void;
  values.mockReturnValueOnce(
    new Promise<string[][]>((resolve) => {
      finish = resolve;
    }),
  );
  values.mockResolvedValueOnce([
    ["action", first],
    ["action", first],
    ["action", first],
  ]);
  const earlier = matches();
  expect(await matches()).toBe(false);
  finish(original);
  expect(await earlier).toBe(true);
  values.mockResolvedValueOnce(original);
  expect(await matches()).toBe(true);
});
