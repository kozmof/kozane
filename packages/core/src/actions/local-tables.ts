/** Device-local rows never belong to a shared projection or effect set. */
export const localTableNames: readonly string[] = Object.freeze([
  "taskspace_local",
  "local_file_operation",
  "local_image_upload",
  "local_asset_manifest",
  "local_recovery_checkpoint",
  "local_recovery_shared_history",
  "local_recovery_assets",
  "local_recovery_executions",
  "local_recovery_actions",
  "local_recovery_retained_history",
  "local_recovery_retained_assets",
  "local_recovery_action_archives",
  "local_recovery_run_archives",
  "local_recovery_run_assets",
]);

/** Runtime execution, workspace and destination authority never belong to transport or shared rows. */
export const recoveryDestinationTableNames: readonly string[] = Object.freeze([
  "action_workspace_enrollment",
  "action_workspace_baseline",
  "action_workspace_transition",
  "action_workspace_boundary",
  "action_workspace_selection",
  "action_workspace_run_context",
  "local_recovery_installation",
  "shared_recovery_installation",
  "shared_only_recovery_installation",
  "recovery_materialization_installation",
  "recovery_write_block",
  "action_capture_scope",
  "kozane_action_capture_context",
  "kozane_action_capture_effect",
  "recovery_epoch_activation",
  "recovery_materialization",
]);
