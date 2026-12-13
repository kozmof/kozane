import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { actionContractsV1 } from "../../core/src/actions/contracts.js";
import { actionContractsV2 } from "../../core/src/actions/contracts-v2.js";
import { actionContractsV3 } from "../../core/src/actions/contracts-v3.js";
import { actionContractsV4 } from "../../core/src/actions/contracts-v4.js";
import { actionContractsV5 } from "../../core/src/actions/contracts-v5.js";
import { actionContractsV6 } from "../../core/src/actions/contracts-v6.js";
import { actionContractsV8 } from "../../core/src/actions/contracts-v8.js";
import {
  actionContractsV7,
  type ActionInputsV7,
  type ActionKindV7,
} from "../../core/src/actions/contracts-v7.js";
import { prepareActionInputForContracts } from "../../core/src/actions/invocation.js";
import {
  createServiceActionRegistryV1,
  createServiceActionRegistryV2,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  createServiceActionRegistryV6,
  createServiceActionRegistryV7,
  createServiceActionRegistryV8,
} from "../../core/src/actions/service-registry.js";

const namespace = { namespaceId: "namespace" };
const card = { ...namespace, cardId: "card" };
const layer = { ...namespace, layerId: "layer" };
const partition = { ...namespace, partitionId: "partition" };
const scope = { ...namespace, scopeId: "scope" };
const area = { ...scope, areaId: "area" };
const warp = { ...namespace, warpId: "warp" };
const inventory = { ...namespace, inventoryId: "inventory" };
const taskspace = { ...namespace, taskspaceId: "taskspace" };
const position = { posX: 1, posY: 2 };
const cards = { cardIds: ["card"] };
const name = { name: "Original caller name" };
const samples = {
  "system.compose": { args: {}, body: { children: [] } },
  "system.repair": { args: {}, body: { target: "inventories" } },
  "system.import": {
    args: {},
    body: {
      tables: Object.fromEntries(
        [
          "namespace",
          "scope",
          "scope_area",
          "partition",
          "layer",
          "warp",
          "inventory",
          "taskspace",
          "card",
          "glue",
          "glue_rel",
          "scope_rel",
        ].map((table) => [table, []]),
      ),
    },
  },
  "cards.create": { args: namespace, body: { partitionId: "partition", content: "Original" } },
  "cards.createBatch": {
    args: namespace,
    body: { partitionId: "partition", layerId: "layer", contents: ["Original"] },
  },
  "cards.update": { args: card, body: { content: "Original" } },
  "cards.updatePositions": {
    args: namespace,
    body: { positions: [{ cardId: "card", ...position }] },
  },
  "cards.remove": { args: namespace, body: cards },
  "cards.removeOne": { args: card },
  "cards.move": { args: namespace, body: { ...cards, targetNamespaceId: "destination" } },
  "cards.setLayer": { args: namespace, body: { ...cards, layerId: "layer" } },
  "cards.setPartition": { args: namespace, body: { ...cards, partitionId: "partition" } },
  "cards.setStacking": { args: namespace, body: { ...cards, direction: "front" } },
  "cards.squash": { args: namespace, body: { cardId: "card" } },
  "glues.create": { args: namespace, body: { cardIds: ["first", "second"] } },
  "glues.remove": { args: namespace, body: cards },
  "layers.create": { args: namespace, body: name },
  "layers.rename": { args: layer, body: name },
  "layers.remove": { args: layer },
  "layers.reorder": { args: namespace, body: { layerIds: ["layer"] } },
  "partitions.create": { args: namespace, body: name },
  "partitions.rename": { args: partition, body: name },
  "partitions.remove": { args: partition },
  "scopes.create": { args: namespace, body: name },
  "scopes.rename": { args: scope, body: name },
  "scopes.remove": { args: scope },
  "scopes.addMembers": { args: scope, body: cards },
  "scopes.removeMembers": { args: scope, body: cards },
  "scopes.createArea": { args: scope, body: { ...position, width: 3, height: 4 } },
  "scopes.updateArea": { args: area, body: { ...position, width: 3, height: 4 } },
  "scopes.removeArea": { args: area },
  "scopes.removeWorkspace": { args: { scopeId: "scope" } },
  "warps.create": { args: namespace, body: position },
  "warps.update": { args: warp, body: position },
  "warps.remove": { args: warp },
  "inventories.create": { args: namespace, body: position },
  "inventories.update": { args: inventory, body: name },
  "inventories.remove": { args: inventory },
  "inventories.stow": { args: inventory, body: cards },
  "inventories.take": { args: namespace, body: { cards: [{ cardId: "card" }] } },
  "namespaces.create": { args: {}, body: name },
  "namespaces.rename": { args: namespace, body: name },
  "namespaces.remove": { args: namespace },
  "namespaces.setDefault": { args: namespace },
  "taskspaces.create": { args: namespace, body: { ...name, scopeId: "scope" } },
  "taskspaces.createExact": { args: namespace, body: { ...name, scopeId: null } },
  "taskspaces.rename": { args: taskspace, body: name },
  "taskspaces.remove": { args: taskspace },
  "taskspaces.prune": { args: { taskspaceId: "taskspace" } },
  "taskspaces.reattach": {
    args: { taskspaceId: "taskspace" },
    body: { ...name, namespaceId: null },
  },
  "taskspaces.createFile": { args: taskspace, body: { path: "file.md" } },
  "taskspaces.saveFile": {
    args: taskspace,
    body: { path: "file.md", content: "Original", signature: null },
  },
  "taskspaces.createDirectory": { args: taskspace, body: { path: "directory" } },
  "taskspaces.renameEntry": { args: taskspace, body: { path: "file.md", name: "renamed.md" } },
  "taskspaces.removeEntry": { args: { ...taskspace, path: "file.md" } },
} satisfies ActionInputsV7;

// Construct the real service registries. Recovery callbacks must never run during this audit.
const recovery = {
  recover: async () => {
    throw new Error("Inventory checks must not perform file recovery");
  },
};
const fileRecovery = {
  "taskspaces.createFile": recovery,
  "taskspaces.saveFile": recovery,
  "taskspaces.createDirectory": recovery,
  "taskspaces.renameEntry": recovery,
  "taskspaces.removeEntry": recovery,
};
const versions = [
  {
    contracts: actionContractsV1,
    registry: createServiceActionRegistryV1({
      ...fileRecovery,
      "taskspaces.create": recovery,
      "taskspaces.rename": recovery,
      "taskspaces.remove": recovery,
    }),
  },
  { contracts: actionContractsV2, registry: createServiceActionRegistryV2(fileRecovery) },
  { contracts: actionContractsV3, registry: createServiceActionRegistryV3(fileRecovery) },
  { contracts: actionContractsV4, registry: createServiceActionRegistryV4(fileRecovery) },
  { contracts: actionContractsV5, registry: createServiceActionRegistryV5(fileRecovery) },
  { contracts: actionContractsV6, registry: createServiceActionRegistryV6(fileRecovery) },
  { contracts: actionContractsV7, registry: createServiceActionRegistryV7(fileRecovery) },
  { contracts: actionContractsV8, registry: createServiceActionRegistryV8(fileRecovery) },
];
const firstSchemas = [19, 20, 20, 39, 39, 39, 39, 39];
const rows = readFileSync(resolve("docs/action-contract-inventory.md"), "utf8")
  .split("\n")
  .filter((line) => /^\| `[a-z]+\./.test(line))
  .map((line) => {
    const [kind, first, routing, body, eligibility, handler] = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    return {
      kind: kind.replaceAll("`", ""),
      first: Number(first),
      routing: routing ? routing.split(", ") : [],
      body: body !== "none",
      eligibility,
      handler,
    };
  });

it("documents each registered kind once with its first version, envelope and handler", () => {
  const kinds = Object.keys(actionContractsV8).sort();
  expect(rows.map((row) => row.kind).sort()).toEqual(kinds);
  expect(Object.keys(samples).sort()).toEqual(kinds);
  for (const row of rows) {
    const kind = row.kind as ActionKindV7;
    const sample = samples[kind];
    expect(row.first, kind).toBe(
      versions.findIndex(({ contracts }) => Object.hasOwn(contracts, kind)) + 1,
    );
    expect(row.routing.slice().sort(), kind).toEqual(Object.keys(sample.args).sort());
    expect(row.body, kind).toBe(Object.hasOwn(sample, "body"));
    expect(row.eligibility, kind).toBe(actionContractsV8[kind]);
    expect(row.handler, kind).not.toBe("");
  }
});

describe.each(versions)("contract version $registry.contractVersion", ({ contracts, registry }) => {
  it("supports the complete audited schema range and refuses both boundaries", () => {
    const first = firstSchemas[registry.contractVersion - 1];
    expect(registry.supportsSchema(first - 1)).toBe(false);
    for (let schema = first; schema <= 46; schema++)
      expect(registry.supportsSchema(schema), `schema ${schema}`).toBe(true);
    expect(registry.supportsSchema(47)).toBe(false);
  });

  it("admits complete original envelopes and preserves historical handler eligibility", () => {
    expect(registry.supportsSchema(45)).toBe(true);
    for (const [kind, input] of Object.entries(samples) as [
      ActionKindV7,
      ActionInputsV7[ActionKindV7],
    ][]) {
      const prepare = () => prepareActionInputForContracts(kind, input, contracts);
      if (!Object.hasOwn(contracts, kind)) {
        expect(prepare, kind).toThrow("Unknown action kind");
        expect(() => registry.assertSyncable(kind), kind).toThrow("Unknown action kind");
        continue;
      }
      expect(prepare(), kind).toEqual(input);
      if (contracts[kind as keyof typeof contracts] === "syncable")
        expect(() => registry.assertSyncable(kind), kind).not.toThrow();
      else expect(() => registry.assertSyncable(kind), kind).toThrow("local-only");
    }
  });

  it("refuses missing, extra and mistyped routing and body presence for every admitted kind", () => {
    for (const [kind, input] of Object.entries(samples) as [
      ActionKindV7,
      ActionInputsV7[ActionKindV7],
    ][]) {
      if (!Object.hasOwn(contracts, kind)) continue;
      const refuse = (value: unknown) =>
        expect(() => prepareActionInputForContracts(kind, value, contracts), kind).toThrow();
      refuse(null);
      refuse({ ...input, args: null });
      refuse({ ...input, args: [] });
      refuse({ ...input, args: { ...input.args, extra: "unrecorded" } });
      refuse({ ...input, keepalive: true });
      const { args, ...withoutArgs } = input;
      refuse(withoutArgs);
      for (const key of Object.keys(args)) {
        const missing = { ...args } as Record<string, unknown>;
        delete missing[key];
        refuse({ ...input, args: missing });
        refuse({ ...input, args: { ...args, [key]: 1 } });
      }
      const changedBody = { ...input } as { args: object; body?: unknown };
      if (Object.hasOwn(input, "body")) delete changedBody.body;
      else changedBody.body = {};
      refuse(changedBody);
    }
  });
});
