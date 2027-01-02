/** Read-only observations of intended upload bytes. No installation or cleanup runs here. */
import { lstat, realpath } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { join } from "node:path";
import { IMAGE_MAX_BYTES, imagePath } from "@kozane/core";
import {
  imageDirectory,
  ImageUploadVerificationError,
  verifyImageUploadFile,
} from "./image-upload.js";

export type ImageUploadEvidence =
  | "matching-content"
  | "different-content"
  | "absent"
  | "unsafe-path"
  | "unreadable"
  | "invalid-record";
type Intent = { filename: string; byteLength: number; sha256: string };
export function validImageUploadFilename(filename: unknown): filename is string {
  return (
    typeof filename === "string" &&
    filename.trim() === filename &&
    imagePath("kozane-image:/api/images/" + filename) !== null
  );
}
const code = (error: unknown) => (error instanceof Error && "code" in error ? error.code : null);
async function entry(path: string, record: Intent): Promise<ImageUploadEvidence> {
  try {
    const stat = await lstat(path, { bigint: true });
    if (stat.isSymbolicLink()) return "unsafe-path";
    if (!stat.isFile() || stat.size !== BigInt(record.byteLength)) return "different-content";
    await verifyImageUploadFile(path, record.byteLength, record.sha256);
    return "matching-content";
  } catch (error) {
    if (code(error) === "ENOENT") return "absent";
    if (code(error) === "ELOOP") return "unsafe-path";
    return error instanceof ImageUploadVerificationError ? "different-content" : "unreadable";
  }
}

class UnsafeImagePathError extends Error {}
const pathFailure = (error: unknown): ImageUploadEvidence => {
  const reason = code(error);
  if (error instanceof UnsafeImagePathError || reason === "ELOOP" || reason === "ENOTDIR")
    return "unsafe-path";
  return reason === "ENOENT" ? "absent" : "unreadable";
};

async function readEvidence(root: string, source: Intent, retained: boolean) {
  const both = (state: ImageUploadEvidence) => ({ published: state, temporary: state });
  const record = {
    filename: source.filename,
    byteLength: source.byteLength,
    sha256: source.sha256,
  };
  if (
    !validImageUploadFilename(record.filename) ||
    !Number.isSafeInteger(record.byteLength) ||
    record.byteLength < 1 ||
    record.byteLength > IMAGE_MAX_BYTES ||
    typeof record.sha256 !== "string" ||
    record.sha256.length !== 64 ||
    !/^[a-f0-9]{64}$/.test(record.sha256)
  )
    return both("invalid-record");
  let base: string;
  try {
    base = await realpath(root);
  } catch {
    return both("unreadable");
  }
  const parents: { path: string; stat: BigIntStats }[] = [];
  const directory = async (path: string) => {
    const stat = await lstat(path, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new UnsafeImagePathError();
    parents.push({ path, stat });
  };
  try {
    await directory(base);
    let path = base;
    for (const component of [".kozane", "assets", "images"]) {
      path = join(path, component);
      await directory(path);
    }
  } catch (error) {
    return both(pathFailure(error));
  }
  const images = imageDirectory(base),
    live = join(images, record.filename);
  let published = await entry(live, record);
  const temporary = await entry(join(images, `.upload-${record.filename}`), record);
  if (retained && published === "absent") {
    try {
      const archive = join(images, ".retained");
      await directory(archive);
      published = await entry(join(archive, record.filename), record);
      try {
        await lstat(live);
        published = "different-content";
      } catch (error) {
        if (code(error) !== "ENOENT") published = pathFailure(error);
      }
    } catch (error) {
      published = pathFailure(error);
    }
  }
  try {
    if ((await realpath(root)) !== base) throw new UnsafeImagePathError();
    for (const parent of [...parents].reverse()) {
      const current = await lstat(parent.path, { bigint: true });
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== parent.stat.dev ||
        current.ino !== parent.stat.ino
      )
        throw new UnsafeImagePathError();
    }
  } catch (error) {
    const state = pathFailure(error);
    return both(state === "absent" ? "unsafe-path" : state);
  }
  return { published, temporary };
}

export async function inspectImageUpload(root: string, record: Intent) {
  return readEvidence(root, record, false);
}

/** A retained logical image may already live in the readable archive. Never hide corrupt live bytes. */
export async function inspectRetainedImage(
  root: string,
  record: Intent,
): Promise<ImageUploadEvidence> {
  return (await readEvidence(root, record, true)).published;
}
/** Baseline activation also refuses outstanding upload evidence beside retained bytes. */
export function inspectRetainedImageEvidence(root: string, record: Intent) {
  return readEvidence(root, record, true);
}
