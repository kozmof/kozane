import { closeSync, fstatSync, openSync, readSync, statSync, type BigIntStats } from "node:fs";

interface OpenFile {
  readonly fd: number;
  readonly dev: bigint;
  readonly ino: bigint;
}
const files = new Map<string, OpenFile>();
const same = (file: OpenFile, stat: BigIntStats | undefined) =>
  stat !== undefined && stat.dev === file.dev && stat.ino === file.ino;
const inspect = (path: string) => statSync(path, { bigint: true, throwIfNoEntry: false });

/**
 * Read the start of a database file or its `-shm` file, or return null when it is missing.
 *
 * Never open and close these files anywhere else in a process that has the database open. On
 * POSIX systems, closing any descriptor of a file releases every lock the process holds on it,
 * including the locks of SQLite connections. Another process then sees an unused database and
 * can delete its WAL, and later commits from this process are lost. This function therefore
 * keeps one descriptor for each path until another file takes the path or the file is removed.
 */
export function readLiveDatabaseFile(path: string, length: number): Buffer | null {
  let file = files.get(path);
  if (!file || !same(file, inspect(path))) {
    for (const [known, { fd, ...identity }] of files)
      if (!same({ fd, ...identity }, inspect(known))) {
        files.delete(known);
        closeSync(fd);
      }
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch (error) {
      if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    }
    const { dev, ino } = fstatSync(fd, { bigint: true });
    file = { fd, dev, ino };
    files.set(path, file);
  }
  const buffer = Buffer.alloc(length);
  return buffer.subarray(0, readSync(file.fd, buffer, 0, length, 0));
}
