import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import {
  filesystemWriterCapabilities,
  filesystemWriters,
} from "./test-utils/filesystem-writers.js";

it("accounts for every application filesystem writer and taskspace mutation consumer", () => {
  const inventory = JSON.parse(
    readFileSync(resolve("docs/filesystem/action-filesystem-writers.json"), "utf8"),
  ) as {
    path: string;
    boundary: string;
    capabilities: string[];
  }[];
  expect(new Set(inventory.map((entry) => entry.path)).size).toBe(inventory.length);
  expect(filesystemWriters(resolve("packages/kozane/src"))).toEqual(
    Object.fromEntries(inventory.map(({ path, capabilities }) => [path, capabilities])),
  );
  const guide = readFileSync(resolve("docs/filesystem/action-filesystem-coverage.md"), "utf8");
  for (const { boundary } of inventory) {
    expect(boundary).toMatch(/^[a-z]+$/);
    expect(guide).toMatch(new RegExp(`\\|\\s*${boundary}\\s*\\|`));
  }
});

it.each([
  ['import { unlink as remove } from "node:fs/promises"; remove(path)', ["unlink"]],
  ['import filesystem from "fs"; filesystem.promises.rename(a,b)', ["rename"]],
  ['import { promises as filesystem } from "node:fs"; filesystem.unlink(path)', ["unlink"]],
  [
    'import * as fs from "node:fs/promises"; const h = await fs.open(path,"wx"); await h.writeFile(bytes)',
    ["open", "writeFile"],
  ],
  [
    'import {open as openFile} from "node:fs/promises"; const h = await openFile(path,"wx"); await h.write(bytes)',
    ["open", "write"],
  ],
  ['import * as fs from "node:fs/promises"; fs[method](path)', ["computed filesystem access"]],
  [
    'import * as fs from "node:fs/promises"; const {unlink} = fs',
    ["unresolved filesystem reference"],
  ],
  ['const fs = await import("node:fs")', ["dynamic filesystem import"]],
  ['const fs = require("fs")', ["dynamic filesystem import"]],
  [
    'import {writeFileAtomic as write} from "./atomic-write.js"; write(path, bytes)',
    ["writeFileAtomic"],
  ],
  [
    'import {moveTaskspaceDirectory as move} from "./taskspace-directory.js"; move(input)',
    ["moveTaskspaceDirectory"],
  ],
  [
    'import * as disk from "./taskspace-files.js"; disk.writeTaskspaceFile(input)',
    ["writeTaskspaceFile"],
  ],
  ['import {readTaskspaceFile} from "./taskspace-files.js"; readTaskspaceFile(input)', []],
  ['import {readFile} from "node:fs/promises"; await db.write(callback)', []],
])("detects filesystem capabilities in %s", (source, expected) => {
  expect(filesystemWriterCapabilities(source as string)).toEqual(expected);
});
