/** Exercise service adapters with production enrollment and capture on every database adapter. */
import { sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { parseAssetManifest, type AssetManifest } from "@kozane/core";
import {
  createActionHistoryCaptureHooks,
  createActionBindings,
  runActionGroup,
  readActionWorkspaceEnrollment,
  composeActionsV8,
  createServiceActionRegistryV8,
  type ActionGroupResult,
  type CompositionPersistence,
  type CompositionOptionsV8,
  type CompositionReaders,
} from "@kozane/core/actions";
import {
  stageActionWorkspaceInitialization,
  prepareActionWorkspaceBaseline,
  activateActionWorkspaceBaseline,
  readActionWorkspaceMaterialization,
} from "@kozane/core/recovery";
import { migrations } from "@kozane/core/migrations";
import { defineActionRegistry } from "../../../core/src/actions/registry.js";
import type { DB, Tx, ServiceContext } from "../db/database.js";
import { bindServiceActionHost } from "../db/service-action-host.js";
// Parity configurations resolve this fixture path to the native, WASM or browser adapter.
import { createTestDB } from "../test-utils/db.js";

const identity = { workspaceId: "workspace", deviceId: "device", epochId: "epoch" };

/** Initialize lazily so HTTP fixtures can finish seeding before their first request. */
export function bindCapturedServiceFixture(
  db: DB,
  options?: {
    readonly assets: AssetManifest;
    readonly readAsset: (name: string) => Promise<Uint8Array>;
  },
) {
  const assets = parseAssetManifest(options?.assets ?? { version: 1, entries: [] }),
    readAsset = options?.readAsset;
  let initialization: Promise<void> | undefined;
  const initialize = () =>
    (initialization ??= (async () => {
      const enrolled = await readActionWorkspaceEnrollment(db);
      if (enrolled) {
        if (
          Object.entries(identity).some(
            ([key, value]) => enrolled[key as keyof typeof identity] !== value,
          )
        )
          throw Error("Unexpected service fixture enrollment");
        return;
      }
      const staged = await stageActionWorkspaceInitialization(
        db,
        { id: "initialize", identity },
        assets,
      );
      await prepareActionWorkspaceBaseline(db, staged.request, createTestDB, assets, readAsset);
      await activateActionWorkspaceBaseline(db, staged.request, readAsset);
    })());
  const after: { -readonly [K in keyof CompositionPersistence]: CompositionPersistence[K] } = {};
  // Remove temporary handler probes before production capture validates the schema.
  const before: { leave?: CompositionPersistence["leave"] } = {};
  const publication = { run: undefined as ((tx: Tx) => Promise<void>) | undefined };
  const groups: ActionGroupResult[] = [];
  let changes = 0;
  const persistence = (id: string): Required<CompositionPersistence> => {
    const hooks = createActionHistoryCaptureHooks(
      {
        ...identity,
        id,
        source: "origin",
        schemaVersion: migrations.at(-1)!.idx,
        hlc: `fixture:${id}`,
      },
      async (tx) => publication.run?.(tx),
    );
    return {
      enter: async (tx, entry) => {
        await hooks.enter(tx, entry);
        await after.enter?.(tx, entry);
      },
      leave: async (tx, id, parentId) => {
        await before.leave?.(tx, id, parentId);
        await hooks.leave(tx, id, parentId);
        await after.leave?.(tx, id, parentId);
      },
      complete: async (tx, group) => {
        await hooks.complete(tx, group);
        await after.complete?.(tx, group);
      },
    };
  };
  bindServiceActionHost(
    db,
    async ({ id, execute, beforeLocal, completeLocal, prepare, publishImages }) => {
      if (prepare || publishImages)
        throw Error("Portable service fixture does not stage image imports");
      await initialize();
      const hooks = persistence(id);
      const group = await execute({
        enter: async (tx, entry) => {
          await hooks.enter(tx, entry);
          if (entry.parentId === null) await beforeLocal?.(tx);
        },
        leave: hooks.leave,
        complete: async (tx, group) => {
          await completeLocal?.(tx, group);
          await hooks.complete(tx, group);
        },
      });
      groups.push(group);
      return group;
    },
  );
  return {
    initialize,
    before,
    after,
    publication,
    groups,
    persistence,
    /** Exercise registered service children without exposing the composition's transaction. */
    compose: async <R extends CompositionReaders>(
      value: ServiceContext,
      readers: R,
      operation: CompositionOptionsV8<ServiceContext, R>["operation"],
    ) => {
      await initialize();
      const id = `fixture-composition-${++changes}`;
      const recover = async () => {
        throw Error("Portable composition fixtures do not perform filesystem recovery");
      };
      const group = await composeActionsV8({
        db,
        id,
        schemaVersion: migrations.at(-1)!.idx,
        registry: createServiceActionRegistryV8({
          "taskspaces.createFile": { recover },
          "taskspaces.saveFile": { recover },
          "taskspaces.createDirectory": { recover },
          "taskspaces.renameEntry": { recover },
          "taskspaces.removeEntry": { recover },
        }),
        bindings: createActionBindings({
          mode: "record",
          allocateId: uuidv7,
          now: () => Math.floor(Date.now() / 1000),
        }),
        value,
        readers,
        operation,
        ...persistence(id),
      });
      groups.push(group);
      return group;
    },
    /** Record a trusted fixture edit between service roots without bypassing enrollment guards. */
    record: async (operation: (tx: Tx) => Promise<unknown>) => {
      await initialize();
      const id = `fixture-change-${++changes}`;
      const registry = defineActionRegistry<{ "fixture.change": null }, { db: Tx }>({
        contractVersion: 1,
        schemaVersions: [migrations.at(-1)!.idx],
        definitions: {
          "fixture.change": {
            eligibility: "syncable",
            prepare: () => null,
            replay: (_input, { context }) => operation(context.db),
          },
        },
      });
      return runActionGroup({
        db,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        invocation: { id, kind: "fixture.change", contractVersion: 1, input: null },
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => {
            throw Error("Fixture edits do not allocate identities");
          },
          now: () => {
            throw Error("Fixture edits do not allocate clocks");
          },
        }),
        createContext: (_actions, db) => ({ db }),
        ...persistence(id),
      });
    },
    verify: () => readActionWorkspaceMaterialization(db, identity),
    marker: () => db.values(sql`SELECT root_id,action_id,effect_set_id FROM action_capture_scope`),
  };
}
