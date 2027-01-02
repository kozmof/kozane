/** Trusted recovery validation and destination staging. These helpers do not activate a workspace. */
export {
  captureRecoveryCheckpoint,
  type RecoveryCheckpointHistory,
  type CapturedRecoveryCheckpoint,
} from "./actions/recovery-checkpoint-capture.js";
export {
  SHARED_RECOVERY_RETAINED_HISTORY_VERSION,
  SHARED_RECOVERY_RETAINED_CHECKPOINT_VERSION,
  parseSharedRecoveryRetainedHistory,
  parseSharedRecoveryRetainedCheckpoint,
  describeSharedRecoveryRetainedHistory,
  requireSharedRecoveryRetainedCheckpoint,
  validateSharedRecoveryRetainedHistory,
  sharedRecoveryRetainedAssetManifest,
  parseSharedRecoveryRetainedImages,
  type SharedRecoveryEffectSetSource,
  type SharedRecoveryRetainedSelection,
  type SharedRecoveryRetainedSet,
  type SharedRecoveryRetainedHistory,
  type SharedRecoveryRetainedCheckpoint,
  type SharedRecoveryRetainedImages,
} from "./actions/shared-recovery-retained-history.js";
export {
  parseSharedRecoveryActionCheckpointRecord,
  readSharedRecoveryActionCheckpoint,
  inspectSharedRecoveryActionCheckpoint,
  rememberSharedRecoveryActionCheckpoint,
  rememberSharedRecoveryActionCheckpointInTx,
  requireStoredSharedRecoveryActionCheckpoint,
  type SharedRecoveryActionCheckpointBinding,
} from "./actions/shared-recovery-action-store.js";
export {
  SHARED_RECOVERY_ACTIONS_VERSION,
  SHARED_RECOVERY_ACTION_CHECKPOINT_VERSION,
  parseSharedRecoveryActionHistory,
  parseSharedRecoveryActionCheckpoint,
  describeSharedRecoveryActions,
  requireSharedRecoveryActionCheckpoint,
  sharedRecoveryActionAssetManifest,
  type SharedRecoveryActionSelection,
  type SharedRecoveryActionRecord,
  type SharedRecoveryActionHistory,
  type SharedRecoveryActionCheckpoint,
} from "./actions/shared-recovery-actions.js";
export {
  parseSharedRecoveryExecutionCheckpointRecord,
  readSharedRecoveryExecutionCheckpoint,
  inspectSharedRecoveryExecutionCheckpoint,
  rememberSharedRecoveryExecutionCheckpoint,
  rememberSharedRecoveryExecutionCheckpointInTx,
  requireStoredSharedRecoveryExecutionCheckpoint,
  type SharedRecoveryExecutionCheckpointBinding,
} from "./actions/shared-recovery-execution-store.js";
export {
  SHARED_RECOVERY_EXECUTIONS_VERSION,
  SHARED_RECOVERY_EXECUTION_CHECKPOINT_VERSION,
  parseSharedRecoveryExecutionHistory,
  parseSharedRecoveryExecutionCheckpoint,
  describeSharedRecoveryExecutions,
  requireSharedRecoveryExecutionCheckpoint,
  sharedRecoveryExecutionAssetManifest,
  type SharedRecoveryExecutionSelection,
  type SharedRecoveryExecutionSet,
  type SharedRecoveryExecutionHistory,
  type SharedRecoveryExecutionCheckpoint,
} from "./actions/shared-recovery-executions.js";
export {
  parseRecoveryAssetCheckpointRecord,
  readRecoveryAssetCheckpoint,
  inspectRecoveryAssetCheckpoint,
  rememberRecoveryAssetCheckpoint,
  rememberRecoveryAssetCheckpointInTx,
  requireStoredRecoveryAssetCheckpoint,
} from "./actions/recovery-asset-store.js";
export {
  RECOVERY_ASSET_PAYLOAD_VERSION,
  RECOVERY_ASSET_CHECKPOINT_VERSION,
  parseRecoveryAssetCheckpoint,
  parseRecoveryAssetPayload,
  describeRecoveryAssets,
  requireRecoveryAssetCheckpoint,
  type RecoveryAssetPayload,
  type RecoveryAssetCheckpoint,
} from "./actions/recovery-asset-checkpoint.js";
export {
  SHARED_RECOVERY_PROJECTION_VERSION,
  SharedRecoveryError,
  parseSharedRecoveryProjection,
  reconstructSharedRecoveryProjection,
  validateSharedRecoveryProjection,
  type SharedRecoveryProjection,
  type SharedRecoverySelection,
  type SharedRecoveryEffect,
  type SharedRecoveryHistory,
} from "./actions/shared-recovery.js";
export {
  SHARED_RECOVERY_HISTORY_VERSION,
  SHARED_RECOVERY_CHECKPOINT_VERSION,
  parseSharedRecoveryCheckpoint,
  parseSharedRecoveryHistoryPayload,
  describeSharedRecoveryHistory,
  requireSharedRecoveryCheckpoint,
  validateSharedRecoveryCheckpoint,
  type SharedRecoveryCheckpoint,
  type SharedRecoveryHistoryPayload,
} from "./actions/shared-recovery-checkpoint.js";
export {
  parseSharedRecoveryCheckpointRecord,
  rememberSharedRecoveryCheckpoint,
  rememberSharedRecoveryCheckpointInTx,
  readSharedRecoveryCheckpoint,
  inspectSharedRecoveryCheckpoint,
  validateStoredSharedRecoveryCheckpoint,
  type SharedRecoveryCheckpointBinding,
} from "./actions/shared-recovery-store.js";
export {
  LOCAL_RECOVERY_VERSION,
  LocalRecoveryError,
  captureLocalRecoverySnapshot,
  parseLocalRecoverySnapshot,
  parseLocalRecoveryIdentity,
  requireLocalRecoveryIdentity,
  type LocalRecoveryIdentity,
  type LocalRecoverySelection,
  type LocalRecoverySnapshot,
} from "./actions/local-recovery.js";
export {
  LOCAL_RECOVERY_CHECKPOINT_VERSION,
  captureLocalRecoveryCheckpoint,
  describeLocalRecoverySnapshot,
  parseLocalRecoveryCheckpoint,
  parseLocalRecoveryCheckpointKey,
  parseLocalRecoveryCheckpointRecord,
  requireLocalRecoveryCheckpoint,
  type LocalRecoveryCheckpoint,
  type LocalRecoveryCheckpointKey,
} from "./actions/local-recovery-checkpoint.js";
export { localRecoveryAssetManifest } from "./actions/local-recovery-assets.js";
export {
  parseSharedRecoveryHistoryImages,
  sharedRecoveryAssetManifest,
  type SharedRecoveryHistoryImages,
} from "./actions/shared-recovery-assets.js";
export {
  rememberLocalRecoveryCheckpoint,
  rememberLocalRecoveryCheckpointInTx,
  readLocalRecoveryCheckpoint,
  inspectLocalRecoveryCheckpoint,
} from "./actions/local-recovery-store.js";
export {
  validateLocalRecoverySnapshot,
  validateLocalRecoveryCheckpoint,
  validateStoredLocalRecoveryCheckpoint,
} from "./actions/local-recovery-validation.js";
export {
  parseSharedRecoveryRetainedCheckpointRecord,
  rememberSharedRecoveryRetainedCheckpoint,
  rememberSharedRecoveryRetainedCheckpointInTx,
  readSharedRecoveryRetainedCheckpoint,
  inspectSharedRecoveryRetainedCheckpoint,
  requireStoredSharedRecoveryRetainedCheckpoint,
  type SharedRecoveryRetainedCheckpointBinding,
} from "./actions/shared-recovery-retained-store.js";
export {
  RETAINED_RECOVERY_ASSET_PAYLOAD_VERSION,
  RETAINED_RECOVERY_ASSET_CHECKPOINT_VERSION,
  parseRetainedRecoveryAssetPayload,
  parseRetainedRecoveryAssetCheckpoint,
  describeRetainedRecoveryAssets,
  requireRetainedRecoveryAssetCheckpoint,
  type RetainedRecoveryAssetPayload,
  type RetainedRecoveryAssetCheckpoint,
  type RetainedRecoveryAssetSources,
} from "./actions/retained-recovery-asset-checkpoint.js";
export {
  parseRetainedRecoveryAssetCheckpointRecord,
  readRetainedRecoveryAssetCheckpoint,
  inspectRetainedRecoveryAssetCheckpoint,
  rememberRetainedRecoveryAssetCheckpoint,
  rememberRetainedRecoveryAssetCheckpointInTx,
  requireStoredRetainedRecoveryAssetCheckpoint,
} from "./actions/retained-recovery-asset-store.js";
export {
  SHARED_RECOVERY_ACTION_ARCHIVE_VERSION,
  SHARED_RECOVERY_ACTION_ARCHIVE_CHECKPOINT_VERSION,
  parseSharedRecoveryActionArchive,
  parseSharedRecoveryActionArchiveCheckpoint,
  describeSharedRecoveryActionArchive,
  requireSharedRecoveryActionArchiveCheckpoint,
  sharedRecoveryActionArchiveAssetManifest,
  type SharedRecoveryActionArchiveSelection,
  type SharedRecoveryActionArchive,
  type SharedRecoveryActionArchiveCheckpoint,
  type SharedRecoveryActionArchiveSources,
} from "./actions/shared-recovery-action-archive.js";
export {
  parseSharedRecoveryActionArchiveCheckpointRecord,
  readSharedRecoveryActionArchiveCheckpoint,
  inspectSharedRecoveryActionArchiveCheckpoint,
  rememberSharedRecoveryActionArchiveCheckpoint,
  rememberSharedRecoveryActionArchiveCheckpointInTx,
  requireStoredSharedRecoveryActionArchiveCheckpoint,
  type SharedRecoveryActionArchiveCheckpointBinding,
} from "./actions/shared-recovery-action-archive-store.js";
export {
  SHARED_RECOVERY_RUN_ARCHIVE_VERSION,
  SHARED_RECOVERY_RUN_ARCHIVE_CHECKPOINT_VERSION,
  parseSharedRecoveryRunArchive,
  parseSharedRecoveryRunArchiveCheckpoint,
  describeSharedRecoveryRunArchive,
  requireSharedRecoveryRunArchiveCheckpoint,
  validateSharedRecoveryRunArchive,
  sharedRecoveryRunArchiveAssetManifest,
  type SharedRecoveryRunArchive,
  type SharedRecoveryRunArchiveCheckpoint,
  type SharedRecoveryRunArchiveSources,
} from "./actions/shared-recovery-run-archive.js";
export {
  parseSharedRecoveryRunArchiveCheckpointRecord,
  readSharedRecoveryRunArchiveCheckpoint,
  inspectSharedRecoveryRunArchiveCheckpoint,
  rememberSharedRecoveryRunArchiveCheckpoint,
  rememberSharedRecoveryRunArchiveCheckpointInTx,
  requireStoredSharedRecoveryRunArchiveCheckpoint,
  type SharedRecoveryRunArchiveCheckpointBinding,
} from "./actions/shared-recovery-run-archive-store.js";
export {
  RUN_ARCHIVE_ASSET_PAYLOAD_VERSION,
  RUN_ARCHIVE_ASSET_CHECKPOINT_VERSION,
  parseRunArchiveAssetPayload,
  parseRunArchiveAssetCheckpoint,
  describeRunArchiveAssets,
  requireRunArchiveAssetCheckpoint,
  type RunArchiveAssetPayload,
  type RunArchiveAssetCheckpoint,
  type RunArchiveAssetSources,
} from "./actions/run-archive-asset-checkpoint.js";
export {
  parseRunArchiveAssetCheckpointRecord,
  readRunArchiveAssetCheckpoint,
  inspectRunArchiveAssetCheckpoint,
  rememberRunArchiveAssetCheckpoint,
  rememberRunArchiveAssetCheckpointInTx,
  requireStoredRunArchiveAssetCheckpoint,
} from "./actions/run-archive-asset-store.js";
export {
  RECOVERY_BUNDLE_INDEX_VERSION,
  RECOVERY_BUNDLE_CHECKPOINT_VERSION,
  parseRecoveryBundleIndex,
  parseRecoveryBundleCheckpoint,
  parseRecoveryBundleSources,
  describeRecoveryBundleIndex,
  requireRecoveryBundleCheckpoint,
  type RecoveryBundlePayloadKind,
  type RecoveryBundlePayloadReference,
  type RecoveryBundleIndex,
  type RecoveryBundleCheckpoint,
  type RecoveryBundleSources,
} from "./actions/recovery-bundle-index.js";
export {
  parseLocalRecoveryInstallationRecord,
  readLocalRecoveryInstallation,
  inspectLocalRecoveryInstallation,
  checkLocalRecoveryInstallation,
  installLocalRecoverySnapshot,
} from "./actions/local-recovery-installation.js";
export {
  parseSharedRecoveryInstallationRecord,
  readSharedRecoveryInstallation,
  inspectSharedRecoveryInstallation,
  checkSharedRecoveryInstallation,
  installSharedRecoverySnapshot,
} from "./actions/shared-recovery-installation.js";
export {
  parseSharedOnlyRecoveryInstallationRecord,
  readSharedOnlyRecoveryInstallation,
  inspectSharedOnlyRecoveryInstallation,
  checkSharedOnlyRecoveryInstallation,
  installSharedOnlyRecoverySnapshot,
  type SharedOnlyRecoveryInstallation,
} from "./actions/shared-only-recovery-installation.js";
export {
  readPendingRecoveryFileOperations,
  inspectPendingRecoveryFileOperations,
  type PendingRecoveryFileOperationOptions,
  type PendingRecoveryFileOperationPage,
} from "./actions/recovery-file-operations.js";
export {
  readRecoveryStagingDestination,
  inspectRecoveryStagingDestination,
  type RecoveryStagingDestination,
} from "./actions/recovery-staging-destination.js";

export {
  captureActionHistoryCheckpoint,
  type ActionHistoryCheckpointSelection,
  type CapturedActionHistoryCheckpoint,
} from "./actions/action-history-checkpoint.js";

export {
  rememberActionHistoryCheckpoint,
  rememberActionHistoryCheckpointInTx,
  type ActionHistoryCheckpointDescriptors,
  type RememberedActionHistoryCheckpoint,
} from "./actions/action-history-checkpoint-store.js";

export {
  describeActionHistoryCheckpointAssets,
  type ActionHistoryCheckpointAssetSources,
} from "./actions/action-history-checkpoint-assets.js";

export {
  captureActionHistoryArchives,
  type ActionHistoryArchivesSelection,
  type CapturedActionHistoryArchives,
} from "./actions/action-history-archives.js";

export {
  describeActionHistoryArchiveAssets,
  type ActionHistoryArchiveAssetSources,
} from "./actions/action-history-archive-assets.js";

export {
  installRecoveryActionHistory,
  inspectRecoveryMaterialization,
  inspectRecoveryActivationProgress,
  type RecoveryActivationProgress,
  installRecoveryMaterialization,
  verifyRecoveryActivation,
  blockRecoveryWrites,
  activateRecoveryEpoch,
  readRecoveryEpochActivation,
  type RecoveryEpochActivation,
  readRecoveryWriteBlock,
  type RecoveryWriteBlockInstallation,
  readRecoveryMaterializationInstallation,
  type RecoveryMaterializationRecord,
  type RecoveryMaterializationInstallation,
  type RecoveryMaterializationOptions,
  type RecoveryMaterializationInspection,
  RecoveryActionHistoryError,
  type RecoveryActionHistoryOptions,
  type RecoveryActionHistoryInstallation,
} from "./actions/recovery-action-history.js";
export {
  readActiveRecoveryMaterialization,
  captureActiveRecoveryCheckpoint,
} from "./actions/recovery-materialization.js";
export {
  readActionWorkspaceMaterialization,
  captureActionWorkspaceCheckpoint,
} from "./actions/workspace-materialization.js";
export {
  stageActionWorkspaceInitialization,
  stageActionWorkspaceInitializationWithAssets,
  beginActionWorkspaceEpochTransition,
  beginActionWorkspaceEpochTransitionWithAssets,
  runActionWorkspaceMigrationBatch,
  repairActionWorkspaceInitialization,
  prepareActionWorkspaceBaseline,
  activateActionWorkspaceBaseline,
  inspectActionWorkspaceTransition,
  stageActionWorkspaceRestoration,
  installActionWorkspaceRestorationInTx,
  type ActionWorkspaceTransition,
  type ActionWorkspaceInitialization,
} from "./actions/workspace-maintenance.js";
export { type ActionWorkspaceBaseline } from "./actions/workspace-baseline.js";
export {
  captureActionWorkspaceArchives,
  describeActionWorkspaceRecoveryBundle,
} from "./actions/workspace-archives.js";
