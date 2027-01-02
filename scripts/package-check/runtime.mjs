import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
export async function checkCoreRuntime({
  repository,
  temporary,
  run,
  installed,
  manifest,
  entries,
}) {
  const publicTypes = readFileSync(resolve(installed, manifest.exports["."].types), "utf8");
  // Each fresh process must initialize the public entry without a prior root import.
  for (const entry of [
    "@kozane/core/database",
    "@kozane/core/services",
    "@kozane/core/schema",
    "@kozane/core/recovery",
    "@kozane/core/actions",
  ])
    run(
      process.execPath,
      ["--input-type=module", "--eval", `await import(${JSON.stringify(entry)})`],
      temporary,
    );
  run(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import assert from "node:assert/strict";
import * as database from "@kozane/core/database";
import * as services from "@kozane/core/services";
import { inventories, namespaces, layers, partitions, scopes, warps, glues, taskspaces, cardBatch, cards } from "@kozane/core/services";
assert.equal(Object.hasOwn(database, "composeWrite"), false);
for (const name of ["inventory", "inventoryRepair"]) {
  const records = database.records[name];
  for (const removed of ["repairInventories", "repairInventoriesInTx"])
    assert.equal(Object.hasOwn(records, removed), false, name + "." + removed);
  assert.equal(typeof records.findInventoryConflicts, "function");
}
assert.deepEqual(Object.keys(database.records.inventoryRepair), ["findInventoryConflicts"]);
assert.equal(database.records.inventory.findInventoryConflicts, database.records.inventoryRepair.findInventoryConflicts);
await assert.rejects(import("@kozane/core/dist/packages/core/src/api/internal/inventory-repair.js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
for (const name of ["addScopeRelInTx", "addScopeRelsInTx", "addScopeMembersInTx", "removeScopeMembersFromNamespaceInTx"])
  assert.equal(Object.hasOwn(database.records.scopeRel, name), false, name);
assert.deepEqual(Object.keys(database.records.scopeRel).sort(), ["getAllCardsByScope", "getCardsByScopeWithPartitionName", "getScopeRelsByCards", "getScopeRelsByNamespace", "addScopeRel", "removeScopeRel", "addScopeRels", "addScopeMembers", "removeScopeMembers", "removeScopeMembersFromNamespace"].sort());
await assert.rejects(import("@kozane/core/dist/packages/core/src/api/internal/scope-rel.js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
for (const [name, methods] of Object.entries({"layer":["deleteLayerCascadingInTx","reorderLayersInTx"],"partition":["deletePartitionCascadingInTx"],"composite":["deletePartitionWithReassignInTx","deleteLayerWithReassignInTx"],"compositeReassign":["deletePartitionWithReassignInTx","deleteLayerWithReassignInTx"]}))
  for (const method of methods) assert.equal(Object.hasOwn(database.records[name], method), false, name + "." + method);
for (const [name, retained] of [
  ["layer", ["getAllLayers", "getLayer", "getDefaultLayer", "addLayer", "reorderLayers", "updateLayerName"]],
  ["partition", ["getAllPartitions", "getPartitionCardCounts", "getPartition", "getDefaultPartition", "addPartition", "updatePartitionName"]],
  ["compositeReassign", ["deletePartitionWithReassign", "deleteLayerWithReassign"]],
]) assert.deepEqual(Object.keys(database.records[name]).sort(), retained.sort(), name);
for (const name of ["layer", "partition", "reassign"])
  await assert.rejects(import("@kozane/core/dist/packages/core/src/api/internal/" + name + ".js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
for (const name of ["deletePartitionWithReassign", "deleteLayerWithReassign"])
  assert.equal(database.records.composite[name], database.records.compositeReassign[name]);
for (const [name, methods] of Object.entries({"card":["addCardInTx","addCardsInTx","reassignPartitionCards","updateCardInTx","updateNamespaceCardPositionsInTx","writeCardPositionsInTx","reassignCardsToPartitionInTx","reassignCardsToLayerInTx","reassignCardsStackOrderInTx"],"composite":["deleteNamespaceCardsInTx","moveCardsToNamespaceInTx","squashNamespaceCardInTx"],"inventory":["addSquashInventoryInTx","deleteInventoryInTx","releaseCardsInTx","refitStoredCardInTx","stowCardsInTx","takeCardsInTx"],"taskspace":["addTaskspaceInTx","updateTaskspaceNameInTx","deleteTaskspaceInTx"],"glue":["dissolveOrphanGlueGroupsInTx","unglueCardsInTx","glueNamespaceCardsInTx","unglueNamespaceCardsInTx"],"scope":["deleteScopeFromNamespaceInTx"],"namespace":["createNamespaceInTx","setDefaultNamespaceInTx","deleteNamespaceInTx"],"cardCreate":["addCardInTx","addCardsInTx"],"cardStacking":["reassignCardsToLayerInTx","reassignCardsStackOrderInTx"],"cardUpdate":["reassignPartitionCards","updateCardInTx","updateNamespaceCardPositionsInTx","writeCardPositionsInTx","reassignCardsToPartitionInTx"],"compositeCards":["deleteNamespaceCardsInTx"],"compositeMove":["moveCardsToNamespaceInTx"],"compositeSquash":["squashNamespaceCardInTx"],"inventoryRows":["addSquashInventoryInTx","deleteInventoryInTx"],"inventorySlots":["writePlacements","releaseCardsInTx"],"inventoryStow":["refitStoredCardInTx","stowCardsInTx","takeCardsInTx"]}))
  for (const method of methods) assert.equal(Object.hasOwn(database.records[name], method), false, name + "." + method);
for (const [name, methods] of Object.entries({"taskspace":["getAllTaskspaceLocalMetadata","getAllTaskspaces","getTaskspacesInNamespace","getTaskspaceInNamespace","addTaskspace","updateTaskspace","updateTaskspaceName","updateTaskspaceLocation","updateTaskspaceLocationInTx","getTaskspace","deleteTaskspace"],"glue":["getGlueRelsByCards","getGlueRelsByNamespace","glueCards","unglueCards","glueNamespaceCards","unglueNamespaceCards"],"scope":["getAllScopes","getScopesInNamespace","getScopeNamespaceUsage","getScopePartitionUsage","getScope","addScope","updateScopeName","deleteScope","deleteScopeFromNamespace"],"namespace":["getAllNamespaces","getNamespace","addNamespace","createNamespace","setDefaultNamespace","deleteNamespace","updateNamespaceName"],"cardCreate":["newCardStamps","addCard","addCards"],"cardStacking":["nextLayerZIndexInTx","reassignCardsToLayer","reassignCardsStackOrder"],"cardUpdate":["updateCard","updateNamespaceCardPositions","reassignCardsToPartition"],"compositeCards":["deleteNamespaceCards"],"compositeMove":["moveCardsToNamespace"],"compositeSquash":["squashNamespaceCard"],"inventoryRows":["getAllInventories","getInventoryCards","getInventoryCardCounts","addInventory","updateInventory","deleteInventory"],"inventorySlots":["SPAN_TEXT","heldFootprints","settledFootprints","mergedPlans","passesSlotMax","withSlots","sizedCards"],"inventoryStow":["stowCards","takeCards"]}))
  assert.deepEqual(Object.keys(database.records[name]).sort(), methods.sort(), name);
for (const [name, methods] of Object.entries(database.records)) {
  const retained = name === "taskspace" ? ["updateTaskspaceLocationInTx"] : ["card", "cardStacking"].includes(name) ? ["nextLayerZIndexInTx"] : [];
  assert.deepEqual(Object.keys(methods).filter(n => n.endsWith("InTx")).sort(), retained, name);
}
for (const path of ["namespace","scope","taskspace","glue","card/create","card/update","card/stacking","inventory/rows","inventory/slots","inventory/stow","composite/cards","composite/move","composite/squash"])
  await assert.rejects(import("@kozane/core/dist/packages/core/src/api/internal/" + path + ".js"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
for (const [name, service] of Object.entries(services))
  if (service && typeof service === "object")
    assert.deepEqual(Object.keys(service).filter(key => key.endsWith("InTx")), [], name);
for (const name of ["repair", "repairInTx"]) assert.equal(Object.hasOwn(inventories, name), false);
for (const [name, service, retained] of [
  ["namespaces", namespaces, ["create", "rename", "remove", "setDefault", "list", "get"]],
  ["layers", layers, ["create", "rename", "remove", "reorder"]],
  ["partitions", partitions, ["create", "rename", "remove"]],
  ["scopes", scopes, ["create", "rename", "remove", "removeWorkspace", "addMembers", "removeMembers", "createArea", "updateArea", "removeArea"]],
  ["warps", warps, ["create", "update", "remove"]],
  ["inventories", inventories, ["create", "update", "remove", "stow", "take"]],
  ["glues", glues, ["create", "remove"]],
  ["taskspaces", taskspaces, ["create", "rename", "remove", "prune", "reattach", "createExact"]],
  ["card-batch", cardBatch, []],
  ["cards", cards, ["create", "update", "updatePositions", "remove", "move", "setLayer", "setPartition", "setStacking", "removeOne", "squash"]],
]) {
  assert.deepEqual(Object.keys(service).sort(), retained.sort(), name);
  await assert.rejects(import("@kozane/core/services/internal/" + name), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
}`,
    ],
    temporary,
  );
  for (const path of [
    "inventory",
    "squash",
    "constants/inventory",
    "tag/syntax",
    "tag/scan",
    "tag/hits",
    "tag/tree",
    "urls",
    "palette",
    "order",
    "constants/limits",
    "constants/domain",
    "byte-length",
    "plain-object",
    "entry-name",
    "error-message",
    "constants/taskspace",
  ]) {
    assert.ok(
      entries.has(`package/dist/packages/core/src/${path}.js`),
      `Missing owned helper: ${path}`,
    );
    if (!entries.has(`package/dist/src/lib/${path}.js`)) continue;
    const compatibility = readFileSync(join(installed, "dist/src/lib", `${path}.js`), "utf8");
    assert.match(
      compatibility,
      /^export \{[\w\s,]*\} from "@kozane\/core";\s*$/,
      `Core must own helper implementation: ${path}`,
    );
  }
  for (const topic of ["canvas", "workspace", "tag"])
    assert.ok(
      entries.has(`package/dist/packages/core/src/constants/${topic}.js`),
      `Missing owned constants: ${topic}`,
    );
  for (const name of ["database-types", "types"]) {
    assert.ok(publicTypes.includes(`"./${name}.js"`), `Missing owned ${name} export`);
    const declaration = readFileSync(
      join(installed, "dist/packages/core/src", `${name}.d.ts`),
      "utf8",
    );
    assert.ok(
      !declaration.includes("/src/"),
      `Domain declarations must use core-owned types: ${name}`,
    );
  }
  writeFileSync(
    join(temporary, "runtime.mjs"),
    readFileSync(join(repository, "scripts/fixtures/core-consumer-runtime.mjs")),
  );
  run(process.execPath, [join(temporary, "runtime.mjs")], temporary);
  const referencePath = join(temporary, "reference.sqlite");
  const referenceClient = createClient({ url: `file:${referencePath}` });
  try {
    await migrate(drizzle(referenceClient), { migrationsFolder: join(repository, "drizzle") });
  } finally {
    referenceClient.close();
  }
  writeFileSync(
    join(temporary, "migrations.mjs"),
    readFileSync(join(repository, "scripts/fixtures/core-consumer-migrations.mjs")),
  );
  console.log(
    run(process.execPath, [join(temporary, "migrations.mjs"), referencePath], temporary).trim(),
  );
  writeFileSync(
    join(temporary, "schema.mjs"),
    readFileSync(join(repository, "scripts/fixtures/core-consumer-schema.mjs")),
  );
  console.log(run(process.execPath, [join(temporary, "schema.mjs")], temporary).trim());
  const oldProducer = join(temporary, "schema48-producer");
  mkdirSync(oldProducer);
  run("tar", [
    "-xzf",
    join(repository, "tests/compatibility/corpus/core-0.2.0-migration48-wasm/producer.tgz"),
    "--strip-components=1",
    "-C",
    oldProducer,
  ]);
  const previousManifest = JSON.parse(readFileSync(join(oldProducer, "package.json"), "utf8"));
  assert.deepEqual(
    previousManifest.dependencies,
    manifest.dependencies,
    "Install separate pinned dependencies if the retained producer differs",
  );
  symlinkSync(join(realpathSync(installed), "../.."), join(oldProducer, "node_modules"), "dir");
  const captureUpgrade = join(temporary, "persistent-capture.mjs");
  writeFileSync(
    captureUpgrade,
    readFileSync(join(repository, "scripts/fixtures/core-consumer-persistent-capture.mjs")),
  );
  console.log(run(process.execPath, [captureUpgrade, oldProducer], temporary).trim());
  writeFileSync(
    join(temporary, "consumer.ts"),
    readFileSync(join(repository, "scripts/fixtures/core-consumer-types.ts")),
  );
  writeFileSync(
    join(temporary, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        types: [],
      },
      files: ["consumer.ts"],
    }),
  );
  run(
    process.execPath,
    [
      join(repository, "node_modules/typescript/bin/tsc"),
      "--project",
      join(temporary, "tsconfig.json"),
    ],
    temporary,
  );
  writeFileSync(
    join(temporary, "drivers.mjs"),
    readFileSync(join(repository, "scripts/fixtures/core-consumer-drivers.mjs")),
  );
  console.log(run(process.execPath, [join(temporary, "drivers.mjs")], temporary).trim());
}
