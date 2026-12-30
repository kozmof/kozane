import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { images, bytes, run, snapshot, contents } from "../../test-utils/image-crash.js";

it.each([
  "request-file-synced",
  ...(process.platform === "win32" ? [] : ["request-directory-synced"]),
  "delete-committed",
  "live-removed",
  "archive-removed",
  ...(process.platform === "win32" ? [] : ["images-synced", "archive-synced"]),
  "request-removed",
  "deletion-complete",
  ...(process.platform === "win32" ? [] : ["request-ack-synced"]),
])(
  "retries durable deletion after process death at %s",
  async (stop) => {
    await run("upload");
    await run("card");
    const initial = await snapshot();
    const name = String(initial.uploads[0].filename);
    const live = join(images(), name);
    const retained = join(images(), ".retained", name);
    const request = join(images(), ".pending-delete", name);
    await fs.mkdir(join(images(), ".retained"));
    await fs.link(live, retained);
    await run("delete", stop);
    const before = await snapshot();
    const committed = !["request-file-synced", "request-directory-synced"].includes(stop);
    expect(before.cards).toHaveLength(committed ? 0 : 1);
    expect(before.uploads).toEqual(initial.uploads);
    if (!committed) {
      expect(await contents(live)).toBe(bytes);
      expect(await contents(retained)).toBe(bytes);
    }
    expect(await contents(request)).toBe(
      ["request-removed", "request-ack-synced", "deletion-complete"].includes(stop) ? null : "",
    );
    await run("maintenance");
    expect(await snapshot()).toEqual(before);
    expect(await contents(live)).toBe(committed ? null : bytes);
    expect(await contents(retained)).toBe(committed ? null : bytes);
    expect(await contents(request)).toBe(committed ? null : "");
    if (!committed) {
      await run("delete");
      expect((await snapshot()).cards).toEqual([]);
      expect(await contents(request)).toBe(null);
      expect(await contents(live)).toBe(null);
      expect(await contents(retained)).toBe(null);
    }
  },
  30000,
);
