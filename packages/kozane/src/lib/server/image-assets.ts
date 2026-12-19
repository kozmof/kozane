import { and, eq, inArray, like } from "drizzle-orm";
import { composeWrite } from "../../db/database.js";
import { validPng, validJpeg } from "./raster-validation.js";
import { activeServerProcess } from "./runtime-state.js";
import { readFile, readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { imagePath, IMAGE_MAX_BYTES } from "@kozane/core";
import type { DB, Tx } from "../../db/tx.js";
import { cardTable, partitionTable } from "../../db/schema.js";

import {
  imageDirectory,
  installImageUpload,
  syncImageDirectory,
  verifyImageUploadFile,
} from "./image-upload.js";
import {
  archiveUnusedImage,
  imageCleanupDirectories,
  openImageDeletionRequest,
  queueImageDeletion,
  removeObservedImageFile,
} from "./image-cleanup.js";
import { retainedImageNames, recordedImageAssetsInTx } from "../../db/api/asset-manifest.js";
import {
  lockImageAssetWork,
  pinnedImageNames,
  abandonedImageNames,
} from "../../db/api/image-upload.js";
export { imageDirectory } from "./image-upload.js";
export class ImageValidationError extends Error {}

export async function validateImage(name: string, bytes: Uint8Array): Promise<string> {
  const extension = name.split(".").pop()?.toLowerCase();
  if (!extension || !["jpg", "jpeg", "png", "svg"].includes(extension))
    throw new ImageValidationError("Choose JPEG, PNG, or SVG");
  if (!bytes.length || bytes.length > IMAGE_MAX_BYTES)
    throw new ImageValidationError("Image must be between 1 byte and 10 MiB");
  let valid = false;
  try {
    valid =
      extension === "png"
        ? await validPng(bytes)
        : extension === "svg"
          ? validSvg(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
          : validJpeg(bytes);
  } catch {
    valid = false;
  }
  if (!valid) throw new ImageValidationError("File content does not match its image extension");
  return extension;
}
function validSvg(source: string): boolean {
  // Reject active content and external resources. SVGs are served in a sandbox as well.
  const clean = source
    .replace(/^\uFEFF/, "")
    .replace(/<\?xml[^?]*\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (
    !/^<svg(?:\s|\/?>)/i.test(clean) ||
    /<!|<\s*(?:script|foreignObject)\b|\bon\w+\s*=/i.test(clean)
  )
    return false;
  if (clean.replace(/&(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-f]+);/gi, "").includes("&"))
    return false;
  let decoded: string;
  try {
    decoded = clean.replace(/&([^;]*);/g, (_, entity: string) => {
      const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
      if (named[entity]) return named[entity];
      if (!/^#(?:[0-9]+|x[0-9a-f]+)$/i.test(entity)) throw new Error("Invalid XML entity");
      const value =
        entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      if (!value || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff))
        throw new Error("Invalid XML character");
      return String.fromCodePoint(value);
    });
  } catch {
    return false;
  }
  // Inspect decoded values so character references cannot hide resource URLs.
  const references = decoded
    .replace(/(?:[\w.-]+:)?(?:href|src)\s*=\s*(["'])\s*#[A-Za-z_][\w:.-]*\s*\1/gi, "")
    .replace(/url\(\s*(["']?)#[A-Za-z_][\w:.-]*\1\s*\)/gi, "");
  if (/(?:href|src)\s*=|url\s*\(|@import|\\/i.test(references)) return false;
  const stack: string[] = [];
  let offset = 0;
  let roots = 0;
  const tags = /<([^<>]+)>/g;
  for (const match of clean.matchAll(tags)) {
    if (clean.slice(offset, match.index).includes("<")) return false;
    const token = match[1];
    const closing = /^\/([A-Za-z][\w:.-]*)\s*$/.exec(token);
    if (closing) {
      if (stack.pop() !== closing[1]) return false;
    } else {
      const opening = /^([A-Za-z][\w:.-]*)([\s\S]*?)(\/?)$/.exec(token);
      if (!opening) return false;
      const attributeNames = new Set<string>();
      for (const attribute of opening[2].matchAll(
        /\s+([A-Za-z_:][\w:.-]*)\s*=\s*(?:"[^"<>]*"|'[^'<>]*')/g,
      )) {
        if (attributeNames.has(attribute[1])) return false;
        attributeNames.add(attribute[1]);
      }
      // Attributes must be quoted. Reject unmatched or unquoted fragments.
      if (opening[2].replace(/\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"<>]*"|'[^'<>]*')/g, "").trim())
        return false;
      if (!stack.length && ++roots > 1) return false;
      if (!opening[3]) stack.push(opening[1]);
    }
    offset = match.index! + match[0].length;
  }
  return roots === 1 && stack.length === 0 && clean.slice(offset).trim() === "";
}
export async function storeImage(
  root: string,
  db: DB,
  name: string,
  bytes: Uint8Array,
): Promise<string> {
  const owned = new Uint8Array(bytes);
  const extension = await validateImage(name, owned);
  return installImageUpload(root, db, extension, owned);
}
/** Keep fresh uploads for a day so concurrent card creation cannot lose its image. */
export async function collectUnusedImages(root: string, db: DB, now = Date.now()): Promise<void> {
  if (process.env.KOZANE_MEMORY_MODE === "1" || activeServerProcess(root)?.memory) return;
  await composeWrite(db, async (tx) => {
    await lockImageAssetWork(tx);
    const pins = await pinnedImageNames(tx);
    for (const filename of await retainedImageNames(tx)) pins.add(filename);
    const abandoned = await abandonedImageNames(tx);
    const referenced = new Set(
      (await tx.select({ content: cardTable.content }).from(cardTable)).map((row) =>
        imagePath(row.content),
      ),
    );
    let names: string[];
    let directories: Awaited<ReturnType<typeof imageCleanupDirectories>>;
    try {
      directories = await imageCleanupDirectories(root);
      names = await readdir(directories.images);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    for (const name of names) {
      if (name.startsWith(".upload-")) {
        const filename = name.slice(".upload-".length);
        if (
          !abandoned.has(filename) ||
          pins.has(filename) ||
          referenced.has("/api/images/" + filename)
        )
          continue;
        try {
          const path = join(directories.images, name);
          const entry = await lstat(path, { bigint: true });
          if (entry.isFile() && entry.mtimeMs < BigInt(Math.trunc(now - 86400000))) {
            await removeObservedImageFile(path, entry, async () => {
              if ((await imageCleanupDirectories(root)).images !== directories.images)
                throw new Error("Image cleanup directory changed");
            });
            await syncImageDirectory(directories.images);
          }
        } catch {
          /* Leave unreadable or concurrently removed temporary entries alone. */
        }
        continue;
      }
      const path = "/api/images/" + name;
      if (!imagePath("kozane-image:" + path) || referenced.has(path) || pins.has(name)) continue;
      try {
        await archiveUnusedImage(root, name, now - 86400000);
      } catch {
        /* Preserve collisions, unsafe entries and interrupted archive publication. */
      }
    }
  });
}
export async function readImage(root: string, name: string): Promise<Uint8Array> {
  if (!imagePath("kozane-image:/api/images/" + name)) throw new Error("Invalid image name");
  try {
    return await readFile(join(imageDirectory(root), name));
  } catch (cause) {
    if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "ENOENT") throw cause;
    return readFile(join(imageDirectory(root), ".retained", name));
  }
}

const maintenance = new Map<string, { at: number; running: boolean }>();
/** Opportunistic maintenance must never change the outcome of a committed write. */
export async function maintainImageAssets(root: string, db: DB, now = Date.now()): Promise<void> {
  const previous = maintenance.get(root);
  if (previous && (previous.running || now - previous.at < 60 * 60 * 1000)) return;
  maintenance.set(root, { at: now, running: true });
  try {
    await retryImageDeletions(root, db);
    await collectUnusedImages(root, db, now);
  } catch {
    /* Retry on a later maintenance opportunity. */
  } finally {
    maintenance.set(root, { at: now, running: false });
  }
}

/** Own one host-local deletion attempt outside serialized shared action inputs. */
export function prepareImageDeletion(root: string | null, db: DB) {
  const persistent =
    root && process.env.KOZANE_MEMORY_MODE !== "1" && !activeServerProcess(root)?.memory;
  const before: { id: string; content: string }[] = [];
  const capture = async (
    tx: Tx,
    {
      namespaceId,
      cardIds,
    }: {
      namespaceId: string;
      cardIds?: unknown;
    },
  ) => {
    if (!persistent) return;
    if (
      cardIds !== undefined &&
      (!Array.isArray(cardIds) || !cardIds.every((id) => typeof id === "string"))
    )
      return;
    const ids = cardIds as string[] | undefined;
    if (ids?.length === 0) return;
    for (let offset = 0; offset < (ids?.length ?? 1); offset += 400) {
      before.push(
        ...(await tx
          .select({ id: cardTable.id, content: cardTable.content })
          .from(cardTable)
          .innerJoin(partitionTable, eq(cardTable.partitionId, partitionTable.id))
          .where(
            and(
              eq(partitionTable.namespaceId, namespaceId),
              like(cardTable.content, "kozane-image:/api/images/%"),
              ids ? inArray(cardTable.id, ids.slice(offset, offset + 400)) : undefined,
            ),
          )),
      );
    }
  };
  const complete = async (tx: Tx) => {
    if (persistent) {
      const remaining = new Set<string>();
      for (let offset = 0; offset < before.length; offset += 400) {
        const rows = await tx
          .select({ id: cardTable.id })
          .from(cardTable)
          .where(
            inArray(
              cardTable.id,
              before.slice(offset, offset + 400).map((row) => row.id),
            ),
          );
        for (const row of rows) remaining.add(row.id);
      }
      const paths = new Set(
        before.filter((row) => !remaining.has(row.id)).map((row) => imagePath(row.content)),
      );
      for (const path of paths) if (path) await queueImageDeletion(root, path.split("/").pop()!);
    }
  };
  const committed = async () => {
    if (persistent)
      await retryImageDeletions(root, db).catch((cause) =>
        console.warn("Image cleanup after card deletion failed:", cause),
      );
  };
  return Object.freeze({ capture, complete, committed });
}

/** Capture deleted references under the same writer lock as the deletion. */
export async function withImageDeletion<T>(
  root: string | null,
  db: DB,
  removeCards: (
    tx: Tx,
    capture: (scope: { namespaceId: string; cardIds?: unknown }) => Promise<void>,
  ) => Promise<T>,
): Promise<T> {
  const deletion = prepareImageDeletion(root, db);
  const result = await composeWrite(db, async (tx) => {
    const result = await removeCards(tx, (scope) => deletion.capture(tx, scope));
    await deletion.complete(tx);
    return result;
  });
  await deletion.committed();
  return result;
}

export async function retryImageDeletions(root: string, db: DB): Promise<void> {
  if (process.env.KOZANE_MEMORY_MODE === "1" || activeServerProcess(root)?.memory) return;
  let directories: Awaited<ReturnType<typeof imageCleanupDirectories>>;
  let names: string[];
  try {
    directories = await imageCleanupDirectories(root);
    if (!directories.pending) return;
    names = await readdir(directories.pending);
  } catch (cause) {
    if (cause && typeof cause === "object" && "code" in cause && cause.code === "ENOENT") return;
    throw cause;
  }
  const candidates = names.filter((name) => imagePath("kozane-image:/api/images/" + name));
  for (let offset = 0; offset < candidates.length; offset += 400) {
    const batch = candidates.slice(offset, offset + 400);
    await composeWrite(db, async (tx) => {
      await lockImageAssetWork(tx);
      const pins = await pinnedImageNames(tx);
      for (const filename of await retainedImageNames(tx)) pins.add(filename);
      const abandoned = await abandonedImageNames(tx);
      const identities = new Map(
        (await recordedImageAssetsInTx(tx)).entries.map((entry) => [
          entry.name.slice(".kozane/assets/images/".length),
          entry,
        ]),
      );
      const referenced = new Set(
        (
          await tx
            .selectDistinct({ content: cardTable.content })
            .from(cardTable)
            .where(
              inArray(
                cardTable.content,
                batch.map((name) => "kozane-image:/api/images/" + name),
              ),
            )
        ).map((row) => row.content),
      );
      for (const name of batch) {
        if (referenced.has("kozane-image:/api/images/" + name) || pins.has(name)) continue;
        let request: Awaited<ReturnType<typeof openImageDeletionRequest>>;
        try {
          const current = await imageCleanupDirectories(root);
          if (current.images !== directories.images || current.pending !== directories.pending)
            throw new Error("Image cleanup directory changed");
          const requestPath = join(current.pending!, name);
          request = await openImageDeletionRequest(current.pending!, name);
          if (!request) continue;
          const verifyRequest = async () => {
            const checked = await imageCleanupDirectories(root);
            const entry = await lstat(requestPath, { bigint: true });
            if (
              checked.images !== current.images ||
              checked.pending !== current.pending ||
              checked.retained !== current.retained ||
              !entry.isFile() ||
              entry.isSymbolicLink() ||
              entry.size !== 0n ||
              entry.dev !== request!.identity.dev ||
              entry.ino !== request!.identity.ino ||
              entry.mtimeNs !== request!.identity.mtimeNs ||
              entry.ctimeNs !== request!.identity.ctimeNs
            )
              throw Error("Image deletion request changed");
          };
          const targets = [
            join(current.images, name),
            ...(current.retained ? [join(current.retained, name)] : []),
            ...(abandoned.has(name) ? [join(current.images, `.upload-${name}`)] : []),
          ];
          for (const path of targets) {
            let original;
            try {
              original = await lstat(path, { bigint: true });
            } catch (error) {
              if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
                continue;
              throw error;
            }
            if (original.mtimeNs > request.identity.mtimeNs)
              throw Error("Image deletion target is newer than its request");
            await removeObservedImageFile(path, original, async () => {
              await verifyRequest();
              const expected = identities.get(name);
              if (expected) await verifyImageUploadFile(path, expected.byteLength, expected.sha256);
              await verifyRequest();
            });
          }
          await syncImageDirectory(current.images);
          if (current.retained) await syncImageDirectory(current.retained);
          const finalDirectories = await imageCleanupDirectories(root);
          const finalRequest = await lstat(requestPath, { bigint: true });
          if (
            finalDirectories.images !== current.images ||
            finalDirectories.pending !== current.pending ||
            !finalRequest.isFile() ||
            finalRequest.size !== 0n ||
            finalRequest.dev !== request.identity.dev ||
            finalRequest.ino !== request.identity.ino
          )
            throw new Error("Image deletion request changed");
          for (const path of targets) {
            const exists = await lstat(path).then(
              () => true,
              (error) => {
                if (error.code === "ENOENT") return false;
                throw error;
              },
            );
            if (exists) throw Error("Image deletion target appeared during cleanup");
          }
          await removeObservedImageFile(requestPath, request.identity, verifyRequest);
          await syncImageDirectory(current.pending!);
        } catch (cause) {
          console.warn("Pending image deletion failed:", cause);
        } finally {
          await request?.handle.close();
        }
      }
    });
  }
}
