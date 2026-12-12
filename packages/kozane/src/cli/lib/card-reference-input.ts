import { ownStringArray } from "./string-array-input.js";

/** Copy dense card reference arrays without reading accessor-backed entries or extra fields. */
export function ownCardReferences(input: unknown, message = "Invalid card references"): string[] {
  return ownStringArray(input, message);
}
