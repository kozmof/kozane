import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { migrations } from "@kozane/core/migrations";
import {
  composeActionsV3,
  createActionBindings,
  createServiceActionRegistryV3,
  createActionHistoryCaptureHooks,
  runActionGroup,
  type CompositionPersistence,
  type ActionHistoryCaptureOptions,
} from "@kozane/core/actions";
import { createServiceContext, type DB } from "@kozane/core/database";
import type { AssetManifest } from "@kozane/core";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { createActionHistoryImageCapture } from "./action-history-image-capture.js";
import type { ActionImagePublisher } from "./captured-action-images.js";
import {
  reserveAssetManifest,
  reserveAssetManifestInTx,
  releaseAssetManifest,
} from "../../db/api/asset-manifest.js";
import {
  originHistoryWriterFixture,
  captureHistoryWriterState as state,
} from "../../test-utils/action-history-writer.js";

const filenames = [
  "00000000-0000-4000-8000-000000000001.svg",
  "00000000-0000-4000-8000-000000000002.svg",
  "00000000-0000-4000-8000-000000000003.svg",
];
const images = filenames.map((name) => `kozane-image:/api/images/${name}`);
const catalog: AssetManifest = {
  version: 1,
  entries: filenames.map((filename, n) => ({
    name: `.kozane/assets/images/${filename}`,
    byteLength: 3,
    sha256: String(n + 1).repeat(64),
  })),
};
const metadata: ActionHistoryCaptureOptions = {
  id: "images-set",
  source: "origin",
  deviceId: "device",
  epochId: "epoch",
  hlc: "1:0",
  schemaVersion: migrations.at(-1)!.idx,
};
async function fixture() {
  const f = await originHistoryWriterFixture();
  await f.db.run(
    sql`UPDATE card SET content=${images[0]},created_at=1600000000,updated_at=1600000001 WHERE id='retained'`,
  );
  const recover = vi.fn(async () => {
    throw Error("Unexpected file recovery");
  });
  const registry = createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  let allocation = 0;
  const bindings = () =>
    createActionBindings({
      mode: "record",
      allocateId: () => `allocated-${++allocation}`,
      now: () => 1700000000,
    });
  const run = async (persistence: Required<CompositionPersistence>, includeImage = true) =>
    composeActionsV3({
      // Vitest aliases public core imports to this fixture's source types.
      db: f.db as unknown as DB,
      id: "images-root",
      schemaVersion: migrations.at(-1)!.idx,
      registry,
      bindings: bindings(),
      value: createServiceContext(),
      readers: {},
      operation: async (actions) => {
        await actions.dispatch(["first"], "cards.update", {
          args: { namespaceId: "n", cardId: "retained" },
          body: { content: includeImage ? images[1] : "First" },
        });
        await actions.dispatch(["second"], "cards.update", {
          args: { namespaceId: "n", cardId: "retained" },
          body: { content: "Final" },
        });
      },
      ...persistence,
    });
  return { ...f, registry, bindings, run, recover };
}

it("selects original and intermediate images from actual public composition and canonical SQL capture", async () => {
  const f = await fixture(),
    publish = vi.fn<ActionImagePublisher>(async () => {}),
    capture = createActionHistoryImageCapture(metadata, catalog);
  const result = await f.run(await capture(publish));
  expect(result.executions).toHaveLength(3);
  expect((result.invocation.input as any).body.children).toHaveLength(2);
  expect(publish).toHaveBeenCalledOnce();
  expect(publish.mock.calls[0][1]).toEqual({
    kind: "effect-set",
    id: metadata.id,
    manifest: { version: 1, entries: catalog.entries.slice(0, 2) },
  });
  expect((await f.db.values(sql`SELECT content FROM card`))[0][0]).toBe("Final");
  expect(
    (await f.db.values(sql`SELECT count(*) FROM action_effect_set WHERE complete=1`))[0][0],
  ).toBe(1);
  expect(
    JSON.parse(
      String((await f.db.values(sql`SELECT input FROM action WHERE parent_id IS NULL`))[0][0]),
    ),
  ).toEqual(result.invocation.input);
  expect((await f.db.values(sql`SELECT count(*) FROM sqlite_temp_schema`))[0][0]).toBe(0);
  expect(f.recover).not.toHaveBeenCalled();
});

it("requires images referenced only by an invocation with no effects", async () => {
  const f = await fixture(),
    publish = vi.fn<ActionImagePublisher>(async () => {}),
    persistence = await createActionHistoryImageCapture(metadata, catalog)(publish);
  const registry = defineActionRegistry<{ noop: unknown }, {}>({
    contractVersion: 1,
    schemaVersions: [migrations.at(-1)!.idx],
    definitions: {
      noop: { eligibility: "syncable", prepare: (input) => input, replay: async () => null },
    },
  });
  await runActionGroup({
    db: f.db as unknown as DB,
    registry,
    schemaVersion: migrations.at(-1)!.idx,
    bindings: f.bindings(),
    invocation: {
      id: "input-only",
      kind: "noop",
      contractVersion: 1,
      input: { reference: images[2] },
    },
    createContext: () => ({}),
    ...persistence,
  });
  expect(publish.mock.calls[0][1].manifest).toEqual({ version: 1, entries: [catalog.entries[2]] });
  expect((await f.db.values(sql`SELECT count(*) FROM action_effect`))[0][0]).toBe(0);
});

it("publishes an empty manifest when neither invocations nor effects require images", async () => {
  const f = await fixture();
  await f.db.run(sql`UPDATE card SET content='Plain'`);
  const publish = vi.fn<ActionImagePublisher>(async () => {});
  await f.run(await createActionHistoryImageCapture(metadata, catalog)(publish), false);
  expect(publish.mock.calls[0][1].manifest).toEqual({ version: 1, entries: [] });
});

it.each(["before-image", "intermediate-image"])(
  "refuses a missing %s descriptor and rolls back app and history rows",
  async (fault) => {
    const f = await fixture(),
      before = await state(f.db),
      publish = vi.fn<ActionImagePublisher>(async () => {});
    const missing = {
      version: 1,
      entries: catalog.entries.filter((_, n) => n !== (fault === "before-image" ? 0 : 1)),
    };
    await expect(
      f.run(await createActionHistoryImageCapture(metadata, missing)(publish)),
    ).rejects.toThrow("Required asset is missing");
    expect(publish).not.toHaveBeenCalled();
    expect(await state(f.db)).toEqual(before);
    expect((await f.db.values(sql`SELECT count(*) FROM sqlite_temp_schema`))[0][0]).toBe(0);
  },
);

it("owns metadata and the complete catalog before a caller can change them", async () => {
  const f = await fixture(),
    input = { version: 1, entries: catalog.entries.map((entry) => ({ ...entry })) },
    options = { ...metadata },
    capture = createActionHistoryImageCapture(options, input),
    publish = vi.fn<ActionImagePublisher>(async () => {});
  options.id = "changed";
  options.source = "rebase";
  input.entries.length = 0;
  await f.run(await capture(publish));
  expect(publish.mock.calls[0][1]).toEqual({
    kind: "effect-set",
    id: metadata.id,
    manifest: { version: 1, entries: catalog.entries.slice(0, 2) },
  });
  expect((await f.db.values(sql`SELECT source FROM action_effect_set`))[0][0]).toBe("origin");
});

it("claims one publisher once and cannot redirect an admitted factory", async () => {
  const capture = createActionHistoryImageCapture(metadata, catalog),
    first = vi.fn<ActionImagePublisher>(async () => {}),
    second = vi.fn<ActionImagePublisher>(async () => {});
  const persistence = await capture(first);
  expect(() => capture(second)).toThrow("already been claimed");
  const f = await fixture();
  await f.run(persistence);
  expect(first).toHaveBeenCalledOnce();
  expect(second).not.toHaveBeenCalled();
});

it.each(["child-path", "missing-child", "missing-all-children", "changed-child", "root-args"])(
  "refuses forged %s composition finalization before manifest publication",
  async (fault) => {
    const f = await fixture(),
      before = await state(f.db),
      publish = vi.fn<ActionImagePublisher>(async () => {}),
      persistence = await createActionHistoryImageCapture(metadata, catalog)(publish);
    await expect(
      f.run({
        ...persistence,
        complete: async (tx, group) => {
          const copy = structuredClone(group) as any;
          if (fault === "child-path") copy.invocation.input.body.children[0].path = ["different"];
          if (fault === "missing-child") copy.invocation.input.body.children.pop();
          if (fault === "missing-all-children") copy.invocation.input.body.children = [];
          if (fault === "changed-child")
            copy.invocation.input.body.children[0].input.body.content = "Different";
          if (fault === "root-args") copy.invocation.input.args = { unexpected: true };
          copy.executions[0].input = copy.invocation.input;
          await persistence.complete(tx, copy);
        },
      }),
    ).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
    expect(await state(f.db)).toEqual(before);
  },
);

it("preserves immutable name identity from released earlier owners", async () => {
  const f = await fixture(),
    owner = { kind: "recovery" as const, id: "earlier" };
  await reserveAssetManifest(f.db as unknown as DB, owner, {
    version: 1,
    entries: [{ ...catalog.entries[1], sha256: "f".repeat(64) }],
  });
  await releaseAssetManifest(f.db as unknown as DB, owner, "Reviewed release");
  const before = await state(f.db),
    capture = createActionHistoryImageCapture(metadata, catalog);
  await expect(
    f.run(
      await capture(async (tx, publication) => {
        await reserveAssetManifestInTx(
          tx,
          { kind: "effect-set", id: publication.id },
          publication.manifest,
        );
      }),
    ),
  ).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
});

it("refuses getter-based catalogs without invoking them", () => {
  const getter = vi.fn(() => catalog.entries),
    input = Object.defineProperty({ version: 1 }, "entries", { enumerable: true, get: getter });
  expect(() => createActionHistoryImageCapture(metadata, input)).toThrow();
  expect(getter).not.toHaveBeenCalled();
});

it("makes capture hooks available through the public actions entry", () => {
  expect(typeof createActionHistoryCaptureHooks).toBe("function");
});
