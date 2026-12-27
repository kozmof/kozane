/** Remove durable history only when constructing historical migration fixtures. */
import { canonicalSchemaManifest } from "../../../core/src/generated/schema-manifest.js";
import { migrations } from "../../../core/src/generated/migrations.js";
const legacyTimestampTrigger = migrations
  .find(({ idx }) => idx === 19)!
  .statements.find((statement) =>
    statement.includes("CREATE TRIGGER `card_stamp_missing_timestamps`"),
  )!;
/** Remove later capture and enrollment authority before downgrading a fixture. */
export const UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL = [
  ...canonicalSchemaManifest
    .filter((entry) => entry.type === "trigger" && entry.name.startsWith("kozane_action_capture_"))
    .map((entry) => `DROP TRIGGER "${entry.name}"`),
  "DROP TABLE kozane_action_capture_effect",
  "DROP TABLE kozane_action_capture_context",
  ...canonicalSchemaManifest
    .filter(
      (entry) =>
        entry.type === "trigger" &&
        entry.name.startsWith("recovery_write_block_") &&
        entry.table !== "recovery_write_block",
    )
    .map((entry) => `DROP TRIGGER "${entry.name}"`),
  ...migrations
    .find((migration) => migration.idx === 44)!
    .statements.filter((statement) => statement.includes("CREATE TRIGGER recovery_write_block_")),
  "DROP TABLE action_workspace_run_context",
  ...canonicalSchemaManifest
    .filter(
      (entry) => entry.type === "trigger" && entry.name.startsWith("action_workspace_selection_"),
    )
    .map((entry) => `DROP TRIGGER "${entry.name}"`),
  "DROP TABLE action_workspace_selection",
  "DROP TABLE action_workspace_boundary",
  "DROP TABLE action_workspace_transition",
  "DROP TABLE action_workspace_baseline",
  ...canonicalSchemaManifest
    .filter((entry) => entry.type === "trigger" && entry.name.startsWith("action_workspace_guard_"))
    .map((entry) => `DROP TRIGGER "${entry.name}"`),
  "DROP TABLE action_workspace_enrollment",
];
export const UNDO_RECOVERY_WRITE_GUARDS_SQL = [
  ...UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL,
  ...canonicalSchemaManifest
    .filter((entry) => entry.type === "trigger" && entry.name.startsWith("recovery_write_block_"))
    .map((entry) => `DROP TRIGGER "${entry.name}"`),
];
export const UNDO_ACTION_HISTORY_SQL = [
  ...UNDO_RECOVERY_WRITE_GUARDS_SQL,
  // Schema 46's timestamp admission references action_context. Restore the
  // historical trigger before removing that table or rebuilding older schemas.
  "DROP TRIGGER card_stamp_missing_timestamps",
  legacyTimestampTrigger,
  "DROP TABLE action_context",
  "DROP TABLE action_effect",
  "DROP TABLE action_execution",
  "DROP TABLE action_effect_set",
  "DROP TABLE action",
] as const;

/** Undo schema 20 only when building historical migration fixtures. */
export const UNDO_TASKSPACE_LOCAL_SQL = [
  ...UNDO_ACTION_HISTORY_SQL,
  "DROP TABLE recovery_materialization",
  "DROP TABLE recovery_epoch_activation",
  "DROP TABLE action_capture_scope",
  "DROP TABLE recovery_write_block",
  "DROP TABLE recovery_materialization_installation",
  "DROP TABLE shared_only_recovery_installation",
  "DROP TABLE shared_recovery_installation",
  "DROP TABLE local_recovery_installation",
  "DROP TABLE local_recovery_run_assets",
  "DROP TABLE local_recovery_run_archives",
  "DROP TABLE local_recovery_action_archives",
  "DROP TABLE local_recovery_retained_assets",
  "DROP TABLE local_recovery_retained_history",
  "DROP TABLE local_recovery_actions",
  "DROP TABLE local_recovery_executions",
  "DROP TABLE local_recovery_assets",
  "DROP TABLE local_recovery_shared_history",
  "DROP TABLE local_recovery_checkpoint",
  "DROP TABLE local_asset_manifest",
  "DROP TABLE local_image_upload",
  "DROP TABLE local_file_operation",
  "ALTER TABLE taskspace ADD COLUMN path text",
  "ALTER TABLE taskspace ADD COLUMN path_kind text DEFAULT 'workspace_relative' NOT NULL",
  "ALTER TABLE taskspace ADD COLUMN last_seen_at integer",
  "UPDATE taskspace SET path=(SELECT path FROM taskspace_local WHERE taskspace_id=taskspace.id),path_kind=coalesce((SELECT path_kind FROM taskspace_local WHERE taskspace_id=taskspace.id),'workspace_relative'),last_seen_at=(SELECT last_seen_at FROM taskspace_local WHERE taskspace_id=taskspace.id)",
  "DROP TABLE taskspace_local",
] as const;
