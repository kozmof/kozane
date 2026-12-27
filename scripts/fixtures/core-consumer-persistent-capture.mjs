import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import * as database from "@kozane/core/database";
import * as actions from "@kozane/core/actions";
import * as recovery from "@kozane/core/recovery";
import * as migrations from "@kozane/core/migrations";

// Exercise a real enrolled producer, without rebuilding old authority using new code.
const previous = async (entry) =>
  import(pathToFileURL(join(process.argv[2], "dist/packages/core/src", `${entry}.js`)));
const old = {
  database: await previous("database"),
  actions: await previous("actions"),
  migrations: await previous("migrations"),
};
assert.equal(old.migrations.migrations.at(-1).idx, 48);
const engines = [];
function open(api, engine = new DatabaseSync(":memory:")) {
  if (!engines.includes(engine)) engines.push(engine);
  const query = (statement, args = []) => {
    const prepared = engine.prepare(statement);
    prepared.setReturnArrays(true);
    return prepared.all(...args);
  };
  const handle = drizzle(async (statement, args, method) => {
    const rows = query(statement, args);
    return { rows: method === "get" ? rows[0] : rows };
  });
  const transaction = async (begin, operation) => {
    engine.exec(begin);
    try {
      const result = await operation(handle);
      engine.exec("COMMIT");
      return result;
    } catch (error) {
      engine.exec("ROLLBACK");
      throw error;
    }
  };
  const db = api.createDatabaseAdapter(handle, {
    read: (operation) => transaction("BEGIN DEFERRED", operation),
    write: (operation) => transaction("BEGIN IMMEDIATE", operation),
    migrate: async (prepare) => {
      const statements = await prepare(handle);
      engine.exec("PRAGMA foreign_keys=OFF; BEGIN DEFERRED");
      try {
        for (const statement of statements) query(statement.sql, [...statement.args]);
        engine.exec("COMMIT");
      } catch (error) {
        engine.exec("ROLLBACK");
        throw error;
      } finally {
        engine.exec("PRAGMA foreign_keys=ON");
      }
    },
  });
  return { db, engine, query };
}
const identity = { workspaceId: "upgrade-workspace", deviceId: "device", epochId: "schema-48" };
function record(
  api,
  db,
  schemaVersion,
  epochId,
  label,
  contract = {
    createRegistry: actions.createServiceActionRegistry,
    contracts: actions.actionContracts,
  },
) {
  const hooks = api.createActionHistoryCaptureHooks({
    id: `${label}-set`,
    source: "origin",
    workspaceId: identity.workspaceId,
    deviceId: identity.deviceId,
    epochId,
    hlc: "upgrade:0",
    schemaVersion,
  });
  const registry = contract.createRegistry(
    Object.fromEntries(
      Object.entries(contract.contracts)
        .filter(([, eligibility]) => eligibility === "local-only")
        .map(([kind]) => [
          kind,
          {
            recover: async () => {
              throw Error("Unexpected local handler");
            },
          },
        ]),
    ),
  );
  return api.runActionGroup({
    db,
    registry,
    schemaVersion,
    invocation: {
      id: label,
      kind: "namespaces.create",
      contractVersion: registry.contractVersion,
      input: { args: {}, body: { name: label } },
    },
    bindings: api.createActionBindings({
      mode: "record",
      allocateId: () => crypto.randomUUID(),
      now: () => 1700000000,
    }),
    createContext: (scope, tx) => ({
      actions: scope,
      db: tx,
      value: database.createServiceContext(),
    }),
    ...hooks,
  });
}
try {
  const source = open(old.database);
  await old.migrations.applyMigrations(source.db);
  await old.actions.enrollEmptyActionWorkspace(source.db, identity);
  await record(old.actions, source.db, 48, identity.epochId, "old-root", {
    createRegistry: old.actions.createServiceActionRegistryV8,
    contracts: old.actions.actionContractsV8,
  });
  const history = source.query("SELECT * FROM action ORDER BY seq");
  const shared = source.query("SELECT * FROM namespace");
  const candidate = open(database, source.engine);
  await migrations.applyMigrations(candidate.db);
  assert.deepEqual(candidate.query("SELECT * FROM namespace"), shared);
  assert.deepEqual(candidate.query("SELECT * FROM action ORDER BY seq"), history);
  await assert.rejects(record(actions, candidate.db, 49, identity.epochId, "blocked-root"));
  assert.deepEqual(candidate.query("SELECT * FROM action ORDER BY seq"), history);
  const transition = await recovery.beginActionWorkspaceEpochTransition(candidate.db, {
    id: "migrate-49",
    source: identity,
    epochId: "schema-49",
    batches: [],
  });
  await recovery.prepareActionWorkspaceBaseline(candidate.db, transition.request, async () => {
    const fresh = open(database);
    await migrations.applyMigrations(fresh.db);
    return fresh.db;
  });
  await recovery.activateActionWorkspaceBaseline(candidate.db, transition.request);
  await record(actions, candidate.db, 49, "schema-49", "new-root");
  assert.deepEqual(candidate.query("SELECT * FROM action WHERE id='old-root'"), history);
  assert.deepEqual(candidate.query("SELECT schema_ver FROM action ORDER BY seq"), [[48], [49]]);
  assert.deepEqual(candidate.query("SELECT contract_ver FROM action ORDER BY seq"), [[8], [1]]);
  assert.deepEqual(candidate.query("SELECT * FROM kozane_action_capture_context"), []);
  assert.deepEqual(candidate.query("SELECT * FROM kozane_action_capture_effect"), []);
  assert.equal((await migrations.validateDatabaseSchema(candidate.db)).matches, true);
  assert.deepEqual(candidate.query("PRAGMA integrity_check"), [["ok"]]);
  assert.deepEqual(candidate.query("PRAGMA foreign_key_check"), []);
  console.log(
    "Packed enrolled schema-48 upgrade preserves history and resumes persistent schema-49 capture.",
  );
} finally {
  for (const engine of engines) engine.close();
}
