import {
  fixture,
  count,
  writeActivationRequest,
  runRecoveryCommand,
  prepareRecoveryCli,
  runRecoveryWorker,
  recoveryState,
  recoveryFiles,
} from "../../test-utils/action-history-recovery-staging.js";
import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { migrations } from "@kozane/core/migrations";
import { reserveAssetManifest, inspectAssetManifest } from "../../db/api/asset-manifest.js";
import * as artifacts from "./staged-recovery-bundle.js";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import {
  installStagedRecoveryActionHistory,
  installStagedRecoveryMaterialization,
  blockStagedRecoveryWrites,
  activateStagedRecoveryEpoch,
} from "./recovery-action-history-installation.js";

it.each([
  "handler-complete",
  "owner-retained",
  "staging-released",
  "capture-complete",
  "before-commit",
  "committed",
])(
  "recovers activated canonical capture after process death at %s",
  async (stop) => {
    const f = await fixture("shared-only");
    await stage(f.options);
    const options = { ...f.options, db: f.destination, root: f.destinationRoot };
    await installStagedRecoveryActionHistory(options);
    await installStagedRecoveryMaterialization(options);
    await blockStagedRecoveryWrites(options);
    await activateStagedRecoveryEpoch(options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const contents = ["<svg>New transient A</svg>", "<svg>New transient B</svg>"];
    const catalog = {
      version: 1 as const,
      entries: contents.map((bytes, index) => ({
        name: `.kozane/assets/images/00000000-0000-4000-8000-00000000004${index}.svg`,
        byteLength: Buffer.byteLength(bytes),
        sha256: createHash("sha256").update(bytes).digest("hex"),
      })),
    };
    await reserveAssetManifest(
      f.destination,
      { kind: "pending-work", id: "recovery-crash-staging" },
      catalog,
    );
    const deletionRoot = join(f.destinationRoot, ".kozane/assets/images/.pending-delete");
    await fs.mkdir(deletionRoot, { recursive: true });
    for (const [index, entry] of catalog.entries.entries()) {
      await fs.writeFile(join(f.destinationRoot, entry.name), contents[index]);
      await fs.writeFile(join(deletionRoot, entry.name.split("/").pop()!), "");
    }
    await fs.writeFile(
      join(f.destinationRoot, "capture-request.json"),
      JSON.stringify({
        identity: f.options.destinationExpected,
        catalog,
      }),
    );
    const recovered = await inspectAssetManifest(f.destination, await f.owner());
    const images = [...recovered.manifest.entries, ...catalog.entries];
    const identities = await Promise.all(
      images.map(async (entry) => {
        const stat = await fs.lstat(join(f.destinationRoot, entry.name), { bigint: true });
        return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs];
      }),
    );
    const before = await recoveryState(f.destinationRoot);
    const committed = stop === "committed";
    const originFile = join(f.destinationRoot, "captured-origin-expectations.json");
    let originEvidence: { bytes: string; identity: bigint[] } | undefined;
    const inspectOrigin = async (recorded: boolean) => {
      const current = await recoveryState(f.destinationRoot);
      const files = await recoveryFiles(f.destinationRoot);
      const bytes = await fs.readFile(originFile, "utf8");
      const stat = await fs.lstat(originFile, { bigint: true });
      const evidence = {
        bytes,
        identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs],
      };
      if (originEvidence) expect(evidence).toEqual(originEvidence);
      else originEvidence = evidence;
      const packet = JSON.parse(bytes);
      expect(packet).toMatchObject({
        version: 1,
        capture: {
          id: "recovery-crash-set",
          source: "origin",
          deviceId: f.options.destinationExpected.deviceId,
          epochId: f.options.destinationExpected.epochId,
          hlc: "recovery-crash:0",
          schemaVersion: migrations.at(-1)!.idx,
        },
        invocation: {
          id: "recovery-crash-root",
          kind: "system.compose",
          contractVersion: 3,
          input: {
            args: {},
            body: {
              children: [
                ...catalog.entries.map((entry, index) => ({
                  id: `recovery-crash-child-${index + 1}`,
                  path: [String(index)],
                  kind: "cards.update",
                  input: {
                    args: { namespaceId: "n", cardId: "retained" },
                    body: { content: "kozane-image:/api/images/" + entry.name.split("/").pop() },
                  },
                })),
                {
                  id: "recovery-crash-child-3",
                  path: ["remove"],
                  kind: "cards.remove",
                  input: { args: { namespaceId: "n" }, body: { cardIds: ["retained"] } },
                },
              ],
            },
          },
        },
      });
      const bindings = Object.values(packet.generated) as {
        type: string;
        value: string | number;
      }[];
      expect(
        bindings
          .filter((binding) => binding.type === "child-id")
          .map((binding) => binding.value)
          .sort(),
      ).toEqual(["recovery-crash-child-1", "recovery-crash-child-2", "recovery-crash-child-3"]);
      const clocks = bindings.filter((binding) => binding.type === "clock");
      expect(clocks.length).toBeGreaterThan(0);
      expect(clocks.every((binding) => binding.value === 1700000000)).toBe(true);
      await runRecoveryWorker(
        f.destinationRoot,
        recorded ? "inspect-origin-recorded" : "inspect-origin-absent",
      );
      expect(await recoveryState(f.destinationRoot)).toEqual(current);
      expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
      expect(await fs.readFile(originFile, "utf8")).toBe(bytes);
      const after = await fs.lstat(originFile, { bigint: true });
      expect([after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs]).toEqual(
        evidence.identity,
      );
    };
    let visible: Awaited<ReturnType<typeof recoveryState>> | undefined;
    await runRecoveryWorker(f.destinationRoot, "capture", stop, async () => {
      visible = await recoveryState(f.destinationRoot);
      if (!committed) {
        expect(visible).toEqual(before);
        await runRecoveryWorker(f.destinationRoot, "contending-cleanup");
      }
      if (stop !== "handler-complete") await inspectOrigin(committed);
    });
    expect(await recoveryState(f.destinationRoot)).toEqual(visible);
    if (stop !== "handler-complete") await inspectOrigin(committed);
    await runRecoveryWorker(f.destinationRoot, "verify");
    if (!committed) {
      await runRecoveryWorker(f.destinationRoot, "cleanup");
      expect(await recoveryState(f.destinationRoot)).toEqual(before);
      await runRecoveryWorker(
        f.destinationRoot,
        "capture",
        "before-commit",
        () => inspectOrigin(false),
        undefined,
        true,
      );
    }
    await runRecoveryWorker(f.destinationRoot, "verify");
    await inspectOrigin(true);
    await inspectOrigin(true);
    const finished = await recoveryState(f.destinationRoot);
    if (committed) {
      await writeActivationRequest(f);
      await runRecoveryWorker(
        f.destinationRoot,
        "inspect-active-captured",
        "",
        undefined,
        "recovery-activation-crash-worker.ts",
      );
      expect(await recoveryState(f.destinationRoot)).toEqual(finished);
      const expectations = await prepareRecoveryCli(f);
      const persistentFile = ".kozane/kozane.db";
      expect(await recoveryState(f.destinationRoot, persistentFile)).toEqual(finished);
      const savedFiles = await recoveryFiles(f.destinationRoot);
      let summary: unknown;
      for (let retry = 0; retry < 2; retry++) {
        const result = runRecoveryCommand(
          f.destinationRoot,
          "origin",
          expectations,
          originFile,
          "--json",
        );
        expect(result.status, result.stderr).toBe(0);
        const observed = JSON.parse(result.stdout);
        expect(observed).toMatchObject({
          phase: "active",
          status: "recorded",
          effectSetCount: 2,
          rootId: "recovery-crash-root",
          originEffectSetId: "recovery-crash-set",
          root: { actionCount: 4 },
          selectedEffectSets: [{ id: "recovery-crash-set", ordinal: 1 }],
        });
        expect(result.stdout).not.toContain("kozane-image:");
        if (retry) expect(observed).toEqual(summary);
        summary = observed;
      }
      const conflict = join(f.destinationRoot, "conflicting-origin.json");
      await fs.writeFile(
        conflict,
        JSON.stringify({ ...JSON.parse(originEvidence!.bytes), generated: {} }),
      );
      const refused = runRecoveryCommand(
        f.destinationRoot,
        "origin",
        expectations,
        conflict,
        "--json",
      );
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
      expect(await recoveryState(f.destinationRoot, persistentFile)).toEqual(finished);
      expect(await recoveryState(f.destinationRoot)).toEqual(finished);
      expect(await recoveryFiles(f.destinationRoot)).toEqual(savedFiles);
      expect(await fs.readFile(originFile, "utf8")).toBe(originEvidence!.bytes);
      const saved = await fs.lstat(originFile, { bigint: true });
      expect([saved.dev, saved.ino, saved.size, saved.mtimeNs, saved.ctimeNs]).toEqual(
        originEvidence!.identity,
      );
    }
    expect(finished.definitions).toEqual(before.definitions);
    for (const [table, rows] of Object.entries(before.tables)) {
      if (
        ![
          "card",
          "action",
          "action_effect_set",
          "action_effect",
          "action_execution",
          "local_asset_manifest",
          "recovery_materialization",
          "action_workspace_run_context",
          "sqlite_sequence",
        ].includes(table)
      )
        expect(finished.tables[table]).toEqual(rows);
    }
    expect(finished.tables.card).toEqual(before.tables.card.filter((row) => row.id !== "retained"));
    expect(
      finished.tables.action_workspace_run_context.filter(
        (row) => row.effect_set_id !== "recovery-crash-set",
      ),
    ).toEqual(before.tables.action_workspace_run_context);
    const contextRows = finished.tables.action_workspace_run_context.filter(
      (row) => row.effect_set_id === "recovery-crash-set",
    );
    expect(contextRows).toHaveLength(1);
    const { sha256, ...context } = JSON.parse(String(contextRows[0].descriptor));
    expect(context).toEqual({
      version: 1,
      identity: {
        workspaceId: f.options.destinationExpected.workspaceId,
        deviceId: f.options.destinationExpected.deviceId,
        epochId: f.options.destinationExpected.epochId,
      },
      selection: JSON.parse(String(before.tables.recovery_epoch_activation[0].descriptor))
        .selection,
    });
    expect(sha256).toBe(createHash("sha256").update(JSON.stringify(context)).digest("hex"));
    for (const table of ["action", "action_effect_set", "action_execution", "action_effect"]) {
      const earlier = finished.tables[table].filter((row) =>
        table === "action"
          ? row.root_id !== "recovery-crash-root"
          : table === "action_effect_set"
            ? row.id !== "recovery-crash-set"
            : row.effect_set_id !== "recovery-crash-set",
      );
      expect(earlier).toEqual(before.tables[table]);
    }
    const newActions = finished.tables.action.filter(
      (row) => row.root_id === "recovery-crash-root",
    );
    const head = before.tables.sqlite_sequence.find((row) => row.name === "action")!.seq as bigint;
    expect(newActions).toHaveLength(4);
    expect(newActions.map((row) => row.seq as bigint).sort((a, b) => (a < b ? -1 : 1))).toEqual(
      [1n, 2n, 3n, 4n].map((offset) => head + offset),
    );
    expect(finished.tables.sqlite_sequence).toEqual(
      before.tables.sqlite_sequence.map((row) =>
        row.name === "action" ? { ...row, seq: head + 4n } : row,
      ),
    );
    expect(finished.tables.action_capture_scope).toEqual([]);
    expect(finished.tables.kozane_action_capture_context).toEqual([]);
    expect(finished.tables.kozane_action_capture_effect).toEqual([]);
    expect(
      finished.tables.action_effect_set.filter((row) => row.id === "recovery-crash-set"),
    ).toMatchObject([{ root_id: "recovery-crash-root", source: "origin", complete: 1n }]);
    expect(finished.tables.recovery_materialization).toEqual([
      ...before.tables.recovery_materialization,
      { position: 1n, root_id: "recovery-crash-root", effect_set_id: "recovery-crash-set" },
    ]);
    const retained = finished.tables.local_asset_manifest.find(
      (row) => row.owner_id === "recovery-crash-set",
    )!;
    expect(retained).toMatchObject({ owner_kind: "effect-set", state: "retained" });
    expect(JSON.parse(String(retained.manifest))).toEqual(catalog);
    expect(
      finished.tables.local_asset_manifest.find((row) => row.owner_id === "recovery-crash-staging"),
    ).toMatchObject({ state: "released", release_reason: "Captured recovery action" });
    expect(
      finished.tables.local_asset_manifest.filter(
        (row) => row.owner_id !== "recovery-crash-staging" && row.owner_id !== "recovery-crash-set",
      ),
    ).toEqual(
      before.tables.local_asset_manifest.filter((row) => row.owner_id !== "recovery-crash-staging"),
    );
    expect((await activateStagedRecoveryEpoch(options)).changed).toBe(false);
    await runRecoveryWorker(f.destinationRoot, "cleanup");
    expect(await recoveryState(f.destinationRoot)).toEqual(finished);
    for (const [index, entry] of images.entries()) {
      const path = join(f.destinationRoot, entry.name);
      const stat = await fs.lstat(path, { bigint: true });
      expect([stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs]).toEqual(identities[index]);
      expect(
        createHash("sha256")
          .update(await fs.readFile(path))
          .digest("hex"),
      ).toBe(entry.sha256);
    }
    for (const entry of catalog.entries)
      expect(await fs.readFile(join(deletionRoot, entry.name.split("/").pop()!), "utf8")).toBe("");
  },
  120_000,
);
it("rolls back canonical history if protected image bytes change after the initial staged load", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const original = artifacts.loadStagedRecoveryBundle,
    path = join(f.destinationRoot, f.catalog.entries[10].name);
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const result = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return result;
  });
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await expect(installStagedRecoveryActionHistory(options)).rejects.toThrow();
  expect(await count(f.destination, "action")).toBe(0);
  expect((await inspectAssetManifest(f.destination, await f.owner())).record.state).toBe(
    "retained",
  );
  await fs.writeFile(path, f.bytes[10]);
  expect((await installStagedRecoveryActionHistory(options)).changed).toBe(true);
}, 120_000);
