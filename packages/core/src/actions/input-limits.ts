/** Size limits for recorded action inputs. */
import {
  INPUT_MAX_NODES,
  INPUT_MAX_STRING_UNITS,
  type InputLimits,
} from "../services/prepare-input.js";

/**
 * An import carries a whole workspace in one input, so a backup of a normal workspace exceeds the
 * limits that protect ordinary edits. These limits bound memory and keep the recorded JSON below
 * SQLite's maximum value length.
 */
export const IMPORT_INPUT_LIMITS: InputLimits = Object.freeze({
  nodes: 5_000_000,
  stringUnits: 128 * 1024 * 1024,
});
/** A composition records the inputs of its children, which can be one import and ordinary edits. */
export const COMPOSITION_INPUT_LIMITS: InputLimits = Object.freeze({
  nodes: IMPORT_INPUT_LIMITS.nodes + INPUT_MAX_NODES,
  stringUnits: IMPORT_INPUT_LIMITS.stringUnits + INPUT_MAX_STRING_UNITS,
});
const ordinary: InputLimits = Object.freeze({
  nodes: INPUT_MAX_NODES,
  stringUnits: INPUT_MAX_STRING_UNITS,
});

export function actionInputLimits(kind: string): InputLimits {
  if (kind === "system.import") return IMPORT_INPUT_LIMITS;
  return kind === "system.compose" ? COMPOSITION_INPUT_LIMITS : ordinary;
}
