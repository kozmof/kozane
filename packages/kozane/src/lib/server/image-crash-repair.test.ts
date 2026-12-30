import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";
import {
  images,
  run,
  contents,
  identity,
  initializationState,
} from "../../test-utils/image-crash.js";

it.each([
  "repair-entered",
  "repair-body-complete",
  "repair-image-owned",
  "repair-capture-complete",
  "repair-before-commit",
  "repair-committed",
])(
  "recovers requested inventory repair after process death at %s",
  async (stop) => {
    await run("repair-setup");
    const before = await initializationState();
    const filename = "00000000-0000-4000-8000-000000000001.svg";
    const path = join(images(), filename);
    const bytes = await contents(path),
      fileIdentity = await identity(path);
    const queue = join(images(), ".pending-delete", filename);
    await fs.mkdir(join(images(), ".pending-delete"), { recursive: true });
    await fs.writeFile(queue, "");
    const committed = stop === "repair-committed";
    let visible: Awaited<ReturnType<typeof initializationState>> | undefined;
    await run("repair-run", stop, async () => {
      visible = await initializationState();
      if (!committed) await run("contending-cleanup");
    });
    const after = await initializationState();
    expect(after).toEqual(visible);
    if (!committed) expect(after).toEqual(before);
    await run("repair-verify");
    if (!committed) {
      await run("maintenance");
      expect(await initializationState()).toEqual(before);
      await run("repair-run");
    }
    await run("repair-verify");
    const finished = await initializationState();
    expect(finished.definitions).toEqual(before.definitions);
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      if (
        ![
          "local_asset_manifest",
          "action_workspace_selection",
          "action_workspace_run_context",
        ].includes(table)
      )
        expect(finished.tables[table]).toEqual(before.tables[table]);
    }
    expect(finished.tables.taskspace_local[0].last_seen_at).toBe(9007199254740993n);
    expect(
      finished.tables.card.find((row) => row.id === "repair-b")!.inventory_slot,
    ).toBeGreaterThan(6n);
    for (const card of finished.tables.card) {
      expect(card.created_at).toBe(9007199254740993n);
      expect(card.updated_at).toBe(9223372036854775807n);
    }
    expect(finished.tables.action_effect_set).toHaveLength(1);
    expect(finished.tables.action_effect_set[0]).toMatchObject({
      id: "repair-crash-effect",
      root_id: "repair-crash-root",
      complete: 1n,
    });
    expect(finished.tables.action.find((row) => row.id === "repair-crash-root")).toMatchObject({
      contract_ver: 1n,
      generated: "{}",
    });
    expect(finished.tables.action_execution).toHaveLength(1);
    expect(finished.tables.action_execution[0]).toMatchObject({
      action_id: "repair-crash-root",
      kind: "system.repair",
      parent_id: null,
      execution_ord: 0n,
    });
    expect(finished.tables.action_effect.length).toBeGreaterThan(0);
    expect(
      finished.tables.action_effect.every((row) => row.action_id === "repair-crash-root"),
    ).toBe(true);
    expect(finished.tables.action_workspace_selection).toHaveLength(1);
    expect(finished.tables.action_context[0]).toMatchObject({
      root_id: null,
      effect_set_id: null,
      action_id: null,
      next_ord: 0n,
      next_execution_ord: 0n,
    });
    const owners = finished.tables.local_asset_manifest;
    expect(owners.filter((row) => row.owner_kind !== "effect-set")).toEqual(
      before.tables.local_asset_manifest,
    );
    const effects = owners.filter((row) => row.owner_kind === "effect-set");
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({ owner_id: "repair-crash-effect", state: "retained" });
    expect(JSON.parse(String(effects[0].manifest)).entries).toMatchObject([
      { name: ".kozane/assets/images/" + filename, byteLength: 6 },
    ]);
    await run("repair-retry-committed");
    await run("maintenance");
    expect(await initializationState()).toEqual(finished);
    expect(await contents(path)).toBe(bytes);
    expect(await identity(path)).toEqual(fileIdentity);
    expect(await contents(queue)).toBe("");
  },
  60000,
);
