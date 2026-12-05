/** History is transported through retained-history protocols, never as application rows. */
export const actionHistoryTableNames: readonly string[] = Object.freeze([
  "action",
  "action_effect_set",
  "action_execution",
  "action_effect",
  "action_context",
]);
