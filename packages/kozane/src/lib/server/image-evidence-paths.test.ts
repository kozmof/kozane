import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectImageUpload, inspectRetainedImage } from "./image-upload-evidence.js";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
}));

let parent: string, root: string, file: string;
const filename = "00000000-0000-4000-8000-000000000001.svg";
const bytes = "<svg/>";
const intent = {
  filename,
  byteLength: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
beforeEach(async () => {
  parent = await fs.mkdtemp(join(tmpdir(), "kozane-image-evidence-paths-"));
  root = join(parent, "workspace");
  file = join(root, ".kozane/assets/images", filename);
  await fs.mkdir(join(root, ".kozane/assets/images"), { recursive: true });
  await fs.writeFile(file, bytes);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(parent, { recursive: true, force: true });
});

function afterEof(mutate: () => Promise<void>) {
  const open = fs.open;
  const handles: Awaited<ReturnType<typeof fs.open>>[] = [];
  let changed = false;
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    handles.push(handle);
    return new Proxy(handle, {
      get(target, property) {
        if (property === "read")
          return async (...args: unknown[]) => {
            const result = await Reflect.apply(target.read, target, args);
            if (!result.bytesRead && !changed) {
              changed = true;
              await mutate();
            }
            return result;
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
  return handles;
}
async function archive() {
  const directory = join(root, ".kozane/assets/images/.retained");
  await fs.mkdir(directory);
  await fs.rename(file, join(directory, filename));
  return join(directory, filename);
}

it.each(["", ".kozane", ".kozane/assets", ".kozane/assets/images"])(
  "refuses a directory changed to a symlink after reading (directory=%s)",
  async (directory) => {
    const original = await fs.stat(file, { bigint: true });
    const handles = afterEof(async () => {
      const target = join(root, directory),
        saved = join(parent, "saved");
      await fs.rename(target, saved);
      await fs.symlink(saved, target);
    });
    expect(await inspectImageUpload(root, intent)).toEqual({
      published: "unsafe-path",
      temporary: "unsafe-path",
    });
    const current = await fs.stat(file, { bigint: true });
    expect([current.dev, current.ino, current.ctimeNs]).toEqual([
      original.dev,
      original.ino,
      original.ctimeNs,
    ]);
    expect(handles[0].fd).toBe(-1);
    expect(await fs.readFile(file, "utf8")).toBe(bytes);
  },
);

it.each(["", ".kozane", ".kozane/assets"])(
  "refuses replaced directories even when child files retain their metadata (directory=%s)",
  async (directory) => {
    const original = await fs.stat(file, { bigint: true });
    afterEof(async () => {
      const target = join(root, directory),
        saved = join(parent, "saved");
      await fs.rename(target, saved);
      await fs.mkdir(target);
      for (const name of await fs.readdir(saved))
        await fs.rename(join(saved, name), join(target, name));
    });
    expect(await inspectRetainedImage(root, intent)).toBe("unsafe-path");
    const current = await fs.stat(file, { bigint: true });
    expect([current.dev, current.ino, current.ctimeNs]).toEqual([
      original.dev,
      original.ino,
      original.ctimeNs,
    ]);
  },
);

it("refuses a changed archive directory without modifying its bytes", async () => {
  const archived = await archive();
  afterEof(async () => {
    const directory = join(root, ".kozane/assets/images/.retained"),
      saved = join(parent, "saved");
    await fs.rename(directory, saved);
    await fs.symlink(saved, directory);
  });
  expect(await inspectRetainedImage(root, intent)).toBe("unsafe-path");
  expect(await fs.readFile(archived, "utf8")).toBe(bytes);
});

it.each(["matching", "different", "symlink", "directory"] as const)(
  "refuses a %s live entry appearing while its archive is read",
  async (kind) => {
    const archived = await archive();
    const handles = afterEof(async () => {
      if (kind === "matching" || kind === "different")
        await fs.writeFile(file, kind === "matching" ? bytes : "Newer");
      if (kind === "symlink") await fs.symlink(archived, file);
      if (kind === "directory") await fs.mkdir(file);
    });
    expect(await inspectRetainedImage(root, intent)).toBe("different-content");
    expect(handles[0].fd).toBe(-1);
    expect(await fs.readFile(archived, "utf8")).toBe(bytes);
    if (kind === "different") expect(await fs.readFile(file, "utf8")).toBe("Newer");
  },
);

it("refuses a workspace alias redirected during a read", async () => {
  const alias = join(parent, "alias"),
    other = join(parent, "other");
  await fs.mkdir(other);
  await fs.symlink(root, alias);
  afterEof(async () => {
    await fs.unlink(alias);
    await fs.symlink(other, alias);
  });
  expect(await inspectRetainedImage(alias, intent)).toBe("unsafe-path");
  expect(await fs.readFile(file, "utf8")).toBe(bytes);
});

it("owns intended metadata across asynchronous reads", async () => {
  const source = { ...intent };
  await fs.writeFile(join(root, ".kozane/assets/images", `.upload-${filename}`), bytes);
  afterEof(async () => {
    source.filename = "../outside";
    source.byteLength = 1;
    source.sha256 = "0".repeat(64);
  });
  expect(await inspectImageUpload(root, source)).toEqual({
    published: "matching-content",
    temporary: "matching-content",
  });
});

it("keeps safe workspace aliases and archived files readable", async () => {
  const alias = join(parent, "alias");
  await fs.symlink(root, alias);
  expect(await inspectRetainedImage(alias, intent)).toBe("matching-content");
  await archive();
  expect(await inspectRetainedImage(alias, intent)).toBe("matching-content");
});
