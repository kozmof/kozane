import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import {
  images,
  run,
  snapshot,
  contents,
  identity,
  capturedState,
} from "../../test-utils/image-crash.js";

it.each([
  "action-body-complete",
  "action-owner-retained",
  "action-staging-released",
  "action-before-commit",
  "action-committed",
])(
  "preserves captured image history after process death at %s",
  async (stop) => {
    await run("capture-setup");
    const initial = await snapshot();
    const initialHistory = await capturedState();
    expect(initial.uploads).toHaveLength(3);
    const files = new Map<string, string>();
    const identities = new Map<string, bigint[]>();
    const queue = join(images(), ".pending-delete");
    await fs.mkdir(queue, { recursive: true });
    for (const upload of initial.uploads) {
      const name = String(upload.filename);
      files.set(name, (await contents(join(images(), name)))!);
      identities.set(name, await identity(join(images(), name)));
      await fs.writeFile(join(queue, name), "");
    }
    await run(
      "capture-action",
      stop,
      stop === "action-committed" ? undefined : () => run("contending-cleanup"),
    );
    const before = await snapshot();
    const history = await capturedState();
    const committed = stop === "action-committed";
    expect(before.cards).toHaveLength(committed ? 0 : 1);
    expect(before.uploads.filter((row) => row.state === "completed")).toHaveLength(
      committed ? 2 : 1,
    );
    if (!committed) expect(history).toEqual(initialHistory);
    else {
      expect(
        before.uploads.every((row) => row.state === "completed" || row.state === "abandoned"),
      ).toBe(true);
      expect(history.runs).toHaveLength(1);
      expect(history.runs[0]).toMatchObject({ id: "crash-action", complete: 1 });
      expect(history.executions).toHaveLength(1);
      const original = history.originals.find((row) => row.id === history.runs[0].root_id)!;
      const invocation = { input: JSON.parse(String(original.input)) };
      expect(invocation.input.cardId).toBe(initial.cards[0].id);
      expect(JSON.parse(String(history.executions[0].input))).toEqual(invocation.input);
      expect(history.selection).toHaveLength(1);
      expect(history.effects.some((row) => row.tbl === "card" && row.op === "U")).toBe(true);
      expect(history.effects.some((row) => row.tbl === "card" && row.op === "D")).toBe(true);
      expect(history.owners.find((row) => row.owner_id === "crash-action-staging")).toMatchObject({
        state: "released",
      });
      const retained = history.owners.find((row) => row.owner_id === "crash-action")!;
      expect(retained.state).toBe("retained");
      const expected = [...files.keys()].map((name) => ".kozane/assets/images/" + name).sort();
      expect(
        JSON.parse(String(retained.manifest)).entries.map((entry: { name: string }) => entry.name),
      ).toEqual(expected);
      expect(history.buffers).toEqual([]);
      expect(history.effectsBuffer).toEqual([]);
    }
    await run("capture-verify");
    await run(committed ? "maintenance" : "same-day-maintenance");
    expect(await snapshot()).toEqual(before);
    expect(await capturedState()).toEqual(history);
    for (const [name, bytes] of files) {
      expect(await contents(join(images(), name))).toBe(bytes);
      expect(await identity(join(images(), name))).toEqual(identities.get(name));
      expect(await contents(join(queue, name))).toBe("");
    }
    if (!committed) {
      await run("capture-action");
      expect((await snapshot()).cards).toEqual([]);
      expect(
        (await capturedState()).owners.find((row) => row.owner_id === "crash-action-staging"),
      ).toMatchObject({ state: "released" });
      await run("capture-verify");
      await run("maintenance");
      for (const [name, bytes] of files) {
        expect(await contents(join(images(), name))).toBe(bytes);
        expect(await identity(join(images(), name))).toEqual(identities.get(name));
      }
    }
  },
  60000,
);
