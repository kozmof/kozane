import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspectCoreGraph } from "./client-package/core-graph.mjs";
const flag = "--experimental-import-meta-resolve";
if (!process.execArgv.includes(flag)) {
  execFileSync(process.execPath, [flag, ...process.argv.slice(1)], { stdio: "inherit" });
} else {
  const root = resolve(
    process.argv[2] ?? fileURLToPath(new URL("../packages/kozane", import.meta.url)),
  );
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const expected = pkg.dependencies["@kozane/core"].replace(/^workspace:/, "");
  assert.match(expected, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
  const parent = pathToFileURL(join(root, "package.json")).href;
  const coreUrl = import.meta.resolve("@kozane/core", parent);
  const core = await import(coreUrl);
  const database = await import(import.meta.resolve("@kozane/core/database", parent));
  const schema = await import(import.meta.resolve("@kozane/core/schema", parent));
  const services = await import(import.meta.resolve("@kozane/core/services", parent));
  const clientUrl = import.meta.resolve("@kozane/client", parent);
  const client = await import(clientUrl);
  const expectedClient = pkg.dependencies["@kozane/client"].replace(/^workspace:/, "");
  assert.match(expectedClient, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
  inspectCoreGraph(root, { core: expected, client: expectedClient });
  const clientCoreUrl = import.meta.resolve("@kozane/core", clientUrl);
  assert.equal(clientCoreUrl, coreUrl, "Node app and client resolve different core entries");
  assert.equal(await import(clientCoreUrl), core);
  assert.equal(client.CARD_WIDTH_RANGE, core.CARD_WIDTH_RANGE);
  const identityError = new core.ValidationError("Node core/client identity");
  const httpClient = new client.HttpClient({
    capabilities: {
      writable: true,
      persistent: false,
      taskspaces: false,
      externalWrites: false,
      auth: false,
    },
    fetcher: async () => {
      throw new Error("Identity probe must not dispatch");
    },
  });
  await assert.rejects(
    httpClient.cards.update(
      "n",
      "c",
      new Proxy(
        { width: 1 },
        {
          getPrototypeOf() {
            throw identityError;
          },
        },
      ),
    ),
    (error) =>
      error instanceof client.ClientError &&
      error.code === "validation" &&
      error.message === identityError.message,
  );
  let clientRoot = dirname(fileURLToPath(clientUrl));
  for (;;) {
    try {
      const found = JSON.parse(readFileSync(join(clientRoot, "package.json"), "utf8"));
      if (found.name === "@kozane/client") {
        assert.equal(found.version, expectedClient);
        break;
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const next = dirname(clientRoot);
    assert.notEqual(next, clientRoot, "Cannot locate installed client manifest");
    clientRoot = next;
  }
  let coreRoot = dirname(fileURLToPath(coreUrl));
  for (;;) {
    try {
      const found = JSON.parse(readFileSync(join(coreRoot, "package.json"), "utf8"));
      if (found.name === "@kozane/core") {
        assert.equal(found.version, expected);
        break;
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const next = dirname(coreRoot);
    assert.notEqual(next, coreRoot, "Cannot locate installed core manifest");
    coreRoot = next;
  }
  const legacy = async (path) => import(pathToFileURL(join(root, "dist", path)).href);
  const legacyDb = await legacy("db/database.js");
  const legacySchema = await legacy("db/schema.js");
  const legacyErrors = await legacy("services/errors.js");
  const legacyUtils = await legacy("db/api/utils.js");
  const legacyFailures = await legacy("db/failures.js");
  const legacyServices = await legacy("services/index.js");
  for (const [name, value] of Object.entries(await legacy("lib/ui-config.js")))
    assert.equal(value, client[name], `Node UI configuration must use public client: ${name}`);
  for (const path of ["lib/warp-list.js", "lib/tag/truncation.js", "lib/constants/map.js"])
    for (const [name, value] of Object.entries(await legacy(path)))
      assert.equal(value, client[name], `Node reader helper must use public client: ${name}`);
  assert.equal(
    (await legacy("lib/constants/tag.js")).TAG_HITS_SHOWN_MAX,
    client.TAG_HITS_SHOWN_MAX,
  );
  const canvas = await legacy("lib/constants/canvas.js");
  for (const name of [
    "ARROW_KEYS",
    "SCOPE_AREA_DRAW_MIN",
    "DRAG_THRESHOLD",
    "ZOOM_MIN",
    "ZOOM_MAX",
    "clampZoom",
  ])
    assert.equal(
      canvas[name],
      client[name],
      `Node gesture constant must use public client: ${name}`,
    );
  for (const [name, entries] of Object.entries(database.records)) {
    const path = name
      .replace(
        /^(card|composite|inventory)([A-Z])/,
        (_, group, letter) => `${group}/${letter.toLowerCase()}`,
      )
      .replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    const aliases = await legacy(`db/api/${path}.js`);
    assert.deepEqual(
      Object.keys(aliases).sort(),
      Object.keys(entries).sort(),
      `Node table exports differ: ${name}`,
    );
    if (name === "inventory" || name === "inventoryRepair") {
      for (const removed of ["repairInventories", "repairInventoriesInTx"]) {
        assert.equal(Object.hasOwn(aliases, removed), false, name + "." + removed);
        assert.equal(Object.hasOwn(entries, removed), false, name + "." + removed);
      }
      assert.equal(typeof aliases.findInventoryConflicts, "function");
    }
    if (name === "scopeRel")
      for (const removed of [
        "addScopeRelInTx",
        "addScopeRelsInTx",
        "addScopeMembersInTx",
        "removeScopeMembersFromNamespaceInTx",
      ]) {
        assert.equal(Object.hasOwn(aliases, removed), false, name + "." + removed);
        assert.equal(Object.hasOwn(entries, removed), false, name + "." + removed);
      }
    for (const removed of {
      layer: ["deleteLayerCascadingInTx", "reorderLayersInTx"],
      partition: ["deletePartitionCascadingInTx"],
      composite: ["deletePartitionWithReassignInTx", "deleteLayerWithReassignInTx"],
      compositeReassign: ["deletePartitionWithReassignInTx", "deleteLayerWithReassignInTx"],
    }[name] ?? []) {
      assert.equal(Object.hasOwn(aliases, removed), false, name + "." + removed);
      assert.equal(Object.hasOwn(entries, removed), false, name + "." + removed);
    }
    for (const removed of {
      card: [
        "addCardInTx",
        "addCardsInTx",
        "reassignPartitionCards",
        "updateCardInTx",
        "updateNamespaceCardPositionsInTx",
        "writeCardPositionsInTx",
        "reassignCardsToPartitionInTx",
        "reassignCardsToLayerInTx",
        "reassignCardsStackOrderInTx",
      ],
      composite: [
        "deleteNamespaceCardsInTx",
        "moveCardsToNamespaceInTx",
        "squashNamespaceCardInTx",
      ],
      inventory: [
        "addSquashInventoryInTx",
        "deleteInventoryInTx",
        "releaseCardsInTx",
        "refitStoredCardInTx",
        "stowCardsInTx",
        "takeCardsInTx",
      ],
      taskspace: ["addTaskspaceInTx", "updateTaskspaceNameInTx", "deleteTaskspaceInTx"],
      glue: [
        "dissolveOrphanGlueGroupsInTx",
        "unglueCardsInTx",
        "glueNamespaceCardsInTx",
        "unglueNamespaceCardsInTx",
      ],
      scope: ["deleteScopeFromNamespaceInTx"],
      namespace: ["createNamespaceInTx", "setDefaultNamespaceInTx", "deleteNamespaceInTx"],
      cardCreate: ["addCardInTx", "addCardsInTx"],
      cardStacking: ["reassignCardsToLayerInTx", "reassignCardsStackOrderInTx"],
      cardUpdate: [
        "reassignPartitionCards",
        "updateCardInTx",
        "updateNamespaceCardPositionsInTx",
        "writeCardPositionsInTx",
        "reassignCardsToPartitionInTx",
      ],
      compositeCards: ["deleteNamespaceCardsInTx"],
      compositeMove: ["moveCardsToNamespaceInTx"],
      compositeSquash: ["squashNamespaceCardInTx"],
      inventoryRows: ["addSquashInventoryInTx", "deleteInventoryInTx"],
      inventorySlots: ["writePlacements", "releaseCardsInTx"],
      inventoryStow: ["refitStoredCardInTx", "stowCardsInTx", "takeCardsInTx"],
    }[name] ?? []) {
      assert.equal(Object.hasOwn(aliases, removed), false, name + "." + removed);
      assert.equal(Object.hasOwn(entries, removed), false, name + "." + removed);
    }
    const retainedTransactions =
      name === "taskspace"
        ? ["updateTaskspaceLocationInTx"]
        : ["card", "cardStacking"].includes(name)
          ? ["nextLayerZIndexInTx"]
          : [];
    assert.deepEqual(
      Object.keys(entries)
        .filter((n) => n.endsWith("InTx"))
        .sort(),
      retainedTransactions,
      name,
    );
    for (const [key, value] of Object.entries(aliases))
      assert.equal(value, entries[key], `Node table helper must use public core: ${name}.${key}`);
  }
  for (const path of [
    "lib/inventory.js",
    "lib/squash.js",
    "lib/constants/inventory.js",
    "lib/tag/syntax.js",
    "lib/tag/scan.js",
    "lib/tag/hits.js",
    "lib/tag/tree.js",
    "lib/urls.js",
    "lib/palette.js",
    "lib/order.js",
    "lib/constants/limits.js",
    "lib/constants/domain.js",
    "lib/byte-length.js",
    "lib/plain-object.js",
    "lib/entry-name.js",
    "lib/error-message.js",
    "lib/constants/taskspace.js",
  ]) {
    for (const [name, value] of Object.entries(await legacy(path)))
      assert.equal(value, core[name], `Node helper must use public core: ${name}`);
  }
  for (const [path, names] of [
    ["canvas", ["CANVAS_W", "CANVAS_H", "SCOPE_AREA_MIN_SIZE", "clamp", "WARP_HINT_MAX_CHARS"]],
    ["workspace", ["PATH_KINDS", "DEFAULT_LAYER_NAME", "DEFAULT_PARTITION_NAME"]],
    [
      "tag",
      [
        "TAG_SIGIL",
        "TAG_SEGMENT_CHARS_MAX",
        "TAG_LEVELS_MAX",
        "TAG_EXCERPT_CHARS_MAX",
        "TAG_CARD_HITS_MAX",
        "TAG_CARD_ROWS_PAGE",
      ],
    ],
  ]) {
    const aliases = await legacy(`lib/constants/${path}.js`);
    for (const name of names)
      assert.equal(aliases[name], core[name], `Node constant must use public core: ${name}`);
  }
  assert.equal(schema.PATH_KINDS, core.PATH_KINDS);
  for (const name of [
    "cards",
    "glues",
    "layers",
    "partitions",
    "scopes",
    "warps",
    "inventories",
    "namespaces",
    "taskspaces",
    "snapshot",
    "tags",
    "map",
    "warpDirectory",
    "cardBatch",
    "validation",
    "guards",
    "rejection",
  ]) {
    assert.equal(legacyServices[name], services[name]);
    const filename = name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    const aliases = await legacy(`services/${filename}.js`);
    if (name === "inventories")
      for (const removed of ["repair", "repairInTx"]) {
        assert.equal(Object.hasOwn(aliases, removed), false);
        assert.equal(Object.hasOwn(services.inventories, removed), false);
      }
    const removedHandlers =
      {
        namespaces: ["createInTx", "renameInTx", "removeInTx", "setDefaultInTx"],
        layers: ["createInTx", "renameInTx", "removeInTx", "reorderInTx"],
        partitions: ["createInTx", "renameInTx", "removeInTx"],
        scopes: [
          "createInTx",
          "renameInTx",
          "removeInTx",
          "removeWorkspaceInTx",
          "addMembersInTx",
          "removeMembersInTx",
          "createAreaInTx",
          "updateAreaInTx",
          "removeAreaInTx",
        ],
        warps: ["createInTx", "updateInTx", "removeInTx"],
        inventories: ["createInTx", "updateInTx", "removeInTx", "stowInTx", "takeInTx"],
        glues: ["createInTx", "removeInTx"],
        taskspaces: [
          "createInTx",
          "renameInTx",
          "removeInTx",
          "pruneInTx",
          "reattachInTx",
          "createExactInTx",
        ],
        cardBatch: ["createInTx"],
        cards: [
          "createInTx",
          "updateInTx",
          "updatePositionsInTx",
          "removeInTx",
          "moveInTx",
          "setLayerInTx",
          "setPartitionInTx",
          "setStackingInTx",
          "removeOneInTx",
          "squashInTx",
        ],
      }[name] ?? [];
    for (const key of removedHandlers) {
      assert.equal(Object.hasOwn(aliases, key), false, `${name}.${key} application alias`);
      assert.equal(Object.hasOwn(services[name], key), false, `${name}.${key} core export`);
    }
    for (const [key, value] of Object.entries(aliases)) {
      if (name === "cards" && ["create", "update", "remove", "removeOne"].includes(key)) {
        // Node card adapters own action boundaries and host-local completion.
        assert.equal(typeof value, "function");
        assert.notEqual(value, services[name][key]);
      } else if (
        (name === "cards" &&
          ["updatePositions", "setLayer", "setPartition", "setStacking", "move", "squash"].includes(
            key,
          )) ||
        (name === "taskspaces" && ["create", "rename", "remove"].includes(key)) ||
        (name === "namespaces" && ["create", "rename", "remove", "setDefault"].includes(key)) ||
        (name === "layers" && ["create", "rename", "remove", "reorder"].includes(key)) ||
        (name === "partitions" && ["create", "rename", "remove"].includes(key)) ||
        (name === "warps" && ["create", "update", "remove"].includes(key)) ||
        (name === "inventories" && ["create", "update", "remove", "stow", "take"].includes(key)) ||
        (name === "glues" && ["create", "remove"].includes(key)) ||
        (name === "scopes" &&
          [
            "create",
            "rename",
            "remove",
            "addMembers",
            "removeMembers",
            "createArea",
            "updateArea",
            "removeArea",
          ].includes(key))
      ) {
        // HTTP resource adapters prepare roots through the public action registry.
        assert.equal(typeof value, "function");
        assert.notEqual(value, services[name][key]);
      } else assert.equal(value, services[name][key]);
    }
  }
  const nodeCards = await legacy("services/cards.js");
  const actions = await import(import.meta.resolve("@kozane/core/actions", parent));
  const { SQLiteSyncDialect } = await import(
    import.meta.resolve("drizzle-orm/sqlite-core", parent)
  );
  const cardProbeDialect = new SQLiteSyncDialect();
  const enrollmentSchemaRead =
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='action_workspace_enrollment'";
  const enrollmentRead = "SELECT 1 FROM action_workspace_enrollment LIMIT 1";
  const maintenanceSchemaRead =
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='action_workspace_transition'";
  const recoverySchemaRead =
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='recovery_epoch_activation'";
  function createCardProbe(state) {
    const reads = [];
    const cardProbeHandle = {
      query: {},
      ...Object.fromEntries(
        ["select", "selectDistinct", "all", "get", "insert", "update", "delete", "run"].map(
          (name) => [
            name,
            () => {
              throw new Error("Card admission and validation must precede application SQL");
            },
          ],
        ),
      ),
      values(query) {
        // Admission can inspect enrollment before domain validation. Keep every
        // application read and write forbidden in this package identity probe.
        const statement = cardProbeDialect.sqlToQuery(query.getSQL());
        assert.deepEqual(statement.params, []);
        assert.ok(
          [
            enrollmentSchemaRead,
            enrollmentRead,
            maintenanceSchemaRead,
            recoverySchemaRead,
          ].includes(statement.sql),
          `Unexpected card probe SQL: ${statement.sql}`,
        );
        reads.push(statement.sql);
        if ([maintenanceSchemaRead, recoverySchemaRead].includes(statement.sql)) return [];
        if (statement.sql === enrollmentSchemaRead) return state === "historical" ? [] : [[1]];
        assert.notEqual(state, "historical");
        return state === "enrolled" ? [[1]] : [];
      },
    };
    const cardProbeDb = database.createDatabaseAdapter(cardProbeHandle, {
      read: async () => {
        throw new Error("Unexpected card probe read boundary");
      },
      write: (operation) => operation(cardProbeHandle),
    });
    return { db: cardProbeDb, reads };
  }
  for (const state of ["historical", "unenrolled", "enrolled"]) {
    const { db: cardProbeDb, reads } = createCardProbe(state);
    for (const method of ["create", "update"]) {
      reads.length = 0;
      const invalid = { partitionId: "partition", content: 7 };
      Object.defineProperty(invalid, "content", {
        enumerable: true,
        get() {
          throw Error("Card input getter must not execute");
        },
      });
      const args = [
        database.createServiceContext(),
        "namespace",
        ...(method === "update" ? ["card"] : []),
      ];
      await assert.rejects(
        () => nodeCards[method](cardProbeDb, ...args, invalid),
        (error) => error instanceof core.ValidationError,
        `Node card adapter must preserve public core error identity: ${method} (${state})`,
      );
      assert.deepEqual(reads, [], "Prepared application inputs fail before SQL");
      await assert.rejects(
        () =>
          services.cards[method](cardProbeDb, ...args, { partitionId: "partition", content: 7 }),
        (error) =>
          error instanceof
          (state === "enrolled" ? actions.ActionScopeRequiredError : core.ValidationError),
        `Public core card service must preserve admission before validation: ${method} (${state})`,
      );
      assert.deepEqual(
        [...new Set(reads)],
        state === "historical"
          ? [enrollmentSchemaRead]
          : state === "enrolled"
            ? [enrollmentSchemaRead, maintenanceSchemaRead, enrollmentRead]
            : [enrollmentSchemaRead, maintenanceSchemaRead, enrollmentRead, recoverySchemaRead],
      );
    }
  }

  const { db: cardProbeDb, reads: hostProbeReads } = createCardProbe("unenrolled");
  for (const [family, methods] of [
    ["Layer", ["create", "rename", "remove", "reorder"]],
    ["Partition", ["create", "rename", "remove"]],
    ["Warp", ["create", "update", "remove"]],
    ["Inventory", ["create", "update", "remove", "stow", "take"]],
    ["Glue", ["create", "remove"]],
    ["Namespace", ["create", "rename", "remove", "setDefault"]],
    ["Taskspace", ["create", "rename", "remove"]],
    [
      "Card",
      [
        "create",
        "update",
        "remove",
        "removeOne",
        "updatePositions",
        "setLayer",
        "setPartition",
        "setStacking",
        "move",
        "squash",
      ],
    ],
    [
      "Scope",
      [
        "create",
        "rename",
        "remove",
        "addMembers",
        "removeMembers",
        "createArea",
        "updateArea",
        "removeArea",
      ],
    ],
  ]) {
    const resource = family === "Inventory" ? "inventories" : `${family.toLowerCase()}s`;
    const nodeServices = await legacy(`services/${resource}.js`);
    for (const method of methods) {
      let body = { name: "Draft" };
      if (method === "reorder") body = { layerIds: ["layer"] };
      else if (family === "Warp") body = { posX: 10, posY: 20 };
      else if (family === "Glue") body = { cardIds: ["card", "other-card"] };
      else if (family === "Inventory")
        body =
          method === "stow"
            ? { cardIds: ["card"], slot: 3 }
            : method === "take"
              ? { cards: [{ cardId: "card" }] }
              : { name: "Draft", posX: 10, posY: 20 };
      if (family === "Card") {
        body =
          method === "create"
            ? { partitionId: "partition", content: "Draft" }
            : method === "remove"
              ? { cardIds: ["card"] }
              : method === "update"
                ? { content: "Draft" }
                : method === "squash"
                  ? { cardId: "card" }
                  : method === "move"
                    ? { cardIds: ["card"], targetNamespaceId: "other-namespace" }
                    : method === "updatePositions"
                      ? { positions: [{ cardId: "card", posX: 10, posY: 20 }] }
                      : method === "setLayer"
                        ? { cardIds: ["card"], layerId: "layer" }
                        : method === "setPartition"
                          ? { cardIds: ["card"], partitionId: "partition" }
                          : { cardIds: ["card"], direction: "front" };
      }
      if (family === "Taskspace" && method === "create") body = { name: "Draft", scopeId: "scope" };
      if (family === "Scope") {
        if (method.endsWith("Members")) body = { cardIds: ["card"] };
        else if (method.endsWith("Area")) body = { posX: 10, posY: 20, width: 300, height: 400 };
      }
      const routeArgs =
        family === "Namespace"
          ? method === "create"
            ? []
            : ["namespace"]
          : family === "Scope"
            ? method === "create"
              ? []
              : [
                  "namespace",
                  "scope",
                  ...(["updateArea", "removeArea"].includes(method) ? ["area"] : []),
                ]
            : [
                "namespace",
                ...(family !== "Glue" &&
                ((method === "removeOne" && family === "Card") ||
                  (["rename", "update", "remove", "stow"].includes(method) &&
                    !(family === "Card" && method === "remove")))
                  ? [family.toLowerCase()]
                  : []),
              ];
      const args = [
        cardProbeDb,
        database.createServiceContext(),
        ...routeArgs,
        ...((method === "remove" && !["Glue", "Card"].includes(family)) ||
        method === "removeOne" ||
        method === "setDefault" ||
        method === "removeArea"
          ? []
          : [body]),
      ];
      await assert.rejects(
        () => nodeServices[method](...args),
        /Managed service writes require an enrolled action host/,
        `Node ${family.toLowerCase()} adapter must require an enrolled host before SQL: ${method}`,
      );
      assert.deepEqual(hostProbeReads, [], "Missing action host must reject before SQL");
    }
  }
  assert.equal(
    (await legacy("services/context.js")).createServiceContext,
    database.createServiceContext,
  );
  assert.equal(legacyDb.createDatabaseAdapter, database.createDatabaseAdapter);
  assert.equal(legacyDb.withTx, database.withTx);
  assert.equal(legacyDb.withReadTx, database.withReadTx);
  assert.equal(legacySchema.cardTable, schema.cardTable);
  assert.equal(legacyFailures.normalizeDatabaseFailure, database.normalizeDatabaseFailure);
  for (const name of [
    "ValidationError",
    "ConflictError",
    "LimitError",
    "UnavailableError",
    "NotFoundError",
    "DefaultPartitionError",
    "DefaultLayerError",
  ])
    assert.equal(legacyErrors[name], core[name]);
  for (const name of ["NotFoundError", "DefaultPartitionError", "DefaultLayerError"])
    assert.equal(legacyUtils[name], core[name]);
  const handle = {
    query: {},
    ...Object.fromEntries(
      ["select", "selectDistinct", "all", "get", "values"].map((method) => [
        method,
        function () {
          return this;
        },
      ]),
    ),
  };
  const db = legacyDb.createDatabaseAdapter(handle, {
    read: (operation) => operation(handle),
    write: (operation) => operation(handle),
  });
  await database.withReadTx(db, async (tx) => {
    assert.notEqual(tx, handle);
    assert.ok(Object.isFrozen(tx));
    assert.equal(tx.query, handle.query);
    for (const method of ["select", "selectDistinct", "all", "get", "values"])
      assert.equal(tx[method](), handle, "Read methods retain their database receiver");
    assert.equal(tx.insert, undefined);
    assert.equal(tx.transaction, undefined);
  });
  await legacyDb.withTx(db, async (tx) => {
    assert.notEqual(tx, handle);
    assert.equal(tx.query, handle.query);
    for (const method of ["select", "selectDistinct", "all", "get", "values"])
      assert.equal(tx[method](), handle, "Write methods retain their database receiver");
  });
  assert.throws(() => legacyDb.createServiceContext({ contentMax: 0 }), core.ValidationError);
  console.log("Node package uses the expected public core runtime and client UI configuration.");
}
