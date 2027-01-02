/** Bind recovery CLI work to one persistent destination and its trusted expectations. */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { brandDb } from "../../db/tx.js";
import * as schema from "../../db/schema.js";
import type { StagedRecoveryBundleReadOptions } from "../../lib/server/staged-recovery-bundle.js";
import { dbPath, dbUrl } from "./config.js";
import { requireWorkspace } from "./workspace.js";
import { readRecoveryInspectionExpectations } from "./recovery-expectations.js";

export async function withRecoveryDestination<T>(
  file: string,
  access: "inspect" | "activate",
  work: (options: StagedRecoveryBundleReadOptions, assertIdentity: () => void) => Promise<T>,
): Promise<T> {
  const trusted = readRecoveryInspectionExpectations(file);
  const { root } = requireWorkspace();
  const paths = [root, join(root, ".kozane"), dbPath(root)];
  const identities = paths.map((path, index) => {
    const stat = lstatSync(path, { bigint: true });
    if (stat.isSymbolicLink() || (index < 2 ? !stat.isDirectory() : !stat.isFile()))
      throw Error("Recovery requires regular workspace directories and database");
    return stat;
  });
  const assertIdentity = () => {
    for (const [index, path] of paths.entries()) {
      const current = lstatSync(path, { bigint: true });
      if (
        current.isSymbolicLink() ||
        current.dev !== identities[index].dev ||
        current.ino !== identities[index].ino ||
        (index < 2 ? !current.isDirectory() : !current.isFile())
      )
        throw Error("Recovery workspace or database identity changed");
    }
    trusted.assertUnchanged();
  };
  const client = createClient({ url: dbUrl(root) });
  try {
    assertIdentity();
    const destination = brandDb(drizzle(client, { schema }));
    const db = createDatabaseAdapter(new Proxy(destination, {}), {
      read: async (read) => {
        assertIdentity();
        const result = await withReadTx(destination, async (tx) => {
          assertIdentity();
          const value = await read(tx as unknown as DatabaseHandle);
          assertIdentity();
          return value;
        });
        assertIdentity();
        return result;
      },
      write: async (write) => {
        if (access !== "activate") throw Error("Recovery inspection attempted a write");
        assertIdentity();
        const result = await withTx(destination, async (tx) => {
          assertIdentity();
          const value = await write(tx);
          assertIdentity();
          return value;
        });
        assertIdentity();
        return result;
      },
    });
    const result = await work({ ...trusted.expectations, root, db }, assertIdentity);
    assertIdentity();
    return result;
  } finally {
    client.close();
  }
}
