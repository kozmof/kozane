import { canonicalSchemaManifest } from "../generated/schema-manifest.js";
import type { SchemaManifest } from "../schema-types.js";

export class ActionTriggerPolicyError extends Error {
  override readonly name = "ActionTriggerPolicyError";
}

/** Validate business triggers while admitting exact canonical capture infrastructure. */
export function requireCaptureTriggerPolicy(
  manifest: SchemaManifest,
  sharedTables: readonly string[],
) {
  const shared = new Set(sharedTables);
  for (const trigger of manifest) {
    if (trigger.type !== "trigger" || !shared.has(trigger.table)) continue;
    const infrastructure =
      trigger.name.startsWith("kozane_action_capture_") &&
      canonicalSchemaManifest.find(
        (entry) =>
          entry.type === "trigger" && entry.name === trigger.name && entry.table === trigger.table,
      );
    if (
      infrastructure &&
      (infrastructure === trigger ||
        JSON.stringify(infrastructure.sql) === JSON.stringify(trigger.sql))
    )
      continue;
    const tokens = trigger.sql?.map((token) => token.toUpperCase()) ?? [];
    const declaration = tokens.indexOf("TRIGGER");
    let timing = declaration + 1;
    if (tokens[timing] === "IF" && tokens[timing + 1] === "NOT" && tokens[timing + 2] === "EXISTS")
      timing += 3;
    timing++; // The trigger name is one quoted or unquoted token.
    if (tokens[timing] === ".") timing += 2; // Optional schema-qualified name.
    const start = tokens.indexOf("BEGIN", timing + 1);
    const end = tokens.lastIndexOf("END");
    if (declaration < 0 || start < 0 || end <= start)
      throw new ActionTriggerPolicyError(
        `Capture requires a complete trigger definition: ${trigger.name}`,
      );
    const body = tokens.slice(start + 1, end);
    const statements: string[][] = [[]];
    for (const token of body) {
      if (token === ";") statements.push([]);
      else statements.at(-1)!.push(token);
    }
    const writes = statements.filter(([verb]) =>
      ["INSERT", "UPDATE", "DELETE", "REPLACE"].includes(verb),
    );
    if (writes.length && tokens[timing] !== "AFTER")
      throw new ActionTriggerPolicyError(
        `Mutating business triggers must run AFTER writes: ${trigger.name}`,
      );
    if (
      writes.some(
        ([verb, modifier, policy]) =>
          verb === "REPLACE" || (modifier === "OR" && ["IGNORE", "REPLACE"].includes(policy)),
      ) ||
      tokens.some(
        (token, index) =>
          token === "RAISE" && tokens[index + 1] === "(" && tokens[index + 2] === "IGNORE",
      ) ||
      body.some((token, index) => token === "ON" && body[index + 1] === "CONFLICT")
    )
      throw new ActionTriggerPolicyError(
        `Capture refuses skipped or replacement business writes: ${trigger.name}`,
      );
  }
}
