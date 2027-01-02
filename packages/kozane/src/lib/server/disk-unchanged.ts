/**
 * Errors known to have left the disk as it was. A local operation that fails with one is settled at
 * once. Any other failure stays pending, because the disk may have changed.
 */
import { errorCode } from "./fs-paths.js";

const unchanged = new WeakSet<object>();

/** Record that the work behind `error` changed nothing on disk. Returns the error to throw. */
export function diskUnchanged<E>(error: E): E {
  if (typeof error === "object" && error !== null) unchanged.add(error);
  return error;
}

/** Withdraw that record, for work that had already changed something before `error`. */
export function diskChanged<E>(error: E): E {
  if (typeof error === "object" && error !== null) unchanged.delete(error);
  return error;
}

export function leftDiskUnchanged(error: unknown): boolean {
  return typeof error === "object" && error !== null && unchanged.has(error);
}

/** Translate an error without losing what it says about the disk. */
export function translated<E>(from: unknown, to: E): E {
  return leftDiskUnchanged(from) ? diskUnchanged(to) : to;
}

/** Run work that only reads. Whatever it throws left the disk unchanged. */
export function readingOnly<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw diskUnchanged(error);
  }
}

export async function readingOnlyAsync<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw diskUnchanged(error);
  }
}

/** Codes with which one `mkdir`, `unlink`, `rename` or exclusive `open` refuses to act. */
const REFUSALS = new Set([
  "EACCES",
  "EEXIST",
  "EISDIR",
  "ELOOP",
  "ENAMETOOLONG",
  "ENOENT",
  "ENOTDIR",
  "ENOTEMPTY",
  "EPERM",
  "EROFS",
]);

/** Make one such call. It either acts completely or, with a refusal code, not at all. */
export function singleChange<T>(change: () => T): T {
  try {
    return change();
  } catch (error) {
    throw REFUSALS.has(errorCode(error) ?? "") ? diskUnchanged(error) : error;
  }
}
