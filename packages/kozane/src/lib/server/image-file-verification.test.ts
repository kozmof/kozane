import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGE_MAX_BYTES } from "@kozane/core";
import { verifyImageUploadFile, ImageUploadVerificationError } from "./image-upload.js";
import { inspectRetainedImage } from "./image-upload-evidence.js";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
}));

let root: string, file: string;
const filename = "00000000-0000-4000-8000-000000000001.svg";
const bytes = "<svg/>";
const sha256 = createHash("sha256").update(bytes).digest("hex");
const intent = { filename, byteLength: bytes.length, sha256 };
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "kozane-image-file-verification-"));
  file = join(root, ".kozane/assets/images", filename);
  await fs.mkdir(join(root, ".kozane/assets/images"), { recursive: true });
  await fs.writeFile(file, bytes);
  await fs.utimes(file, 0, 0);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

/** Mutate only after EOF so the verifier's buffer still contains the expected bytes. */
function afterEof(mutate: () => Promise<void>, short = false) {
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
            if (short) args[2] = 1;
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

it("verifies short reads and closes its descriptor", async () => {
  const handles = afterEof(async () => {}, true);
  await verifyImageUploadFile(file, bytes.length, sha256);
  expect(handles).toHaveLength(1);
  expect(handles[0].fd).toBe(-1);
});

it.each(["edit", "growth", "truncation", "replacement", "removal"] as const)(
  "refuses %s after reading the expected bytes without reverting the newer file",
  async (change) => {
    const handles = afterEof(async () => {
      if (change === "edit") {
        await fs.writeFile(file, "<SVG/>");
        await fs.utimes(file, 0, 0);
      }
      if (change === "growth") await fs.appendFile(file, "more");
      if (change === "truncation") await fs.truncate(file, 1);
      if (change === "replacement") {
        await fs.rename(file, join(root, "previous.svg"));
        await fs.writeFile(file, bytes);
      }
      if (change === "removal") await fs.rm(file);
    });
    await expect(verifyImageUploadFile(file, bytes.length, sha256)).rejects.toThrow();
    expect(handles).toHaveLength(1);
    expect(handles[0].fd).toBe(-1);
    if (change === "edit") expect(await fs.readFile(file, "utf8")).toBe("<SVG/>");
    if (change === "growth") expect(await fs.readFile(file, "utf8")).toBe(bytes + "more");
    if (change === "truncation") expect(await fs.readFile(file, "utf8")).toBe("<");
  },
);

it.each([false, true])(
  "reports a changing retained file as different content (archived=%s)",
  async (archived) => {
    if (archived) {
      const archive = join(root, ".kozane/assets/images/.retained");
      await fs.mkdir(archive);
      await fs.rename(file, join(archive, filename));
      file = join(archive, filename);
    }
    const handles = afterEof(async () => {
      await fs.writeFile(file, "<SVG/>");
      await fs.utimes(file, 0, 0);
    });
    expect(await inspectRetainedImage(root, intent)).toBe("different-content");
    expect(handles[0].fd).toBe(-1);
  },
);

it("refuses replacement between the path observation and descriptor open", async () => {
  const open = fs.open;
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
    await fs.rename(file, join(root, "previous.svg"));
    await fs.writeFile(file, bytes);
    handle = await open(...args);
    return handle;
  });
  await expect(verifyImageUploadFile(file, bytes.length, sha256)).rejects.toThrow(
    ImageUploadVerificationError,
  );
  expect(handle!.fd).toBe(-1);
});

it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, IMAGE_MAX_BYTES + 1])(
  "refuses invalid byte length %s before file I/O",
  async (length) => {
    const open = vi.spyOn(fs, "open");
    await expect(verifyImageUploadFile(file, length, sha256)).rejects.toThrow(
      ImageUploadVerificationError,
    );
    expect(open).not.toHaveBeenCalled();
  },
);

it.each(["bad", "0".repeat(63), "A".repeat(64)])(
  "refuses invalid digest %s before file I/O",
  async (digest) => {
    const open = vi.spyOn(fs, "open");
    await expect(verifyImageUploadFile(file, bytes.length, digest)).rejects.toThrow(
      ImageUploadVerificationError,
    );
    expect(open).not.toHaveBeenCalled();
  },
);

it("closes the descriptor after a digest mismatch", async () => {
  const handles = afterEof(async () => {});
  await expect(verifyImageUploadFile(file, bytes.length, "0".repeat(64))).rejects.toThrow(
    ImageUploadVerificationError,
  );
  expect(handles[0].fd).toBe(-1);
});
