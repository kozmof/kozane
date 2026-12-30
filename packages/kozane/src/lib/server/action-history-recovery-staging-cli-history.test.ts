import {
  fixture,
  runRecoveryCommand,
  prepareRecoveryCli,
  recoveryOriginRequest,
  recoveryState,
  recoveryFiles,
} from "../../test-utils/action-history-recovery-staging.js";
import { expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import { activateStagedRecoveryDestination } from "./recovery-action-history-installation.js";

it.each(["complete", "shared-only"] as const)(
  "inspects retained %s root history through the CLI without exposing payloads or changing state",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const databaseFile = ".kozane/kozane.db";
    const inspect = (id: string, ...flags: string[]) =>
      runRecoveryCommand(f.destinationRoot, "history", expectations, id, ...flags);
    const staged = await recoveryState(f.destinationRoot, databaseFile);
    const stagedFiles = await recoveryFiles(f.destinationRoot);
    const missing = inspect("image-root", "--json");
    expect(missing.status, missing.stderr).toBe(0);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      phase: "staged",
      rootId: "image-root",
      status: "absent",
      root: null,
      effectSets: [],
      // The trusted bundle selection is already known before history installation.
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(staged);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(stagedFiles);
    const options = { ...f.options, root: f.destinationRoot, db: f.destination };
    await activateStagedRecoveryDestination(options);
    await fs.copyFile(
      join(f.destinationRoot, "destination.sqlite"),
      join(f.destinationRoot, databaseFile),
    );
    const before = await recoveryState(f.destinationRoot, databaseFile);
    const files = await recoveryFiles(f.destinationRoot);
    const selected = inspect("image-root", "--json");
    expect(selected.status, selected.stderr).toBe(0);
    expect(JSON.parse(selected.stdout)).toMatchObject({
      phase: "active",
      status: "retained",
      root: {
        kind: "root",
        contractVersion: 1,
        deviceId: "device",
        sequence: "9007199254740993",
        actionCount: 3,
      },
      effectSets: [
        { id: "later", source: "rebase", executionCount: 2 },
        { id: "origin", source: "origin", executionCount: 3 },
      ],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    const unselected = inspect("unselected-image-root", "--json");
    expect(unselected.status, unselected.stderr).toBe(0);
    expect(JSON.parse(unselected.stdout)).toMatchObject({
      status: "retained",
      root: { kind: "extra", actionCount: 1 },
      effectSets: [{ id: "unselected-origin", source: "origin" }],
      selectedEffectSets: [],
    });
    const absent = inspect("never-recorded", "--json");
    expect(absent.status, absent.stderr).toBe(0);
    expect(JSON.parse(absent.stdout)).toMatchObject({
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [],
    });
    for (const id of ["generated-1", " "]) {
      const refused = inspect(id, "--json");
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
    }
    const text = inspect("image-root");
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain("Original sequence: 9007199254740993");
    expect(text.stdout).toContain("Selected set: later (ordinal 0)");
    for (const output of [selected.stdout, unselected.stdout, text.stdout])
      for (const privateField of [
        "kozane-image:",
        '"input"',
        '"generated"',
        '"before"',
        '"after"',
        '"projection"',
      ])
        expect(output).not.toContain(privateField);
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
    expect(await fs.readdir(join(f.destinationRoot, "validation-scratch"))).toEqual([]);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "matches trusted %s origin requests through the CLI without exposing payloads or changing state",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const expectations = await prepareRecoveryCli(f);
    const originFile = join(f.destinationRoot, "trusted-origin.json");
    const request = recoveryOriginRequest(f);
    await fs.writeFile(originFile, JSON.stringify(request));
    const inspect = (...flags: string[]) =>
      runRecoveryCommand(f.destinationRoot, "origin", expectations, originFile, ...flags);
    const databaseFile = ".kozane/kozane.db";
    const staged = await recoveryState(f.destinationRoot, databaseFile);
    const stagedFiles = await recoveryFiles(f.destinationRoot);
    const missing = inspect("--json");
    expect(missing.status, missing.stderr).toBe(0);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      phase: "staged",
      rootId: "image-root",
      originEffectSetId: "origin",
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(staged);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(stagedFiles);
    await activateStagedRecoveryDestination({
      ...f.options,
      root: f.destinationRoot,
      db: f.destination,
    });
    await fs.copyFile(
      join(f.destinationRoot, "destination.sqlite"),
      join(f.destinationRoot, databaseFile),
    );
    const before = await recoveryState(f.destinationRoot, databaseFile);
    const files = await recoveryFiles(f.destinationRoot);
    const matched = inspect("--json");
    expect(matched.status, matched.stderr).toBe(0);
    expect(JSON.parse(matched.stdout)).toMatchObject({
      phase: "active",
      status: "recorded",
      rootId: "image-root",
      originEffectSetId: "origin",
      root: { sequence: "9007199254740993", actionCount: 3 },
      effectSets: [
        { id: "later", source: "rebase" },
        { id: "origin", source: "origin" },
      ],
      selectedEffectSets: [{ id: "later", ordinal: 0 }],
    });
    const text = inspect();
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain("History: recorded");
    expect(text.stdout).toContain("Expected origin set: origin");
    for (const output of [matched.stdout, text.stdout])
      for (const hidden of [
        "kozane-image:",
        '"input"',
        '"generated"',
        '"before"',
        '"after"',
        '"projection"',
      ])
        expect(output).not.toContain(hidden);
    for (const conflict of [
      { ...request, capture: { ...request.capture, id: "later" } },
      { ...request, capture: { ...request.capture, deviceId: "foreign" } },
      { ...request, capture: { ...request.capture, source: "rebase" } },
      { ...request, generated: {} },
      { ...request, invocation: { ...request.invocation, input: { changed: "private-input" } } },
      { ...request, invocation: { ...request.invocation, id: "missing-root" } },
    ]) {
      await fs.writeFile(originFile, JSON.stringify(conflict));
      const refused = inspect("--json");
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).not.toContain("private-input");
    }
    await fs.writeFile(
      originFile,
      JSON.stringify({
        ...request,
        capture: { ...request.capture, id: "unused-set" },
        invocation: {
          id: "unused-root",
          kind: "system.repair",
          contractVersion: 1,
          input: { args: {}, body: { target: "inventories" } },
        },
        generated: {},
      }),
    );
    const absent = inspect("--json");
    expect(absent.status, absent.stderr).toBe(0);
    expect(JSON.parse(absent.stdout)).toMatchObject({
      status: "absent",
      root: null,
      effectSets: [],
      selectedEffectSets: [],
    });
    expect(await recoveryState(f.destinationRoot, databaseFile)).toEqual(before);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    expect(existsSync(join(f.destinationRoot, "ignored-override.sqlite"))).toBe(false);
    expect(await fs.readdir(join(f.destinationRoot, "validation-scratch"))).toEqual([]);
  },
  120_000,
);
