import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import {
  images,
  run,
  contents,
  identity,
  initializationState,
} from "../../test-utils/image-crash.js";

it.each([
  ["import-stage", "import-stage-1-before-commit"],
  ["import-stage", "import-stage-1-committed"],
  ["import-stage", "import-stage-2-before-commit"],
  ["import-stage", "import-stage-2-committed"],
  ["import-execute", "import-root-entered"],
  ["import-execute", "import-child-complete"],
  ["import-execute", "import-repair-complete"],
  ["import-execute", "import-image-handoff"],
  ["import-execute", "import-capture-complete"],
  ["import-execute", "import-execute-1-before-commit"],
  ["import-execute", "import-execute-1-committed"],
])(
  "recovers staged JSON import after process death during %s at %s",
  async (operation, stop) => {
    await run("import-setup");
    const initial = await initializationState();
    if (operation === "import-execute") await run("import-stage");
    const before = await initializationState();
    const filenames = [
      "00000000-0000-4000-8000-000000000001.svg",
      "00000000-0000-4000-8000-000000000002.svg",
    ];
    const files = await Promise.all(
      filenames.map(async (name) => ({
        path: join(images(), name),
        contents: await contents(join(images(), name)),
        identity: await identity(join(images(), name)),
      })),
    );
    const queue = join(images(), ".pending-delete");
    await fs.mkdir(queue, { recursive: true });
    for (const filename of filenames) await fs.writeFile(join(queue, filename), "");
    const committed = stop === "import-execute-1-committed";
    let visible: Awaited<ReturnType<typeof initializationState>> | undefined;
    await run(operation, stop, async () => {
      visible = await initializationState();
      const transactionActive = !stop.endsWith("committed");
      if (transactionActive) await run("contending-cleanup");
    });
    const after = await initializationState();
    expect(after).toEqual(visible);
    expect(after.definitions).toEqual(initial.definitions);
    expect(after.tables.taskspace_local).toEqual(initial.tables.taskspace_local);
    expect(after.tables.taskspace_local[0].last_seen_at).toBe(9007199254740993n);
    if (operation === "import-execute" && !committed) expect(after).toEqual(before);
    if (stop === "import-stage-1-before-commit") expect(after).toEqual(before);
    if (operation === "import-stage") {
      expect(after.tables.action_effect_set).toEqual([]);
      const stage = after.tables.local_asset_manifest.find(
        (owner) => owner.owner_kind === "pending-work",
      );
      expect(stage?.state).toBe(
        stop === "import-stage-1-before-commit"
          ? undefined
          : stop === "import-stage-2-committed"
            ? "retained"
            : "pending",
      );
      if (stage) {
        await run("maintenance");
        expect(await initializationState()).toEqual(after);
      }
      await run("import-stage");
    }
    if (!committed) {
      const retained = await initializationState();
      expect(
        retained.tables.local_asset_manifest.find((owner) => owner.owner_kind === "pending-work")
          ?.state,
      ).toBe("retained");
      await run("maintenance");
      expect(await initializationState()).toEqual(retained);
      await run("import-verify");
      await run("import-execute");
    }
    await run("import-verify");
    const finished = await initializationState();
    expect(finished.tables.action_effect_set).toHaveLength(1);
    expect(finished.tables.action_execution.map((entry) => entry.kind)).toEqual([
      "system.compose",
      "system.import",
      "system.repair",
    ]);
    expect(finished.tables.action_workspace_selection).toHaveLength(1);
    expect(finished.tables.action_context[0]).toMatchObject({
      root_id: null,
      effect_set_id: null,
      action_id: null,
    });
    expect(finished.tables.card).toHaveLength(2);
    expect(finished.tables.card.map((row) => row.created_at)).toEqual([123n, 123n]);
    expect(
      finished.tables.card.find((row) => row.id === "import-c2")!.inventory_slot,
    ).toBeGreaterThan(6n);
    expect(
      finished.tables.local_asset_manifest.filter((owner) => owner.owner_kind === "effect-set"),
    ).toHaveLength(1);
    expect(
      finished.tables.local_asset_manifest.find((owner) => owner.owner_kind === "pending-work")
        ?.state,
    ).toBe("released");
    const effect = finished.tables.local_asset_manifest.find(
      (owner) => owner.owner_kind === "effect-set",
    )!;
    expect(effect.state).toBe("retained");
    expect(
      JSON.parse(String(effect.manifest)).entries.map((entry: { name: string }) => entry.name),
    ).toEqual(filenames.map((name) => ".kozane/assets/images/" + name));
    expect(finished.tables.taskspace_local).toEqual(initial.tables.taskspace_local);
    await run("import-retry-committed");
    await run("maintenance");
    expect(await initializationState()).toEqual(finished);
    for (const file of files) {
      expect(await contents(file.path)).toBe(file.contents);
      expect(await identity(file.path)).toEqual(file.identity);
    }
    for (const filename of filenames) expect(await contents(join(queue, filename))).toBe("");
  },
  60000,
);
