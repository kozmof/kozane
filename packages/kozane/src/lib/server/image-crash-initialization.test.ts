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
  ["initial-stage", "initial-stage-1-before-commit"],
  ["initial-stage", "initial-stage-1-committed"],
  ["initial-repair", "initial-repair-1-before-commit"],
  ["initial-repair", "initial-repair-1-committed"],
  ["initial-prepare", "initial-prepare-1-before-commit"],
  ["initial-prepare", "initial-prepare-1-committed"],
  ["initial-prepare", "initial-validation-read"],
  ["initial-prepare", "initial-prepare-2-before-commit"],
  ["initial-prepare", "initial-prepare-2-committed"],
  ["initial-activate", "initial-activate-1-before-commit"],
  ["initial-activate", "initial-activate-1-committed"],
])(
  "resumes initial capture after process death during %s at %s",
  async (operation, stop) => {
    await run("initial-setup");
    const filename = "00000000-0000-4000-8000-000000000001.svg";
    const path = join(images(), filename);
    const bytes = await contents(path);
    const fileIdentity = await identity(path);
    const initial = await initializationState();
    for (const phase of ["initial-stage", "initial-repair", "initial-prepare"]) {
      if (phase === operation) break;
      await run(phase);
    }
    const before = await initializationState();
    const queue = join(images(), ".pending-delete", filename);
    await fs.mkdir(join(images(), ".pending-delete"), { recursive: true });
    await fs.writeFile(queue, "");
    let visible: Awaited<ReturnType<typeof initializationState>> | undefined;
    await run(operation, stop, async () => {
      // Observe only committed state while the other process and transaction live.
      visible = await initializationState();
      if (stop.endsWith("before-commit")) await run("contending-cleanup");
    });
    const after = await initializationState();
    expect(after).toEqual(visible);
    expect(after.tables.taskspace_local).toEqual(initial.tables.taskspace_local);
    expect(after.tables.card[0].updated_at).toBe(9007199254740993n);
    const rolledBackWholeStep = stop.endsWith("1-before-commit");
    if (rolledBackWholeStep) expect(after).toEqual(before);
    if (stop === "initial-stage-1-before-commit") {
      expect(after.tables.action_workspace_enrollment).toEqual([]);
      expect(after.tables.local_asset_manifest).toEqual([]);
    } else {
      await run("initial-verify");
      const repaired =
        operation === "initial-prepare" ||
        operation === "initial-activate" ||
        stop === "initial-repair-1-committed";
      expect(after.tables.card[0].inventory_id).toBe(repaired ? null : "initial-inventory");
      expect(after.tables.action_workspace_transition[0].next_batch).toBe(repaired ? 1n : 0n);
      expect(after.tables.action_workspace_boundary).toEqual([]);
      expect(after.tables.action_effect_set).toEqual([]);
      expect(after.tables.action_execution).toEqual([]);
      expect(after.tables.action_effect).toEqual([]);
      const active = stop === "initial-activate-1-committed";
      if (active)
        expect(
          JSON.parse(String(after.tables.action_workspace_enrollment[0].descriptor)).epochId,
        ).toBe("crash-first-active");
      else expect(after.tables.action_workspace_enrollment).toEqual([]);
      const candidatePublished =
        active || operation === "initial-activate" || stop === "initial-prepare-2-committed";
      expect(after.tables.action_workspace_transition[0].candidate !== null).toBe(
        candidatePublished,
      );
      expect(after.tables.action_workspace_transition[0].state).toBe(
        active ? "completed" : candidatePublished ? "prepared" : "pending",
      );
      const baselineOwners = after.tables.local_asset_manifest.filter(
        (row) => row.owner_kind === "baseline",
      );
      const candidateReserved =
        candidatePublished || (operation === "initial-prepare" && !rolledBackWholeStep);
      expect(baselineOwners).toHaveLength(candidateReserved ? 2 : 1);
      if (candidateReserved)
        expect(baselineOwners.filter((owner) => owner.state === "retained")).toHaveLength(
          candidatePublished ? 1 : 0,
        );
      if (!active && before.tables.action_workspace_baseline)
        expect(after.tables.action_workspace_baseline).toEqual(
          before.tables.action_workspace_baseline,
        );
    }
    await run("maintenance");
    expect(await initializationState()).toEqual(after);
    expect(await contents(queue)).toBe("");
    expect(await contents(path)).toBe(bytes);
    expect(await identity(path)).toEqual(fileIdentity);

    // Resume using only the original identity and durable database/file evidence.
    await run("initial-stage");
    await run("initial-repair");
    if (stop !== "initial-activate-1-committed") await run("initial-prepare");
    await run("initial-activate");
    const completed = await initializationState();
    expect(completed.tables.action_workspace_transition[0]).toMatchObject({
      next_batch: 1n,
      state: "completed",
    });
    expect(completed.tables.card[0]).toMatchObject({
      inventory_id: null,
      inventory_slot: null,
      updated_at: 9007199254740993n,
    });
    expect(completed.tables.taskspace_local).toEqual(initial.tables.taskspace_local);
    expect(completed.tables.local_asset_manifest.map((row) => row.state).sort()).toEqual([
      "pending",
      "retained",
    ]);
    expect(completed.tables.action_workspace_baseline).toHaveLength(1);
    // Completed retries must not rerun repair, recapture the baseline or refresh pins.
    await run("initial-stage");
    await run("initial-repair");
    await run("initial-activate");
    await run("initial-verify");
    await run("maintenance");
    expect(await initializationState()).toEqual(completed);
    expect(await contents(queue)).toBe("");
    expect(await contents(path)).toBe(bytes);
    expect(await identity(path)).toEqual(fileIdentity);
  },
  60000,
);
