import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  readActionWorkspaceEnrollment,
  runActionGroup,
} from "@kozane/core/actions";
import { defineActionRegistry } from "../../../core/src/actions/registry.js";
import { migrations } from "@kozane/core/migrations";
import { openDb } from "../db/client.js";
import { serviceWorkspaceFile } from "../db/service-action-host.js";
import type { Tx } from "../db/database.js";
import { runWithCapturedActionImages } from "../lib/server/captured-action-images.js";
import { createDiscoveredActionHistoryImageCapture } from "../lib/server/discovered-action-history-image-capture.js";
import { reserveAssetManifestInTx } from "../db/api/asset-manifest.js";
import { retainImageManifestInTx } from "../lib/server/image-manifest-retention.js";

const input = JSON.parse(readFileSync(0, "utf8"), (_key, value) =>
  value && typeof value === "object"
    ? "fixtureInteger" in value
      ? BigInt(value.fixtureInteger)
      : "fixtureBlob" in value
        ? Buffer.from(value.fixtureBlob, "hex")
        : value
    : value,
);
function literal(value: unknown): string {
  if (value === null) return "NULL";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value))
    return Object.is(value, -0) ? "-0.0" : String(value);
  if (typeof value === "string") return `CAST(X'${Buffer.from(value).toString("hex")}' AS TEXT)`;
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString("hex")}'`;
  throw Error("Unsupported fixture SQL argument");
}
const statements: string[] = input.statements.map(
  (statement: string | { sql: string; args?: unknown[] }) => {
    if (typeof statement === "string") return statement;
    let index = 0;
    const args = statement.args ?? [];
    const text = statement.sql.replace(
      /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|\?/g,
      (token) => (token === "?" ? literal(args[index++]) : token),
    );
    if (index !== args.length) throw Error("Fixture SQL argument count differs");
    return text;
  },
);
const opened = await openDb(input.url);
try {
  const identity = await readActionWorkspaceEnrollment(opened.db);
  const file = serviceWorkspaceFile(opened.db);
  if (!identity || !file)
    throw Error("Captured SQL fixtures require an enrolled managed workspace");
  const id = "fixture:" + randomUUID();
  const registry = defineActionRegistry<{ "fixture.sql": {} }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [migrations.at(-1)!.idx],
    definitions: {
      "fixture.sql": {
        eligibility: "syncable",
        prepare: () => ({}),
        replay: async (_input, { context }) => {
          for (const text of statements) await context.db.run(sql.raw(text));
        },
      },
    },
  });
  await runWithCapturedActionImages({
    root: file.root,
    effectSetId: id,
    capture: createDiscoveredActionHistoryImageCapture(
      {
        id,
        workspaceId: identity.workspaceId,
        deviceId: identity.deviceId,
        epochId: identity.epochId,
        source: "origin",
        hlc: `fixture:${Date.now()}`,
        schemaVersion: migrations.at(-1)!.idx,
      },
      file.root,
    ),
    commitImages: async (tx, publication) => {
      const owner = { kind: "effect-set" as const, id: publication.id };
      await reserveAssetManifestInTx(tx, owner, publication.manifest);
      return [(await retainImageManifestInTx(tx, file.root, owner)).record];
    },
    execute: (hooks) =>
      runActionGroup({
        db: opened.db,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: { id, kind: "fixture.sql", contractVersion: 1, input: {} },
        bindings: createActionBindings({ mode: "record", allocateId: randomUUID, now: () => 1 }),
        createContext: (_actions, db) => ({ db }),
        ...hooks,
      }),
  });
} finally {
  opened.close();
}
