import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { root, images, bytes, run, snapshot, contents } from "../../test-utils/image-crash.js";

it.each([
  ["reservation-committed", "pending", false, false],
  ["before-file", "pending", false, false],
  ["temporary-created", "pending", false, true],
  ["temporary-written", "pending", false, true],
  ["temporary-synced", "pending", false, true],
  ["linked", "pending", true, true],
  ["temporary-unlinked", "pending", true, false],
  ...(process.platform === "win32" ? [] : [["images-synced", "pending", true, false] as const]),
  ["installed-committed", "installed", true, false],
] as const)(
  "preserves upload evidence after process death at %s",
  async (stop, state, published, temporary) => {
    await run("upload", stop);
    const before = await snapshot();
    expect(before.cards).toEqual([]);
    expect(before.uploads).toHaveLength(1);
    expect(before.uploads[0]).toMatchObject({ state, error: null, completed_at: null });
    const name = String(before.uploads[0].filename);
    const live = join(images(), name);
    const pending = join(images(), `.upload-${name}`);
    const temporaryBytes = stop === "temporary-created" ? "" : bytes;
    expect(await contents(live)).toBe(published ? bytes : null);
    expect(await contents(pending)).toBe(temporary ? temporaryBytes : null);
    if (stop === "reservation-committed")
      await expect(fs.lstat(join(root, ".kozane"))).rejects.toMatchObject({ code: "ENOENT" });
    const queue = join(images(), ".pending-delete");
    await fs.mkdir(queue, { recursive: true });
    await fs.writeFile(join(queue, name), "");
    await run(state === "installed" ? "same-day-maintenance" : "maintenance");
    expect(await snapshot()).toEqual(before);
    expect(await contents(live)).toBe(published ? bytes : null);
    expect(await contents(pending)).toBe(temporary ? temporaryBytes : null);
    expect(await contents(join(queue, name))).toBe("");
    if (published && !temporary) {
      await run("recover");
      const recovered = await snapshot();
      expect(recovered.uploads[0].state).toBe("installed");
      expect(await contents(live)).toBe(bytes);
      await run("card");
      expect((await snapshot()).uploads[0].state).toBe("completed");
    }
  },
  30000,
);

it.each(["card-before-commit", "card-committed"])(
  "preserves atomic card handoff after process death at %s",
  async (stop) => {
    await run("upload");
    await run("card", stop);
    const before = await snapshot();
    const committed = stop === "card-committed";
    expect(before.cards).toHaveLength(committed ? 1 : 0);
    expect(before.uploads[0].state).toBe(committed ? "completed" : "installed");
    expect(before.uploads[0].completed_at === null).toBe(!committed);
    const path = join(images(), String(before.uploads[0].filename));
    const queue = join(images(), ".pending-delete");
    await fs.mkdir(queue, { recursive: true });
    await fs.writeFile(join(queue, String(before.uploads[0].filename)), "");
    await run(committed ? "maintenance" : "same-day-maintenance");
    expect(await snapshot()).toEqual(before);
    expect(await contents(path)).toBe(bytes);
    expect(await contents(join(queue, String(before.uploads[0].filename)))).toBe("");
  },
  30000,
);

it.each(["upload", "card"])(
  "refuses cleanup from another process before killing an active %s writer",
  async (operation) => {
    if (operation === "card") await run("upload");
    const stop = operation === "upload" ? "linked" : "card-before-commit";
    await run(operation, stop, async () => {
      const before = await snapshot();
      expect(before.cards).toEqual([]);
      const name = String(before.uploads[0].filename);
      const queue = join(images(), ".pending-delete");
      await fs.mkdir(queue, { recursive: true });
      await fs.writeFile(join(queue, name), "");
      await run("contending-cleanup");
      expect(await snapshot()).toEqual(before);
      expect(await contents(join(images(), name))).toBe(bytes);
      expect(await contents(join(queue, name))).toBe("");
    });
    const before = await snapshot();
    expect(before.cards).toEqual([]);
    expect(before.uploads[0].state).toBe(operation === "upload" ? "pending" : "installed");
    await run(operation === "upload" ? "maintenance" : "same-day-maintenance");
    expect(await snapshot()).toEqual(before);
    const name = String(before.uploads[0].filename);
    expect(await contents(join(images(), name))).toBe(bytes);
    expect(await contents(join(images(), ".pending-delete", name))).toBe("");
  },
  30000,
);
