import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  actionContractsV8,
  type ActionInputsV8,
  type ActionKindV8,
} from "../../core/src/actions/contracts-v8.js";
import { prepareActionInputForContracts } from "../../core/src/actions/invocation.js";
import { migrations } from "../../core/src/generated/migrations.js";
import {
  actionInputSamples as samples,
  actionContractRegistries,
} from "./test-utils/action-contracts.js";

const versions = actionContractRegistries();
const firstSchemas = [19, 20, 20, 39, 39, 39, 39, 39];
const rows = readFileSync(resolve("docs/action-contract-inventory.md"), "utf8")
  .split("\n")
  .filter((line) => /^\| `[a-z]+\./.test(line))
  .map((line) => {
    const [kind, first, routing, body, eligibility, handler] = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    return {
      kind: kind.replaceAll("`", ""),
      first: Number(first),
      routing: routing ? routing.split(", ") : [],
      body: body !== "none",
      eligibility,
      handler,
    };
  });

it("documents each registered kind once with its first version, envelope and handler", () => {
  const kinds = Object.keys(actionContractsV8).sort();
  expect(rows.map((row) => row.kind).sort()).toEqual(kinds);
  expect(Object.keys(samples).sort()).toEqual(kinds);
  for (const row of rows) {
    const kind = row.kind as ActionKindV8;
    const sample = samples[kind];
    expect(row.first, kind).toBe(
      versions.findIndex(({ contracts }) => Object.hasOwn(contracts, kind)) + 1,
    );
    expect(row.routing.slice().sort(), kind).toEqual(Object.keys(sample.args).sort());
    expect(row.body, kind).toBe(Object.hasOwn(sample, "body"));
    expect(row.eligibility, kind).toBe(actionContractsV8[kind]);
    expect(row.handler, kind).not.toBe("");
  }
});

describe.each(versions)("contract version $registry.contractVersion", ({ contracts, registry }) => {
  it("supports the complete audited schema range and refuses both boundaries", () => {
    const first = firstSchemas[registry.contractVersion - 1];
    expect(registry.supportsSchema(first - 1)).toBe(false);
    for (let schema = first; schema <= migrations.at(-1)!.idx; schema++)
      expect(registry.supportsSchema(schema), `schema ${schema}`).toBe(true);
    expect(registry.supportsSchema(migrations.at(-1)!.idx + 1)).toBe(false);
  });

  it("admits complete original envelopes and preserves historical handler eligibility", () => {
    expect(registry.supportsSchema(45)).toBe(true);
    for (const [kind, input] of Object.entries(samples) as [
      ActionKindV8,
      ActionInputsV8[ActionKindV8],
    ][]) {
      const prepare = () => prepareActionInputForContracts(kind, input, contracts);
      if (!Object.hasOwn(contracts, kind)) {
        expect(prepare, kind).toThrow("Unknown action kind");
        expect(() => registry.assertSyncable(kind), kind).toThrow("Unknown action kind");
        continue;
      }
      expect(prepare(), kind).toEqual(input);
      if (contracts[kind as keyof typeof contracts] === "syncable")
        expect(() => registry.assertSyncable(kind), kind).not.toThrow();
      else expect(() => registry.assertSyncable(kind), kind).toThrow("local-only");
    }
  });

  it("refuses missing, extra and mistyped routing and body presence for every admitted kind", () => {
    for (const [kind, input] of Object.entries(samples) as [
      ActionKindV8,
      ActionInputsV8[ActionKindV8],
    ][]) {
      if (!Object.hasOwn(contracts, kind)) continue;
      const refuse = (value: unknown) =>
        expect(() => prepareActionInputForContracts(kind, value, contracts), kind).toThrow();
      refuse(null);
      refuse({ ...input, args: null });
      refuse({ ...input, args: [] });
      refuse({ ...input, args: { ...input.args, extra: "unrecorded" } });
      refuse({ ...input, keepalive: true });
      const { args, ...withoutArgs } = input;
      refuse(withoutArgs);
      for (const key of Object.keys(args)) {
        const missing = { ...args } as Record<string, unknown>;
        delete missing[key];
        refuse({ ...input, args: missing });
        refuse({ ...input, args: { ...args, [key]: 1 } });
      }
      const changedBody = { ...input } as { args: object; body?: unknown };
      if (Object.hasOwn(input, "body")) delete changedBody.body;
      else changedBody.body = {};
      refuse(changedBody);
    }
  });
});
