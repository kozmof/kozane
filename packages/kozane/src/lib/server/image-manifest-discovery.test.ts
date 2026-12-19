import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGE_MAX_BYTES } from "@kozane/core";
import { describeRetainedImage } from "./image-manifest-discovery.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, open: vi.fn(original.open) };
});
const actualFs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

let parent: string, root: string, file: string;
const filename = "00000000-0000-4000-8000-000000000001.svg";
const name = `.kozane/assets/images/${filename}`;
const bytes = "<svg/>";
const expected = {
  name,
  byteLength: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
beforeEach(async () => {
  vi.mocked(fs.open).mockReset().mockImplementation(actualFs.open);
  parent = await fs.mkdtemp(join(tmpdir(), "kozane-image-discovery-"));
  root = join(parent, "workspace");
  file = join(root, name);
  await fs.mkdir(join(root, ".kozane/assets/images"), { recursive: true });
  await fs.writeFile(file, bytes);
  await fs.utimes(file, 0, 0);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(parent, { recursive: true, force: true });
});

it.each([false, true])(
  "describes exact live or archived bytes without moving them (archived=%s)",
  async (archived) => {
    if (archived) {
      await fs.mkdir(join(root, ".kozane/assets/images/.retained"));
      await fs.rename(file, join(root, ".kozane/assets/images/.retained", filename));
    }
    const entry = await describeRetainedImage(root, name);
    expect(entry).toEqual(expected);
    expect(Object.isFrozen(entry)).toBe(true);
    if (archived) await expect(fs.lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
    else expect(await fs.readFile(file, "utf8")).toBe(bytes);
  },
);

it.each([
  "../escape.svg",
  ".kozane/assets/images/../escape.svg",
  ".kozane/assets/images/not-an-image.svg",
])("refuses invalid name %s before opening a file", async (name) => {
  const open = vi.spyOn(fs, "open");
  await expect(describeRetainedImage("/missing-root", name)).rejects.toThrow(
    "Invalid import image name",
  );
  expect(open).not.toHaveBeenCalled();
});

it.each(["empty", "oversized", "directory", "symlink"] as const)(
  "refuses %s live entries even with an available archive",
  async (kind) => {
    const archive = join(root, ".kozane/assets/images/.retained");
    await fs.mkdir(archive);
    await fs.copyFile(file, join(archive, filename));
    if (kind === "empty") await fs.writeFile(file, "");
    if (kind === "oversized") await fs.truncate(file, IMAGE_MAX_BYTES + 1);
    if (kind === "directory" || kind === "symlink") {
      await fs.rm(file);
      if (kind === "directory") await fs.mkdir(file);
      else await fs.symlink(join(archive, filename), file);
    }
    const open = vi.spyOn(fs, "open");
    await expect(describeRetainedImage(root, name)).rejects.toThrow("bounded regular file");
    expect(open).not.toHaveBeenCalled();
    expect(await fs.readFile(join(archive, filename), "utf8")).toBe(bytes);
  },
);

it.each([".kozane", ".kozane/assets", ".kozane/assets/images", ".kozane/assets/images/.retained"])(
  "refuses symlinked managed directory %s",
  async (directory) => {
    if (directory.endsWith(".retained")) {
      await fs.mkdir(join(root, directory));
      await fs.rename(file, join(root, directory, filename));
    }
    const saved = join(parent, "saved");
    await fs.rename(join(root, directory), saved);
    await fs.symlink(saved, join(root, directory));
    await expect(describeRetainedImage(root, name)).rejects.toThrow("directory is unsafe");
  },
);

function afterRead(mutate: () => Promise<void>, short = false) {
  const open = actualFs.open;
  const handles: Awaited<ReturnType<typeof fs.open>>[] = [];
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    handles.push(handle);
    let changed = false;
    return new Proxy(handle, {
      get(target, property) {
        if (property === "read")
          return async (...args: unknown[]) => {
            if (short) args[2] = 1;
            const result = await Reflect.apply(target.read, target, args);
            if (!changed) {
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

it("handles short reads and closes the descriptor on success", async () => {
  const handles = afterRead(async () => {}, true);
  expect(await describeRetainedImage(root, name)).toEqual(expected);
  expect(handles).toHaveLength(1);
  expect(handles[0].fd).toBe(-1);
});

it.each(["edit", "growth", "truncation", "replacement", "removal"] as const)(
  "refuses %s during reads and closes the descriptor without reverting newer bytes",
  async (change) => {
    const handles = afterRead(async () => {
      if (change === "edit") {
        await fs.writeFile(file, "<SVG/>");
        await fs.utimes(file, 0, 0);
      }
      if (change === "growth") await fs.appendFile(file, "more");
      if (change === "truncation") await fs.truncate(file, 1);
      if (change === "replacement") {
        await fs.rename(file, join(parent, "previous.svg"));
        await fs.writeFile(file, bytes);
      }
      if (change === "removal") await fs.rm(file);
    });
    await expect(describeRetainedImage(root, name)).rejects.toThrow();
    expect(handles).toHaveLength(1);
    expect(handles[0].fd).toBe(-1);
    if (change === "edit") expect(await fs.readFile(file, "utf8")).toBe("<SVG/>");
    if (change === "growth") expect(await fs.readFile(file, "utf8")).toBe(bytes + "more");
  },
);

it("refuses root replacement even when managed directories and the opened file keep their identities", async () => {
  const handles = afterRead(async () => {
    const old = join(parent, "previous-workspace");
    await fs.rename(root, old);
    await fs.mkdir(root);
    await fs.rename(join(old, ".kozane"), join(root, ".kozane"));
  });
  await expect(describeRetainedImage(root, name)).rejects.toThrow("directory changed");
  expect(handles[0].fd).toBe(-1);
});

it("refuses a live entry appearing while its archive is read", async () => {
  const archive = join(root, ".kozane/assets/images/.retained");
  await fs.mkdir(archive);
  await fs.rename(file, join(archive, filename));
  const handles = afterRead(async () => {
    await fs.writeFile(file, "New live bytes");
  });
  await expect(describeRetainedImage(root, name)).rejects.toThrow("Live import image appeared");
  expect(handles[0].fd).toBe(-1);
  expect(await fs.readFile(file, "utf8")).toBe("New live bytes");
});

it("refuses replacement between path inspection and opening", async () => {
  const open = actualFs.open;
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
    await fs.rename(file, join(parent, "previous.svg"));
    await fs.writeFile(file, bytes);
    handle = await open(...args);
    return handle;
  });
  await expect(describeRetainedImage(root, name)).rejects.toThrow("changed before reading");
  expect(handle!.fd).toBe(-1);
});
