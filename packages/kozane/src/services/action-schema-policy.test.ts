import { expect, it, vi } from "vitest";
import { migrations } from "../../../core/src/generated/migrations.js";
import { actionSchemaVersions } from "../../../core/src/actions/schema-policy.js";
import {
  createServiceActionRegistry,
  type LocalRecoveryHandlers,
} from "../../../core/src/actions/service-registry.js";

// A later release appends migrations without moving the first supported action epoch.
vi.mock("../../../core/src/generated/migrations.js", async (original) => {
  const actual = await original<typeof import("../../../core/src/generated/migrations.js")>();
  const next = actual.migrations.at(-1)!.idx + 1;
  return {
    ...actual,
    migrations: [
      ...actual.migrations,
      { ...actual.migrations.at(-1)!, idx: next, id: String(next).padStart(4, "0") + "_future" },
    ],
  };
});
it("keeps the released action schema when a later bundled schema is added", () => {
  const recover = async () => {
    throw Error("Unexpected recovery");
  };
  const handlers = {
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  } satisfies LocalRecoveryHandlers;
  const registry = createServiceActionRegistry(handlers);
  const future = migrations.at(-1)!.idx;
  expect(future).toBeGreaterThanOrEqual(50);
  expect(actionSchemaVersions[0]).toBe(49);
  expect(actionSchemaVersions.at(-1)).toBe(future);
  expect(Object.isFrozen(actionSchemaVersions)).toBe(true);
  expect(registry.supportsSchema(49)).toBe(true);
  expect(registry.supportsSchema(future - 1)).toBe(true);
  expect(registry.supportsSchema(future)).toBe(true);
  for (let schema = 0; schema < 49; schema++) expect(registry.supportsSchema(schema)).toBe(false);
  expect(registry.supportsSchema(future + 1)).toBe(false);
});
