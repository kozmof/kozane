import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { images, bytes, run, snapshot, contents } from "../../test-utils/image-crash.js";

it.each([
  "archive-file-synced",
  "linked",
  ...(process.platform === "win32" ? [] : ["archive-synced"]),
  "live-unlinked",
  "archive-complete",
])(
  "resumes exclusive archiving after process death at %s",
  async (stop) => {
    const name = "00000000-0000-4000-8000-000000000001.svg";
    await fs.mkdir(images(), { recursive: true });
    const live = join(images(), name);
    const retained = join(images(), ".retained", name);
    await fs.writeFile(live, bytes);
    await fs.utimes(live, new Date(0), new Date(0));
    const original = await fs.lstat(live, { bigint: true });
    await run("archive", stop);
    expect((await contents(live)) ?? (await contents(retained))).toBe(bytes);
    await run("maintenance");
    expect(await contents(live)).toBe(null);
    expect(await contents(retained)).toBe(bytes);
    const archived = await fs.lstat(retained, { bigint: true });
    expect([archived.dev, archived.ino]).toEqual([original.dev, original.ino]);
    expect((await snapshot()).uploads).toEqual([]);
  },
  30000,
);
