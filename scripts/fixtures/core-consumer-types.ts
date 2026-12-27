import {
  createServiceActionRegistryV8,
  composeActionsV8,
  type ActionInputsV8,
  type CompositionOptionsV8,
  type CompositionAccessV8,
  type LocalRecoveryHandlersV8,
  createServiceActionRegistryV7,
  composeActionsV7,
  type ActionInputsV7,
  type CompositionOptionsV7,
  type CompositionAccessV7,
  type LocalRecoveryHandlersV7,
} from "@kozane/core/actions";
import type {
  CardCreateInput,
  CardBatchCreateInput,
  Namespace,
  ValidationError,
  CardPositionUpdate,
  CardData,
  NamespaceDataSnapshot,
  TaskspaceFileTree,
  TaskspaceTruncation,
  TakenCard,
  Footprint,
  SlotPlacement,
  SharedTaskspace,
  ActionInputsV2,
  LocalRecoveryCheckpoint,
  LocalRecoveryCheckpointKey,
} from "@kozane/core";
import {
  planStow,
  squashCardPositions,
  scanTagPositions,
  groupHitRows,
  applyPalette,
  chunked,
  CARD_WIDTH_RANGE,
  byteLength,
  isPlainObject,
  entryNameIssue,
  errorMessage,
  parseLocalRecoveryCheckpoint,
  parseLocalRecoveryCheckpointRecord,
  type BoardRect,
  type CardContentCheck,
  type PathKind,
  type TagPosition,
  type TagHit,
} from "@kozane/core";
import { createServiceContext, withTx, withReadTx, records, type DB } from "@kozane/core/database";
// @ts-expect-error composeWrite was removed. Captured writes use the actions entry.
import { composeWrite } from "@kozane/core/database";
import {
  cards,
  namespaces,
  layers,
  partitions,
  taskspaces,
  cardBatch,
  inventories,
  scopes,
  warps,
  glues,
} from "@kozane/core/services";
/* oxlint-disable import/namespace -- Negative declarations verify removed record APIs. */
// @ts-expect-error Record repair writers were removed. Dispatch system.repair.
void records.inventory.repairInventories;
// @ts-expect-error Record repair writers were removed. Use a recording session.
void records.inventory.repairInventoriesInTx;
// @ts-expect-error The repair namespace keeps readers and result types only.
void records.inventoryRepair.repairInventories;
// @ts-expect-error The repair namespace keeps readers and result types only.
void records.inventoryRepair.repairInventoriesInTx;
// @ts-expect-error Scope membership transaction handlers are private. Record a scope or card action.
void records.scopeRel.addScopeRelInTx;
// @ts-expect-error Scope membership transaction handlers are private. Record a scope or card action.
void records.scopeRel.addScopeRelsInTx;
// @ts-expect-error Scope membership transaction handlers are private. Record a scope or card action.
void records.scopeRel.addScopeMembersInTx;
// @ts-expect-error Scope membership transaction handlers are private. Record a scope or card action.
void records.scopeRel.removeScopeMembersFromNamespaceInTx;
// @ts-expect-error Structural transaction handlers are private. Record layer or partition actions.
void records.layer.deleteLayerCascadingInTx;
// @ts-expect-error Structural transaction handlers are private. Record layer or partition actions.
void records.layer.reorderLayersInTx;
// @ts-expect-error Structural transaction handlers are private. Record layer or partition actions.
void records.partition.deletePartitionCascadingInTx;
// @ts-expect-error Structural transaction handlers are private. Record layer or partition actions.
void records.composite.deletePartitionWithReassignInTx;
// @ts-expect-error Structural transaction handlers are private. Record layer or partition actions.
void records.composite.deleteLayerWithReassignInTx;
// @ts-expect-error Structural transaction handlers are private. Record layer or partition actions.
void records.compositeReassign.deletePartitionWithReassignInTx;
// @ts-expect-error Structural transaction handlers are private. Record layer or partition actions.
void records.compositeReassign.deleteLayerWithReassignInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.card.addCardInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.card.addCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.card.reassignPartitionCards;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.card.updateCardInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.card.updateNamespaceCardPositionsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.card.writeCardPositionsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.card.reassignCardsToPartitionInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.card.reassignCardsToLayerInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.card.reassignCardsStackOrderInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.composite.deleteNamespaceCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.composite.moveCardsToNamespaceInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.composite.squashNamespaceCardInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventory.addSquashInventoryInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventory.deleteInventoryInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventory.releaseCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventory.refitStoredCardInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventory.stowCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventory.takeCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.taskspace.addTaskspaceInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.taskspace.updateTaskspaceNameInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.taskspace.deleteTaskspaceInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.glue.dissolveOrphanGlueGroupsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.glue.unglueCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.glue.glueNamespaceCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.glue.unglueNamespaceCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.scope.deleteScopeFromNamespaceInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.namespace.createNamespaceInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.namespace.setDefaultNamespaceInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.namespace.deleteNamespaceInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.cardCreate.addCardInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.cardCreate.addCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.cardStacking.reassignCardsToLayerInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.cardStacking.reassignCardsStackOrderInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.cardUpdate.reassignPartitionCards;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.cardUpdate.updateCardInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.cardUpdate.updateNamespaceCardPositionsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.cardUpdate.writeCardPositionsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.cardUpdate.reassignCardsToPartitionInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.compositeCards.deleteNamespaceCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.compositeMove.moveCardsToNamespaceInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.compositeSquash.squashNamespaceCardInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventoryRows.addSquashInventoryInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventoryRows.deleteInventoryInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventorySlots.writePlacements;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventorySlots.releaseCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventoryStow.refitStoredCardInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventoryStow.stowCardsInTx;
// @ts-expect-error Shared record transaction writers are private. Use recorded actions.
void records.inventoryStow.takeCardsInTx;
/* oxlint-enable import/namespace */
// @ts-expect-error Private repair kernel has no published package subpath.
import { repairInventoriesInTx as privateRepairKernel } from "@kozane/core/dist/packages/core/src/api/internal/inventory-repair.js";
// @ts-expect-error Private membership handlers have no published package subpath.
import { addScopeRelsInTx as privateMembershipKernel } from "@kozane/core/dist/packages/core/src/api/internal/scope-rel.js";
// @ts-expect-error Structural transaction handlers have no published package subpath.
import { reorderLayersInTx as privateLayerReorder } from "@kozane/core/dist/packages/core/src/api/internal/layer.js";
// @ts-expect-error Internal handlers have no published package subpath.
import { createInTx as privateLayerHandler } from "@kozane/core/services/internal/layers";
import {
  createActionBindings,
  createActionHistoryCaptureHooks,
  readActionHistoryRoot,
  inspectActionHistoryOrigin,
  type ActionHistoryOriginExpectation,
  type ActionHistoryOriginInspection,
  effectAssetNames,
  selectAssetManifest,
  type ActionHistoryCaptureReceipt,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  createServiceActionRegistryV6,
  runActionGroup,
  composeActionsV3,
  composeActionsV4,
  composeActionsV5,
  composeActionsV6,
  withActionReplayTransaction,
  withActionRecordingTransaction,
  type ActionRecordingSession,
  ActionRecordingCleanupError,
  type ActionInputsV3,
  type CompositionAccessV3,
  type CompositionOptionsV3,
  type LocalRecoveryHandlersV3,
  type ActionInputsV4,
  type CompositionAccessV4,
  type CompositionOptionsV4,
  type LocalRecoveryHandlersV4,
  type ActionInputsV5,
  type CompositionAccessV5,
  type CompositionOptionsV5,
  type LocalRecoveryHandlersV5,
  type ActionInputsV6,
  type CompositionAccessV6,
  type CompositionOptionsV6,
  type LocalRecoveryHandlersV6,
  type ActionGroupResult,
  type ServiceActionContext,
} from "@kozane/core/actions";
import {
  captureLocalRecoveryCheckpoint,
  captureRecoveryCheckpoint,
  captureActionHistoryCheckpoint,
  captureActionHistoryArchives,
  type ActionHistoryArchivesSelection,
  type CapturedActionHistoryArchives,
  describeActionHistoryCheckpointAssets,
  describeActionHistoryArchiveAssets,
  type ActionHistoryArchiveAssetSources,
  type ActionHistoryCheckpointAssetSources,
  rememberActionHistoryCheckpoint,
  rememberActionHistoryCheckpointInTx,
  type ActionHistoryCheckpointDescriptors,
  type RememberedActionHistoryCheckpoint,
  type ActionHistoryCheckpointSelection,
  type CapturedActionHistoryCheckpoint,
  type CapturedRecoveryCheckpoint,
  type RecoveryCheckpointHistory,
  validateStoredLocalRecoveryCheckpoint,
  rememberLocalRecoveryCheckpoint,
  parseLocalRecoveryIdentity,
  type LocalRecoveryIdentity,
  type LocalRecoverySnapshot,
  parseSharedRecoveryProjection,
  validateSharedRecoveryProjection,
  reconstructSharedRecoveryProjection,
  type SharedRecoveryProjection,
  type SharedRecoveryHistory,
  type SharedRecoverySelection,
  type SharedRecoveryEffect,
  describeSharedRecoveryHistory,
  parseSharedRecoveryCheckpoint,
  parseSharedRecoveryHistoryPayload,
  requireSharedRecoveryCheckpoint,
  validateSharedRecoveryCheckpoint,
  type SharedRecoveryCheckpoint,
  type SharedRecoveryHistoryPayload,
  rememberSharedRecoveryCheckpoint,
  inspectSharedRecoveryCheckpoint,
  validateStoredSharedRecoveryCheckpoint,
  type SharedRecoveryCheckpointBinding,
  parseSharedRecoveryHistoryImages,
  sharedRecoveryAssetManifest,
  type SharedRecoveryHistoryImages,
  describeRecoveryAssets,
  parseRecoveryAssetPayload,
  parseRecoveryAssetCheckpoint,
  requireRecoveryAssetCheckpoint,
  type RecoveryAssetPayload,
  type RecoveryAssetCheckpoint,
  parseRecoveryAssetCheckpointRecord,
  rememberRecoveryAssetCheckpoint,
  rememberRecoveryAssetCheckpointInTx,
  readRecoveryAssetCheckpoint,
  inspectRecoveryAssetCheckpoint,
  requireStoredRecoveryAssetCheckpoint,
  describeSharedRecoveryExecutions,
  parseSharedRecoveryExecutionHistory,
  parseSharedRecoveryExecutionCheckpoint,
  requireSharedRecoveryExecutionCheckpoint,
  sharedRecoveryExecutionAssetManifest,
  type SharedRecoveryExecutionSelection,
  type SharedRecoveryExecutionSet,
  type SharedRecoveryExecutionHistory,
  type SharedRecoveryExecutionCheckpoint,
  parseSharedRecoveryExecutionCheckpointRecord,
  rememberSharedRecoveryExecutionCheckpoint,
  rememberSharedRecoveryExecutionCheckpointInTx,
  readSharedRecoveryExecutionCheckpoint,
  inspectSharedRecoveryExecutionCheckpoint,
  requireStoredSharedRecoveryExecutionCheckpoint,
  type SharedRecoveryExecutionCheckpointBinding,
  describeSharedRecoveryActions,
  parseSharedRecoveryActionHistory,
  parseSharedRecoveryActionCheckpoint,
  requireSharedRecoveryActionCheckpoint,
  sharedRecoveryActionAssetManifest,
  type SharedRecoveryActionSelection,
  type SharedRecoveryActionRecord,
  type SharedRecoveryActionHistory,
  type SharedRecoveryActionCheckpoint,
  parseSharedRecoveryActionCheckpointRecord,
  rememberSharedRecoveryActionCheckpoint,
  rememberSharedRecoveryActionCheckpointInTx,
  readSharedRecoveryActionCheckpoint,
  inspectSharedRecoveryActionCheckpoint,
  requireStoredSharedRecoveryActionCheckpoint,
  type SharedRecoveryActionCheckpointBinding,
  describeSharedRecoveryRetainedHistory,
  parseSharedRecoveryRetainedHistory,
  parseSharedRecoveryRetainedCheckpoint,
  requireSharedRecoveryRetainedCheckpoint,
  validateSharedRecoveryRetainedHistory,
  sharedRecoveryRetainedAssetManifest,
  type SharedRecoveryEffectSetSource,
  type SharedRecoveryRetainedSelection,
  type SharedRecoveryRetainedSet,
  type SharedRecoveryRetainedHistory,
  type SharedRecoveryRetainedCheckpoint,
  type SharedRecoveryRetainedImages,
  parseSharedRecoveryRetainedCheckpointRecord,
  rememberSharedRecoveryRetainedCheckpoint,
  rememberSharedRecoveryRetainedCheckpointInTx,
  readSharedRecoveryRetainedCheckpoint,
  inspectSharedRecoveryRetainedCheckpoint,
  requireStoredSharedRecoveryRetainedCheckpoint,
  type SharedRecoveryRetainedCheckpointBinding,
  parseSharedRecoveryRetainedImages,
  RETAINED_RECOVERY_ASSET_PAYLOAD_VERSION,
  RETAINED_RECOVERY_ASSET_CHECKPOINT_VERSION,
  describeRetainedRecoveryAssets,
  parseRetainedRecoveryAssetPayload,
  parseRetainedRecoveryAssetCheckpoint,
  requireRetainedRecoveryAssetCheckpoint,
  type RetainedRecoveryAssetPayload,
  type RetainedRecoveryAssetCheckpoint,
  type RetainedRecoveryAssetSources,
  parseRetainedRecoveryAssetCheckpointRecord,
  rememberRetainedRecoveryAssetCheckpoint,
  rememberRetainedRecoveryAssetCheckpointInTx,
  readRetainedRecoveryAssetCheckpoint,
  inspectRetainedRecoveryAssetCheckpoint,
  requireStoredRetainedRecoveryAssetCheckpoint,
  SHARED_RECOVERY_ACTION_ARCHIVE_VERSION,
  SHARED_RECOVERY_ACTION_ARCHIVE_CHECKPOINT_VERSION,
  describeSharedRecoveryActionArchive,
  parseSharedRecoveryActionArchive,
  parseSharedRecoveryActionArchiveCheckpoint,
  requireSharedRecoveryActionArchiveCheckpoint,
  sharedRecoveryActionArchiveAssetManifest,
  type SharedRecoveryActionArchiveSelection,
  type SharedRecoveryActionArchive,
  type SharedRecoveryActionArchiveCheckpoint,
  type SharedRecoveryActionArchiveSources,
  rememberSharedRecoveryActionArchiveCheckpoint,
  rememberSharedRecoveryActionArchiveCheckpointInTx,
  readSharedRecoveryActionArchiveCheckpoint,
  inspectSharedRecoveryActionArchiveCheckpoint,
  parseSharedRecoveryActionArchiveCheckpointRecord,
  requireStoredSharedRecoveryActionArchiveCheckpoint,
  type SharedRecoveryActionArchiveCheckpointBinding,
  SHARED_RECOVERY_RUN_ARCHIVE_VERSION,
  SHARED_RECOVERY_RUN_ARCHIVE_CHECKPOINT_VERSION,
  describeSharedRecoveryRunArchive,
  parseSharedRecoveryRunArchive,
  parseSharedRecoveryRunArchiveCheckpoint,
  requireSharedRecoveryRunArchiveCheckpoint,
  validateSharedRecoveryRunArchive,
  sharedRecoveryRunArchiveAssetManifest,
  type SharedRecoveryRunArchive,
  type SharedRecoveryRunArchiveCheckpoint,
  type SharedRecoveryRunArchiveSources,
  readRecoveryStagingDestination,
  inspectRecoveryStagingDestination,
  type RecoveryStagingDestination,
  inspectPendingRecoveryFileOperations,
  readPendingRecoveryFileOperations,
  type PendingRecoveryFileOperationOptions,
  type PendingRecoveryFileOperationPage,
  parseSharedOnlyRecoveryInstallationRecord,
  readSharedOnlyRecoveryInstallation,
  inspectSharedOnlyRecoveryInstallation,
  checkSharedOnlyRecoveryInstallation,
  installSharedOnlyRecoverySnapshot,
  type SharedOnlyRecoveryInstallation,
  parseSharedRecoveryInstallationRecord,
  readSharedRecoveryInstallation,
  inspectSharedRecoveryInstallation,
  checkSharedRecoveryInstallation,
  installSharedRecoverySnapshot,
  parseLocalRecoveryInstallationRecord,
  readLocalRecoveryInstallation,
  inspectLocalRecoveryInstallation,
  checkLocalRecoveryInstallation,
  installLocalRecoverySnapshot,
  RECOVERY_BUNDLE_INDEX_VERSION,
  RECOVERY_BUNDLE_CHECKPOINT_VERSION,
  describeRecoveryBundleIndex,
  parseRecoveryBundleIndex,
  parseRecoveryBundleCheckpoint,
  parseRecoveryBundleSources,
  installRecoveryActionHistory,
  inspectRecoveryMaterialization,
  inspectRecoveryActivationProgress,
  type RecoveryActivationProgress,
  installRecoveryMaterialization,
  verifyRecoveryActivation,
  blockRecoveryWrites,
  activateRecoveryEpoch,
  readRecoveryEpochActivation,
  readActiveRecoveryMaterialization,
  captureActiveRecoveryCheckpoint,
  type RecoveryEpochActivation,
  readRecoveryWriteBlock,
  type RecoveryWriteBlockInstallation,
  readRecoveryMaterializationInstallation,
  type RecoveryMaterializationInstallation,
  type RecoveryMaterializationOptions,
  type RecoveryMaterializationInspection,
  type RecoveryActionHistoryOptions,
  type RecoveryActionHistoryInstallation,
  requireRecoveryBundleCheckpoint,
  type RecoveryBundleIndex,
  type RecoveryBundleCheckpoint,
  type RecoveryBundleSources,
  type RecoveryBundlePayloadKind,
  type RecoveryBundlePayloadReference,
  RUN_ARCHIVE_ASSET_PAYLOAD_VERSION,
  RUN_ARCHIVE_ASSET_CHECKPOINT_VERSION,
  describeRunArchiveAssets,
  parseRunArchiveAssetPayload,
  parseRunArchiveAssetCheckpoint,
  requireRunArchiveAssetCheckpoint,
  rememberRunArchiveAssetCheckpoint,
  rememberRunArchiveAssetCheckpointInTx,
  readRunArchiveAssetCheckpoint,
  inspectRunArchiveAssetCheckpoint,
  parseRunArchiveAssetCheckpointRecord,
  requireStoredRunArchiveAssetCheckpoint,
  type RunArchiveAssetPayload,
  type RunArchiveAssetCheckpoint,
  type RunArchiveAssetSources,
  rememberSharedRecoveryRunArchiveCheckpoint,
  rememberSharedRecoveryRunArchiveCheckpointInTx,
  readSharedRecoveryRunArchiveCheckpoint,
  inspectSharedRecoveryRunArchiveCheckpoint,
  parseSharedRecoveryRunArchiveCheckpointRecord,
  requireStoredSharedRecoveryRunArchiveCheckpoint,
  type SharedRecoveryRunArchiveCheckpointBinding,
} from "@kozane/core/recovery";
import { cardTable } from "@kozane/core/schema";
import {
  migrations,
  schemaVersion,
  validateMigrationHistory,
  applyMigrations,
  validateDatabaseMigrationHistory,
  canonicalSchemaManifest,
  compareSchemaManifests,
  validateDatabaseSchema,
  type MigrationRecord,
} from "@kozane/core/migrations";
void composeWrite;
// @ts-expect-error Standalone service repair was removed. Dispatch system.repair.
void inventories.repair;
// @ts-expect-error Transaction-bound service repair was removed. Use a recording session.
void inventories.repairInTx;
// @ts-expect-error Namespace transaction handlers are private. Record a namespace action.
void namespaces.createInTx;
// @ts-expect-error Namespace transaction handlers are private. Record a namespace action.
void namespaces.renameInTx;
// @ts-expect-error Namespace transaction handlers are private. Record a namespace action.
void namespaces.removeInTx;
// @ts-expect-error Namespace transaction handlers are private. Record a namespace action.
void namespaces.setDefaultInTx;
// @ts-expect-error Layer transaction handlers are private. Record a layer action.
void layers.createInTx;
// @ts-expect-error Layer transaction handlers are private. Record a layer action.
void layers.renameInTx;
// @ts-expect-error Layer transaction handlers are private. Record a layer action.
void layers.removeInTx;
// @ts-expect-error Layer transaction handlers are private. Record a layer action.
void layers.reorderInTx;
// @ts-expect-error Partition transaction handlers are private. Record a partition action.
void partitions.createInTx;
// @ts-expect-error Partition transaction handlers are private. Record a partition action.
void partitions.renameInTx;
// @ts-expect-error Partition transaction handlers are private. Record a partition action.
void partitions.removeInTx;
void privateLayerHandler;
void privateRepairKernel;
void privateMembershipKernel;
void privateLayerReorder;
// @ts-expect-error Taskspace transaction handlers are private. Record taskspaces.create.
void taskspaces.createInTx;
// @ts-expect-error Taskspace transaction handlers are private. Record taskspaces.rename.
void taskspaces.renameInTx;
// @ts-expect-error Taskspace transaction handlers are private. Record taskspaces.remove.
void taskspaces.removeInTx;
// @ts-expect-error Taskspace transaction handlers are private. Record taskspaces.prune.
void taskspaces.pruneInTx;
// @ts-expect-error Taskspace transaction handlers are private. Record taskspaces.reattach.
void taskspaces.reattachInTx;
// @ts-expect-error Taskspace transaction handlers are private. Record taskspaces.createExact.
void taskspaces.createExactInTx;
// @ts-expect-error The batch namespace exposes types. Record cards.createBatch.
void cardBatch.createInTx;
// @ts-expect-error Placement handlers are private. Record cards.updatePositions.
void cards.updatePositionsInTx;
// @ts-expect-error Deletion handlers are private. Record cards.remove.
void cards.removeInTx;
// @ts-expect-error Move handlers are private. Record cards.move.
void cards.moveInTx;
// @ts-expect-error Placement handlers are private. Record cards.setLayer.
void cards.setLayerInTx;
// @ts-expect-error Placement handlers are private. Record cards.setPartition.
void cards.setPartitionInTx;
// @ts-expect-error Stacking handlers are private. Record cards.setStacking.
void cards.setStackingInTx;
// @ts-expect-error Deletion handlers are private. Record cards.removeOne.
void cards.removeOneInTx;
// @ts-expect-error Splitting handlers are private. Record cards.squash.
void cards.squashInTx;
// @ts-expect-error Creation handlers are private. Record cards.create.
void cards.createInTx;
// @ts-expect-error Editing handlers are private. Record cards.update.
void cards.updateInTx;
declare const retainedCardInputs: [
  cards.CardCreateInput,
  cards.CardUpdateFields,
  cards.CardUpdateInput,
  cards.CardUpdatePositionsInput,
  cards.CardRemoveInput,
  cards.CardMoveInput,
  cards.CardSetLayerInput,
  cards.CardSetPartitionInput,
  cards.CardSetStackingInput,
  cards.CardSquashInput,
];
void retainedCardInputs;
const retainedTaskspaceInputs: [
  taskspaces.TaskspaceCreateInput,
  taskspaces.TaskspaceRenameInput,
  taskspaces.TaskspaceReattachInput,
  taskspaces.TaskspaceExactCreateInput,
  cardBatch.CardBatchCreateInput,
] = [
  { name: "Taskspace", scopeId: "s" },
  { name: "Renamed" },
  { name: " Exact ", namespaceId: null },
  { name: " Exact ", scopeId: null },
  { partitionId: "p", layerId: "l", contents: ["One", "Two"] },
];
void retainedTaskspaceInputs;
// @ts-expect-error Transaction handlers are private. Record the matching scopes action.
void scopes.createInTx;
// @ts-expect-error Transaction handlers are private. Record the matching scopes action.
void scopes.renameInTx;
// @ts-expect-error Transaction handlers are private. Record the matching scopes action.
void scopes.removeInTx;
// @ts-expect-error Transaction handlers are private. Record the matching scopes action.
void scopes.removeWorkspaceInTx;
// @ts-expect-error Transaction handlers are private. Record the matching scopes action.
void scopes.addMembersInTx;
// @ts-expect-error Transaction handlers are private. Record the matching scopes action.
void scopes.removeMembersInTx;
// @ts-expect-error Transaction handlers are private. Record the matching scopes action.
void scopes.createAreaInTx;
// @ts-expect-error Transaction handlers are private. Record the matching scopes action.
void scopes.updateAreaInTx;
// @ts-expect-error Transaction handlers are private. Record the matching scopes action.
void scopes.removeAreaInTx;
// @ts-expect-error Transaction handlers are private. Record the matching warps action.
void warps.createInTx;
// @ts-expect-error Transaction handlers are private. Record the matching warps action.
void warps.updateInTx;
// @ts-expect-error Transaction handlers are private. Record the matching warps action.
void warps.removeInTx;
// @ts-expect-error Transaction handlers are private. Record the matching inventories action.
void inventories.createInTx;
// @ts-expect-error Transaction handlers are private. Record the matching inventories action.
void inventories.updateInTx;
// @ts-expect-error Transaction handlers are private. Record the matching inventories action.
void inventories.removeInTx;
// @ts-expect-error Transaction handlers are private. Record the matching inventories action.
void inventories.stowInTx;
// @ts-expect-error Transaction handlers are private. Record the matching inventories action.
void inventories.takeInTx;
// @ts-expect-error Transaction handlers are private. Record the matching glues action.
void glues.createInTx;
// @ts-expect-error Transaction handlers are private. Record the matching glues action.
void glues.removeInTx;
const retainedResourceInputs: [
  scopes.ScopeCreateInput,
  scopes.ScopeRenameInput,
  scopes.ScopeAddMembersInput,
  scopes.ScopeRemoveMembersInput,
  scopes.ScopeCreateAreaInput,
  scopes.ScopeUpdateAreaInput,
  warps.WarpCreateInput,
  warps.WarpUpdateInput,
  inventories.InventoryCreateInput,
  inventories.InventoryUpdateInput,
  inventories.InventoryStowInput,
  inventories.InventoryTakeCardInput,
  inventories.InventoryTakeInput,
  glues.GlueCreateInput,
  glues.GlueRemoveInput,
] = [
  { name: "Scope" },
  { name: "Renamed scope" },
  { cardIds: ["c"] },
  { cardIds: ["c"] },
  { posX: 0, posY: 0, width: 100, height: 100 },
  { posX: 10, posY: 20, width: 200, height: 300 },
  { posX: 0, posY: 0 },
  { posX: 10, posY: 20 },
  { posX: 0, posY: 0, name: "Inventory" },
  { name: "Renamed inventory" },
  { cardIds: ["c"], slot: 0 },
  { cardId: "c" },
  { cards: [{ cardId: "c" }] },
  { cardIds: ["a", "b"] },
  { cardIds: ["a", "b"] },
];
void retainedResourceInputs;
const retainedStructureInputs: [
  namespaces.NamespaceCreateInput,
  layers.LayerCreateInput,
  layers.LayerRenameInput,
  layers.LayerReorderInput,
  partitions.PartitionCreateInput,
  partitions.PartitionRenameInput,
] = [
  { name: "Namespace" },
  { name: "Layer" },
  { name: "Renamed layer" },
  { layerIds: ["l"] },
  { name: "Partition" },
  { name: "Renamed partition" },
];
void retainedStructureInputs;
declare const db: DB;
declare const retainedAssetLocalSnapshot: LocalRecoverySnapshot;
declare const retainedAssetCurrentPayload: RecoveryAssetPayload;
declare const retainedAssetCurrentCheckpoint: RecoveryAssetCheckpoint;
declare const error: ValidationError;
const input: CardCreateInput = { partitionId: "p", content: "Typed public consumer" };
const position: CardPositionUpdate = { cardId: "c", posX: 1, posY: 2 };
declare const snapshot: NamespaceDataSnapshot;
const card: CardData = snapshot.cards[0];
const trees: Record<string, TaskspaceFileTree> | undefined = snapshot.taskspaceFiles;
// @ts-expect-error Card position coordinates remain numeric.
const invalidPosition: CardPositionUpdate = { cardId: "c", posX: "1", posY: 2 };
// @ts-expect-error Truncation reasons remain a closed union.
const invalidTruncation: TaskspaceTruncation = "complete";
void position;
void card;
void trees;
void invalidPosition;
void invalidTruncation;
const taken: TakenCard = { cardId: "c", position: { posX: 1, posY: 2 } };
const held: Footprint[] = [{ cardId: "c", slot: 0, span: 1 }];
const placements: SlotPlacement[] = planStow(held, [{ cardId: "d", span: 1 }], null);
void squashCardPositions([], 2, { origin: taken.position, canvasWidth: 400 });
// @ts-expect-error Inventory footprint spans remain numeric.
const invalidFootprint: Footprint = { cardId: "c", slot: 0, span: "1" };
void placements;
void invalidFootprint;
const tags: TagPosition[] = scanTagPositions(":tag");
declare const hits: (TagHit & { extra: number })[];
const extra: number = groupHitRows(hits)[0].hits[0].extra;
const partitionExtra: number = applyPalette([{ id: "p", extra: 1 }])[0].extra;
// @ts-expect-error URL/tag source offsets remain numeric.
const invalidTag: TagPosition = { tag: "tag", index: "0", length: 4 };
void tags;
void extra;
void partitionExtra;
void invalidTag;
const rect: BoardRect = { posX: 1, posY: 2, width: 120, height: 120 };
const range: [number, number] = CARD_WIDTH_RANGE;
const pathKind: PathKind = "workspace_relative";
const content: CardContentCheck = { ok: true, content: "ok" };
const chunkValue: number = chunked([{ extra: 1 }], { size: 1 })[0][0].extra;
// @ts-expect-error Board rectangles still require complete dimensions.
const invalidRect: BoardRect = { posX: 1, posY: 2 };
// @ts-expect-error Stored path kinds remain a closed union.
const invalidPathKind: PathKind = "relative";
void rect;
void range;
void pathKind;
void content;
void chunkValue;
void invalidRect;
void invalidPathKind;
declare const unknownValue: unknown;
if (isPlainObject(unknownValue)) {
  const object: Record<string, unknown> = unknownValue;
  void object;
}
const bytes: number = byteLength("日本");
const nameIssue: string | null = entryNameIssue("notes");
const message: string = errorMessage(unknownValue);
// @ts-expect-error Entry validation still requires a string.
void entryNameIssue({});
// @ts-expect-error Byte counts still require text.
void byteLength(1);
void bytes;
void nameIssue;
void message;
const context = createServiceContext();
void withTx(db, async (tx) => {
  const conflicts: records.inventory.InventoryConflicts =
    await records.inventoryRepair.findInventoryConflicts({ db: tx });
  const otherConflicts: records.inventoryRepair.InventoryConflicts =
    await records.inventory.findInventoryConflicts({ db: tx });
  const repaired: records.inventoryRepair.InventoryRepair = { moved: [], unglued: [], cleared: [] };
  const sameRepair: records.inventory.InventoryRepair = repaired;
  void [conflicts, otherConflicts, sameRepair];
  const counts: records.partition.PartitionCardCount[] =
    await records.partition.getPartitionCardCounts({ db: tx });
  const reordered: records.layer.ReorderResult = await records.layer.reorderLayers({
    db,
    namespaceId: "namespace",
    layerIds: [],
  });
  const reason: records.layer.ReorderRejection = "stale";
  const partitionRemoval: { defaultPartitionId: string } =
    await records.compositeReassign.deletePartitionWithReassign({
      db,
      namespaceId: "namespace",
      partitionId: "partition",
    });
  const layerRemoval: { defaultLayerId: string; stacking: { cardId: string; zIndex: number }[] } =
    await records.composite.deleteLayerWithReassign({
      db,
      namespaceId: "namespace",
      layerId: "layer",
    });
  void [counts, reordered, reason, partitionRemoval, layerRemoval];
  const members: records.scopeRel.CardWithPartitionName[] =
    await records.scopeRel.getCardsByScopeWithPartitionName({ db: tx, scopeId: "scope" });
  const added: records.scopeRel.ScopeMemberResult = await records.scopeRel.addScopeMembers({
    db,
    scopeId: "scope",
    namespaceId: "namespace",
    cardIds: [],
  });
  const removed: records.scopeRel.ScopeMemberResult =
    await records.scopeRel.removeScopeMembersFromNamespace({
      db,
      scopeId: "scope",
      namespaceId: "namespace",
      cardIds: [],
    });
  const addOne: Promise<void> = records.scopeRel.addScopeRel({
    db,
    scopeId: "scope",
    cardId: "card",
  });
  const addMany: Promise<void> = records.scopeRel.addScopeRels({
    db,
    scopeId: "scope",
    cardIds: [],
  });
  const removeOne: Promise<void> = records.scopeRel.removeScopeRel({
    db: tx,
    scopeId: "scope",
    cardId: "card",
  });
  const removeMany: Promise<void> = records.scopeRel.removeScopeMembers({
    db: tx,
    scopeId: "scope",
    cardIds: [],
  });
  void [members, added, removed, addOne, addMany, removeOne, removeMany];
});
void withReadTx(db, async (tx) => {
  // @ts-expect-error Read transactions do not expose mutation builders.
  tx.insert(cardTable);
  // @ts-expect-error Read transactions cannot open nested write transactions.
  tx.transaction(async () => {});
  const rows: Namespace[] = await records.namespace.getAllNamespaces({ db: tx });
  // @ts-expect-error Read transactions cannot call table-level writes.
  await records.namespace.addNamespace({ db: tx, name: "invalid" });
  void rows;
});
const batch: records.utils.BatchResult<"foreign-cards", { ids: string[] }> = {
  ok: true,
  ids: ["c"],
};
// @ts-expect-error Table batch reasons remain a closed union.
const invalidBatch: records.utils.BatchResult<"unknown"> = { ok: false, reason: "unknown" };
void batch;
void invalidBatch;
void cards.create(db, context, "n", input);
void namespaces.list(db, context).then((rows: Namespace[]) => rows);
void taskspaces
  .create(db, context, "n", {
    name: "Shared label",
    scopeId: "s",
  })
  .then((shared: SharedTaskspace) => {
    // @ts-expect-error Shared taskspace service responses exclude device-local attachments.
    void shared.path;
    void taskspaces.rename(db, context, "n", shared.id, { name: "Renamed" });
    void taskspaces.remove(db, context, "n", shared.id);
  });
void withTx(db, async (tx) => {
  const envelope: ActionInputsV2["taskspaces.create"] = {
    args: { namespaceId: "n" },
    body: { name: "Shared", scopeId: "s" },
  };
  void envelope;
  const taskspaceId = "local-fixture";
  await records.taskspace.updateTaskspaceLocationInTx({
    db: tx,
    taskspaceId,
    path: "local",
    lastSeenAt: new Date(),
  });
  // @ts-expect-error Local observations cannot rename the shared label.
  await records.taskspace.updateTaskspaceLocationInTx({ db: tx, taskspaceId, name: "Label" });
  const next: number = await records.card.nextLayerZIndexInTx({ db: tx, layerId: "layer" });
  void next;
});
void withReadTx(db, async (tx) => {
  // @ts-expect-error Read handles cannot enter a write service.
  await cards.create(tx, context, "n", input);
});
// @ts-expect-error Domain input types reject non-string content.
const invalid: CardCreateInput = { partitionId: "p", content: 7 };
void invalid;
void error;
void cardTable;
const record: MigrationRecord = migrations[0];
void record.statements;
void schemaVersion;
void validateMigrationHistory([], "prefix");
void applyMigrations(db).then((result) => result.appliedIds);
void validateDatabaseMigrationHistory(db, "complete");
void validateDatabaseSchema(db).then((result) => result.matches);
void compareSchemaManifests(canonicalSchemaManifest);
// @ts-expect-error Canonical manifests are immutable.
canonicalSchemaManifest.push({});
// @ts-expect-error Database history checks require an explicit supported mode.
void validateDatabaseMigrationHistory(db, "automatic");
const checkpoint: LocalRecoveryCheckpoint = {
  version: 1,
  identity: {
    workspaceId: "workspace",
    deviceId: "device",
    epochId: "epoch",
    checkpointId: "checkpoint",
    schemaId: migrations.at(-1)!.id,
  },
  selection: { baselineId: "baseline", effectSetIds: [] },
  byteLength: 642,
  sha256: "a".repeat(64),
};
const checkpointKey: LocalRecoveryCheckpointKey = {
  workspaceId: "workspace",
  deviceId: "device",
  epochId: "epoch",
  checkpointId: "checkpoint",
};
void parseLocalRecoveryCheckpoint(checkpoint).sha256;
const parsedIdentity: LocalRecoveryIdentity = parseLocalRecoveryIdentity(checkpoint.identity);
const sharedProjection: SharedRecoveryProjection = parseSharedRecoveryProjection({
  version: 1,
  rowEncodingVersion: 1,
  schemaId: migrations.at(-1)!.id,
  tables: [],
});
void validateSharedRecoveryProjection(async () => db, sharedProjection).then(
  (validated: SharedRecoveryProjection) => validated,
);
const sharedSelection: SharedRecoverySelection = {
  baselineId: "baseline",
  effectSets: [{ id: "empty", effectCount: 0 }],
};
const sharedHistory: SharedRecoveryHistory = {
  baseline: { id: "baseline", projection: sharedProjection },
  effectSets: [{ id: "empty", effects: [] }],
};
const reconstructed: SharedRecoveryProjection = reconstructSharedRecoveryProjection(
  sharedHistory,
  sharedSelection,
);
const sharedEffect: SharedRecoveryEffect = {
  ord: 0,
  table: "namespace",
  key: { id: ["text", "n"] },
  op: "D",
  before: { id: ["text", "n"], name: ["text", "Main"], is_default: ["integer", "0"] },
  after: null,
};
void reconstructed;
void describeSharedRecoveryHistory(sharedHistory, parsedIdentity, sharedSelection).then(
  async ({ payload, checkpoint, projection }) => {
    const savedPayload: SharedRecoveryHistoryPayload = parseSharedRecoveryHistoryPayload(payload);
    const descriptor: SharedRecoveryCheckpoint = parseSharedRecoveryCheckpoint(checkpoint);
    const prepared = await requireSharedRecoveryCheckpoint(
      savedPayload,
      descriptor,
      parsedIdentity,
    );
    const validated = await validateSharedRecoveryCheckpoint(
      async () => db,
      savedPayload,
      descriptor,
      parsedIdentity,
    );
    const target: SharedRecoveryProjection = validated.projection;
    const historyImages: SharedRecoveryHistoryImages = parseSharedRecoveryHistoryImages({
      baseline: { id: "baseline", manifest: { version: 1, entries: [] } },
      effectSets: [{ id: "empty", manifest: { version: 1, entries: [] } }],
    });
    const required = sharedRecoveryAssetManifest(savedPayload, historyImages);
    const executionSelection: SharedRecoveryExecutionSelection = {
      baselineId: "baseline",
      effectSets: [{ id: "empty", rootId: "empty-root", executionCount: 1 }],
    };
    const root = { id: "empty-root", kind: "future.noop", contractVersion: 99, input: {} };
    const executionSet: SharedRecoveryExecutionSet = {
      id: "empty",
      invocation: root,
      generated: {},
      executions: [{ ...root, parentId: null, executionOrd: 0, generated: {} }],
      effects: [],
    };
    void describeSharedRecoveryExecutions({
      checkpoint: descriptor,
      selection: executionSelection,
      sharedHistory: savedPayload,
      effectSets: [executionSet],
    }).then(async ({ payload, checkpoint }) => {
      const history: SharedRecoveryExecutionHistory = parseSharedRecoveryExecutionHistory(payload);
      const expected: SharedRecoveryExecutionCheckpoint =
        parseSharedRecoveryExecutionCheckpoint(checkpoint);
      const result: SharedRecoveryExecutionHistory = await requireSharedRecoveryExecutionCheckpoint(
        history,
        expected,
        parsedIdentity,
        savedPayload,
      );
      void sharedRecoveryExecutionAssetManifest(result, historyImages).entries;
      const originalSelection: SharedRecoveryActionSelection = { actionIds: ["empty-root"] };
      const original: SharedRecoveryActionRecord = {
        ...root,
        rootId: root.id,
        parentId: null,
        generated: {},
        seq: "9007199254740993",
        hlc: "opaque:first-record",
        deviceId: parsedIdentity.deviceId,
        epochId: parsedIdentity.epochId,
        schemaId: parsedIdentity.schemaId,
      };
      const originals = await describeSharedRecoveryActions({
        actions: [original],
        selection: originalSelection,
        checkpoint: expected,
        executions: result,
        sharedHistory: savedPayload,
      });
      const originalPayload: SharedRecoveryActionHistory = parseSharedRecoveryActionHistory(
        originals.payload,
      );
      const originalCheckpoint: SharedRecoveryActionCheckpoint =
        parseSharedRecoveryActionCheckpoint(originals.checkpoint);
      const verifiedOriginals: SharedRecoveryActionHistory =
        await requireSharedRecoveryActionCheckpoint(
          originalPayload,
          originalCheckpoint,
          parsedIdentity,
          result,
          savedPayload,
        );
      const archiveVersion: 1 = SHARED_RECOVERY_ACTION_ARCHIVE_VERSION;
      const archiveCheckpointVersion: 1 = SHARED_RECOVERY_ACTION_ARCHIVE_CHECKPOINT_VERSION;
      void archiveVersion;
      void archiveCheckpointVersion;
      const archiveSources: SharedRecoveryActionArchiveSources = {
        originals: verifiedOriginals,
        executions: result,
        sharedHistory: savedPayload,
      };
      const archiveSelection: SharedRecoveryActionArchiveSelection = {
        rootIds: [root.id, "unselected-root"],
        actionIds: [root.id, "unselected-root"],
      };
      const archive = await describeSharedRecoveryActionArchive({
        ...archiveSources,
        checkpoint: originalCheckpoint,
        selection: archiveSelection,
        actions: [
          original,
          {
            ...original,
            id: "unselected-root",
            rootId: "unselected-root",
            seq: "9223372036854775807",
          },
        ],
      });
      const archived: SharedRecoveryActionArchive = parseSharedRecoveryActionArchive(
        archive.payload,
      );
      const archiveCheckpoint: SharedRecoveryActionArchiveCheckpoint =
        parseSharedRecoveryActionArchiveCheckpoint(archive.checkpoint);
      const verifiedArchive: SharedRecoveryActionArchive =
        await requireSharedRecoveryActionArchiveCheckpoint(
          archived,
          archiveCheckpoint,
          parsedIdentity,
          archiveSources,
        );
      void sharedRecoveryActionArchiveAssetManifest(verifiedArchive, { version: 1, entries: [] })
        .entries;
      // @ts-expect-error Archive inventory is immutable.
      archiveCheckpoint.selection.rootIds.push("other");
      // @ts-expect-error First-record archive metadata is immutable.
      verifiedArchive.actions[0].seq = "2";
      void sharedRecoveryActionAssetManifest(verifiedOriginals, { version: 1, entries: [] })
        .entries;
      const source: SharedRecoveryEffectSetSource = "authoritative";
      const retainedSelection: SharedRecoveryRetainedSelection = {
        effectSets: [
          {
            id: "empty",
            rootId: root.id,
            source,
            baselineId: "baseline",
            effectCount: 0,
            executionCount: 1,
          },
        ],
      };
      const retainedSet: SharedRecoveryRetainedSet = {
        id: "empty",
        rootId: root.id,
        source,
        history: savedPayload,
        executions: result,
      };
      const retained = await describeSharedRecoveryRetainedHistory({
        checkpoint: originalCheckpoint,
        selection: retainedSelection,
        effectSets: [retainedSet],
        originals: verifiedOriginals,
        executions: result,
        sharedHistory: savedPayload,
      });
      const retainedPayload: SharedRecoveryRetainedHistory = parseSharedRecoveryRetainedHistory(
        retained.payload,
      );
      const retainedCheckpoint: SharedRecoveryRetainedCheckpoint =
        parseSharedRecoveryRetainedCheckpoint(retained.checkpoint);
      const retainedImages: SharedRecoveryRetainedImages = {
        effectSets: [{ id: "empty", history: historyImages }],
      };
      void sharedRecoveryRetainedAssetManifest(retainedPayload, retainedImages).entries;
      const verifiedRetained: SharedRecoveryRetainedHistory =
        await requireSharedRecoveryRetainedCheckpoint(
          retainedPayload,
          retainedCheckpoint,
          parsedIdentity,
          verifiedOriginals,
          result,
          savedPayload,
        );
      void validateSharedRecoveryRetainedHistory(
        async () => db,
        verifiedRetained,
        retainedCheckpoint,
        parsedIdentity,
        verifiedOriginals,
        result,
        savedPayload,
      );
      const runArchiveVersion: 1 = SHARED_RECOVERY_RUN_ARCHIVE_VERSION;
      const runArchiveCheckpointVersion: 1 = SHARED_RECOVERY_RUN_ARCHIVE_CHECKPOINT_VERSION;
      void runArchiveVersion;
      void runArchiveCheckpointVersion;
      const runArchiveSources: SharedRecoveryRunArchiveSources = {
        ...archiveSources,
        actionArchive: verifiedArchive,
      };
      const runArchive = await describeSharedRecoveryRunArchive({
        ...runArchiveSources,
        checkpoint: archiveCheckpoint,
        selection: retainedSelection,
        effectSets: [retainedSet],
      });
      const runArchivePayload: SharedRecoveryRunArchive = parseSharedRecoveryRunArchive(
        runArchive.payload,
      );
      const runArchiveCheckpoint: SharedRecoveryRunArchiveCheckpoint =
        parseSharedRecoveryRunArchiveCheckpoint(runArchive.checkpoint);
      const verifiedRunArchive: SharedRecoveryRunArchive =
        await requireSharedRecoveryRunArchiveCheckpoint(
          runArchivePayload,
          runArchiveCheckpoint,
          parsedIdentity,
          runArchiveSources,
        );
      void validateSharedRecoveryRunArchive(
        async () => db,
        verifiedRunArchive,
        runArchiveCheckpoint,
        parsedIdentity,
        runArchiveSources,
      );
      void sharedRecoveryRunArchiveAssetManifest(verifiedRunArchive, retainedImages).entries;
      // @ts-expect-error Run archive inventories are immutable.
      runArchiveCheckpoint.selection.effectSets.push(retainedSelection.effectSets[0]);
      // @ts-expect-error Run archive contexts are immutable.
      verifiedRunArchive.effectSets[0].rootId = "other";
      // @ts-expect-error Run archive source payloads include the broader original archive.
      const missingArchiveSource: SharedRecoveryRunArchiveSources = archiveSources;
      void missingArchiveSource;
      // @ts-expect-error Retained provenance has a closed vocabulary.
      const invalidSource: SharedRecoveryEffectSetSource = "future";
      void invalidSource;
      // @ts-expect-error Retained inventory is immutable.
      retainedCheckpoint.selection.effectSets.push(retainedSelection.effectSets[0]);
      // @ts-expect-error First-record metadata is immutable.
      verifiedOriginals.actions[0].seq = "1";
      // @ts-expect-error Trusted original action selection is immutable.
      originalCheckpoint.selection.actionIds.push("other");
      const registered = await rememberSharedRecoveryExecutionCheckpoint(db, expected);
      const binding: SharedRecoveryExecutionCheckpointBinding = registered.binding;
      const registeredOriginals = await rememberSharedRecoveryActionCheckpoint(
        db,
        originalCheckpoint,
      );
      const originalBinding: SharedRecoveryActionCheckpointBinding = registeredOriginals.binding;
      const registeredArchive = await rememberSharedRecoveryActionArchiveCheckpoint(
        db,
        archiveCheckpoint,
      );
      const archiveBinding: SharedRecoveryActionArchiveCheckpointBinding =
        registeredArchive.binding;
      void parseSharedRecoveryActionArchiveCheckpointRecord(
        checkpointKey,
        JSON.stringify(archiveBinding.checkpoint),
        JSON.stringify(archiveBinding.localCheckpoint),
      );
      void withTx(db, (tx) =>
        rememberSharedRecoveryActionArchiveCheckpointInTx(tx, archiveCheckpoint),
      );
      void readSharedRecoveryActionArchiveCheckpoint(db, checkpointKey);
      void inspectSharedRecoveryActionArchiveCheckpoint(db, checkpointKey);
      const storedArchive: SharedRecoveryActionArchive =
        await requireStoredSharedRecoveryActionArchiveCheckpoint(
          db,
          verifiedArchive,
          parsedIdentity,
          archiveSources,
        );
      void storedArchive.actions;
      const runRegistration = await rememberSharedRecoveryRunArchiveCheckpoint(
        db,
        runArchiveCheckpoint,
      );
      const runBinding: SharedRecoveryRunArchiveCheckpointBinding = runRegistration.binding;
      void parseSharedRecoveryRunArchiveCheckpointRecord(
        checkpointKey,
        JSON.stringify(runBinding.checkpoint),
        JSON.stringify(runBinding.localCheckpoint),
      );
      void withTx(db, (tx) =>
        rememberSharedRecoveryRunArchiveCheckpointInTx(tx, runArchiveCheckpoint),
      );
      void readSharedRecoveryRunArchiveCheckpoint(db, checkpointKey);
      void inspectSharedRecoveryRunArchiveCheckpoint(db, checkpointKey);
      const storedRuns: SharedRecoveryRunArchive =
        await requireStoredSharedRecoveryRunArchiveCheckpoint(
          db,
          verifiedRunArchive,
          parsedIdentity,
          runArchiveSources,
        );
      void storedRuns.effectSets;

      void parseSharedRecoveryActionCheckpointRecord(
        checkpointKey,
        JSON.stringify(originalCheckpoint),
        JSON.stringify(originalBinding.localCheckpoint),
      );
      void withTx(db, (tx) => rememberSharedRecoveryActionCheckpointInTx(tx, originalCheckpoint));
      void readSharedRecoveryActionCheckpoint(db, checkpointKey);
      void inspectSharedRecoveryActionCheckpoint(db, checkpointKey);
      const storedOriginals: SharedRecoveryActionHistory =
        await requireStoredSharedRecoveryActionCheckpoint(
          db,
          originalPayload,
          parsedIdentity,
          result,
          savedPayload,
        );
      void storedOriginals.actions;
      const registeredRetained = await rememberSharedRecoveryRetainedCheckpoint(
        db,
        retainedCheckpoint,
      );
      const retainedBinding: SharedRecoveryRetainedCheckpointBinding = registeredRetained.binding;
      const retainedAssetVersion: 1 = RETAINED_RECOVERY_ASSET_PAYLOAD_VERSION;
      const retainedAssetCheckpointVersion: 1 = RETAINED_RECOVERY_ASSET_CHECKPOINT_VERSION;
      void retainedAssetVersion;
      void retainedAssetCheckpointVersion;
      const retainedAssetSources: RetainedRecoveryAssetSources = {
        localSnapshot: retainedAssetLocalSnapshot,
        sharedHistory: savedPayload,
        executions: result,
        originalActions: verifiedOriginals,
        retainedHistory: retainedPayload,
        currentAssets: retainedAssetCurrentPayload,
      };
      const retainedAssets = await describeRetainedRecoveryAssets({
        ...retainedAssetSources,
        binding: retainedBinding,
        assetCheckpoint: retainedAssetCurrentCheckpoint,
        history: parseSharedRecoveryRetainedImages(retainedImages),
        originalImages: { version: 1, entries: [] },
      });
      const retainedAssetPayload: RetainedRecoveryAssetPayload = parseRetainedRecoveryAssetPayload(
        retainedAssets.payload,
      );
      const retainedAssetCheckpoint: RetainedRecoveryAssetCheckpoint =
        parseRetainedRecoveryAssetCheckpoint(retainedAssets.checkpoint);
      const verifiedRetainedAssets: RetainedRecoveryAssetPayload =
        await requireRetainedRecoveryAssetCheckpoint(
          retainedAssetPayload,
          retainedAssetCheckpoint,
          parsedIdentity,
          retainedAssetSources,
        );
      void verifiedRetainedAssets.manifest.entries;
      const runAssetVersion: 1 = RUN_ARCHIVE_ASSET_PAYLOAD_VERSION;
      const runAssetCheckpointVersion: 1 = RUN_ARCHIVE_ASSET_CHECKPOINT_VERSION;
      void runAssetVersion;
      void runAssetCheckpointVersion;
      const runAssetSources: RunArchiveAssetSources = {
        localSnapshot: retainedAssetLocalSnapshot,
        sharedHistory: savedPayload,
        executions: result,
        originalActions: verifiedOriginals,
        actionArchive: verifiedArchive,
        runArchive: runArchivePayload,
        currentAssets: retainedAssetCurrentPayload,
      };
      const runAssets = await describeRunArchiveAssets({
        ...runAssetSources,
        binding: runBinding,
        assetCheckpoint: retainedAssetCurrentCheckpoint,
        history: retainedImages,
        originalImages: { version: 1, entries: [] },
      });
      const runAssetPayload: RunArchiveAssetPayload = parseRunArchiveAssetPayload(
        runAssets.payload,
      );
      const runAssetCheckpoint: RunArchiveAssetCheckpoint = parseRunArchiveAssetCheckpoint(
        runAssets.checkpoint,
      );
      const verifiedRunAssets: RunArchiveAssetPayload = await requireRunArchiveAssetCheckpoint(
        runAssetPayload,
        runAssetCheckpoint,
        parsedIdentity,
        runAssetSources,
      );
      void verifiedRunAssets.manifest.entries;
      const bundleVersion: 1 = RECOVERY_BUNDLE_INDEX_VERSION;
      const bundleCheckpointVersion: 1 = RECOVERY_BUNDLE_CHECKPOINT_VERSION;
      void bundleVersion;
      void bundleCheckpointVersion;
      const bundleSources: RecoveryBundleSources = {
        ...runAssetSources,
        runAssets: verifiedRunAssets,
      };
      const bundle = await describeRecoveryBundleIndex(runAssetCheckpoint, bundleSources);
      const bundleIndex: RecoveryBundleIndex = parseRecoveryBundleIndex(bundle.index);
      const bundleCheckpoint: RecoveryBundleCheckpoint = parseRecoveryBundleCheckpoint(
        bundle.checkpoint,
      );
      const bundleReference: RecoveryBundlePayloadReference = bundleIndex.payloads[0];
      const bundleKind: RecoveryBundlePayloadKind = bundleReference.kind;
      void bundleKind;
      const verifiedBundle: RecoveryBundleIndex = await requireRecoveryBundleCheckpoint(
        bundleIndex,
        bundleCheckpoint,
        parsedIdentity,
        bundleSources,
      );
      void verifiedBundle.manifest;
      const localInstallation = await installLocalRecoverySnapshot(
        db,
        async () => db,
        retainedAssetLocalSnapshot,
        bundleCheckpoint,
        parsedIdentity,
      );
      const localInstallationCheckpoint: RecoveryBundleCheckpoint = localInstallation.checkpoint;
      const localInstallationChanged: boolean = localInstallation.changed;
      void localInstallationChanged;
      void parseLocalRecoveryInstallationRecord(JSON.stringify(localInstallationCheckpoint));
      void readLocalRecoveryInstallation(db);
      void inspectLocalRecoveryInstallation(db);
      void checkLocalRecoveryInstallation(db, bundleCheckpoint, parsedIdentity);
      void withReadTx(db, (tx) => readLocalRecoveryInstallation(tx));
      const sharedInstallation = await installSharedRecoverySnapshot(
        db,
        async () => db,
        savedPayload,
        bundleCheckpoint,
        parsedIdentity,
      );
      const sharedInstallationCheckpoint: RecoveryBundleCheckpoint = sharedInstallation.checkpoint;
      const sharedInstallationChanged: boolean = sharedInstallation.changed;
      void sharedInstallationChanged;
      void parseSharedRecoveryInstallationRecord(JSON.stringify(sharedInstallationCheckpoint));
      void readSharedRecoveryInstallation(db);
      void inspectSharedRecoveryInstallation(db);
      void checkSharedRecoveryInstallation(db, bundleCheckpoint, parsedIdentity);
      void withReadTx(db, (tx) => readSharedRecoveryInstallation(tx));
      // @ts-expect-error Shared installation expectations remain immutable.
      sharedInstallation.checkpoint.sha256 = "changed";
      const stagingDestination: RecoveryStagingDestination =
        await inspectRecoveryStagingDestination(
          db,
          bundleCheckpoint,
          parsedIdentity,
          parsedIdentity,
          "complete",
        );
      void withReadTx(db, (tx) =>
        readRecoveryStagingDestination(
          tx,
          bundleCheckpoint,
          parsedIdentity,
          parsedIdentity,
          "complete",
        ),
      );
      // @ts-expect-error Staging authority is immutable metadata.
      stagingDestination.mode = "complete";
      void readRecoveryStagingDestination(
        // @ts-expect-error The transaction reader requires a consistent caller-owned boundary.
        db,
        bundleCheckpoint,
        parsedIdentity,
        parsedIdentity,
        "complete",
      );
      const pendingOptions: PendingRecoveryFileOperationOptions = { limit: 5, offset: 0 };
      const pendingFiles: PendingRecoveryFileOperationPage =
        await inspectPendingRecoveryFileOperations(
          db,
          bundleCheckpoint,
          parsedIdentity,
          pendingOptions,
        );
      const pendingCount: string = pendingFiles.total;
      const nextPendingOffset: number | null = pendingFiles.nextOffset;
      void pendingCount;
      void nextPendingOffset;
      void withReadTx(db, (tx) =>
        readPendingRecoveryFileOperations(tx, bundleCheckpoint, parsedIdentity, pendingOptions),
      );
      // @ts-expect-error A raw read requires its caller's consistent transaction.
      void readPendingRecoveryFileOperations(db, bundleCheckpoint, parsedIdentity, pendingOptions);
      // @ts-expect-error Pending evidence remains immutable.
      pendingFiles.operations.length = 0;
      const receivingIdentity = { ...parsedIdentity, deviceId: "receiving-device" };
      const sharedOnlyInstallation = await installSharedOnlyRecoverySnapshot(
        db,
        async () => db,
        savedPayload,
        bundleCheckpoint,
        parsedIdentity,
        receivingIdentity,
      );
      const sharedOnlyRecord: SharedOnlyRecoveryInstallation =
        parseSharedOnlyRecoveryInstallationRecord(
          JSON.stringify(sharedOnlyInstallation.checkpoint),
          JSON.stringify(sharedOnlyInstallation.destinationIdentity),
        );
      const sharedOnlyChanged: boolean = sharedOnlyInstallation.changed;
      void sharedOnlyChanged;
      void sharedOnlyRecord;
      void readSharedOnlyRecoveryInstallation(db);
      void inspectSharedOnlyRecoveryInstallation(db);
      void checkSharedOnlyRecoveryInstallation(
        db,
        bundleCheckpoint,
        parsedIdentity,
        receivingIdentity,
      );
      void withReadTx(db, (tx) => readSharedOnlyRecoveryInstallation(tx));
      // @ts-expect-error Receiving identities remain immutable.
      sharedOnlyInstallation.destinationIdentity.deviceId = "Changed";
      // @ts-expect-error Destination installation expectations remain immutable.
      localInstallation.checkpoint.sha256 = "changed";
      // @ts-expect-error A bundle requires its separately verified broader manifest payload.
      const missingBundleManifest: RecoveryBundleSources = runAssetSources;
      void missingBundleManifest;
      // @ts-expect-error Payload references remain immutable.
      bundleIndex.payloads[0].sha256 = "changed";
      // @ts-expect-error The closed payload inventory remains immutable.
      verifiedBundle.payloads.length = 0;
      // @ts-expect-error Original bundle expectations remain immutable.
      bundleCheckpoint.runAssetCheckpoint.sha256 = "changed";
      const registeredRunAssets = await rememberRunArchiveAssetCheckpoint(db, runAssetCheckpoint);
      const storedRunAssetDescriptor: RunArchiveAssetCheckpoint = registeredRunAssets.checkpoint;
      const runAssetsChanged: boolean = registeredRunAssets.changed;
      void runAssetsChanged;
      void parseRunArchiveAssetCheckpointRecord(
        checkpointKey,
        JSON.stringify(storedRunAssetDescriptor),
      );
      void withTx(db, (tx) => rememberRunArchiveAssetCheckpointInTx(tx, storedRunAssetDescriptor));
      void readRunArchiveAssetCheckpoint(db, checkpointKey);
      void inspectRunArchiveAssetCheckpoint(db, checkpointKey);
      const storedRunAssets: RunArchiveAssetPayload = await requireStoredRunArchiveAssetCheckpoint(
        db,
        runAssetPayload,
        parsedIdentity,
        runAssetSources,
      );
      void storedRunAssets.history;
      // @ts-expect-error Broader manifest sources require the original archive and run archive.
      const missingBroaderSources: RunArchiveAssetSources = retainedAssetSources;
      void missingBroaderSources;
      // @ts-expect-error Broader source expectations remain immutable.
      runAssetCheckpoint.binding.localCheckpoint.sha256 = "changed";
      // @ts-expect-error Per-run image requirements remain immutable.
      verifiedRunAssets.history.effectSets.push(retainedImages.effectSets[0]);

      const registeredRetainedAssets = await rememberRetainedRecoveryAssetCheckpoint(
        db,
        retainedAssetCheckpoint,
      );
      const storedRetainedAssetDescriptor: RetainedRecoveryAssetCheckpoint =
        registeredRetainedAssets.checkpoint;
      void parseRetainedRecoveryAssetCheckpointRecord(
        checkpointKey,
        JSON.stringify(storedRetainedAssetDescriptor),
      );
      void withTx(db, (tx) =>
        rememberRetainedRecoveryAssetCheckpointInTx(tx, storedRetainedAssetDescriptor),
      );
      void readRetainedRecoveryAssetCheckpoint(db, checkpointKey);
      void inspectRetainedRecoveryAssetCheckpoint(db, checkpointKey);
      const storedRetainedAssets: RetainedRecoveryAssetPayload =
        await requireStoredRetainedRecoveryAssetCheckpoint(
          db,
          retainedAssetPayload,
          parsedIdentity,
          retainedAssetSources,
        );
      void storedRetainedAssets.history;
      // @ts-expect-error Per-run manifests remain immutable.
      verifiedRetainedAssets.history.effectSets.push(retainedImages.effectSets[0]);
      // @ts-expect-error Original input requirements remain immutable.
      verifiedRetainedAssets.originalImages.entries.length = 0;
      // @ts-expect-error Retained source expectations remain immutable.
      retainedAssetCheckpoint.binding.localCheckpoint.sha256 = "changed";
      void parseSharedRecoveryRetainedCheckpointRecord(
        checkpointKey,
        JSON.stringify(retainedCheckpoint),
        JSON.stringify(retainedBinding.localCheckpoint),
      );
      void withTx(db, (tx) => rememberSharedRecoveryRetainedCheckpointInTx(tx, retainedCheckpoint));
      void readSharedRecoveryRetainedCheckpoint(db, checkpointKey);
      void inspectSharedRecoveryRetainedCheckpoint(db, checkpointKey);
      const storedRetained: SharedRecoveryRetainedHistory =
        await requireStoredSharedRecoveryRetainedCheckpoint(
          db,
          retainedPayload,
          parsedIdentity,
          originalPayload,
          result,
          savedPayload,
        );
      void storedRetained.effectSets;
      void parseSharedRecoveryExecutionCheckpointRecord(
        checkpointKey,
        JSON.stringify(expected),
        JSON.stringify(binding.localCheckpoint),
      );
      void withTx(db, (tx) => rememberSharedRecoveryExecutionCheckpointInTx(tx, expected));
      void readSharedRecoveryExecutionCheckpoint(db, checkpointKey);
      void inspectSharedRecoveryExecutionCheckpoint(db, checkpointKey);
      const stored: SharedRecoveryExecutionHistory =
        await requireStoredSharedRecoveryExecutionCheckpoint(
          db,
          result,
          parsedIdentity,
          savedPayload,
        );
      void stored.effectSets;
      // @ts-expect-error Execution histories are immutable.
      result.effectSets[0].executions.push(root);
      // @ts-expect-error Retained execution counts are immutable.
      expected.selection.effectSets[0].executionCount = 0;
    });
    void required.entries;
    // @ts-expect-error Parsed history manifests are immutable.
    historyImages.effectSets.push({ id: "extra", manifest: { version: 1, entries: [] } });
    const remembered = await rememberSharedRecoveryCheckpoint(db, descriptor);
    const binding: SharedRecoveryCheckpointBinding = remembered.binding;
    void inspectSharedRecoveryCheckpoint(db, checkpointKey);
    void validateStoredSharedRecoveryCheckpoint(db, async () => db, savedPayload, parsedIdentity);
    void binding;
    void projection;
    void prepared;
    void target;
    // @ts-expect-error Shared content descriptors are immutable.
    descriptor.sha256 = "b".repeat(64);
    // @ts-expect-error Shared history payloads are immutable.
    savedPayload.history.effectSets.push({ id: "extra", effects: [] });
  },
);
// @ts-expect-error Reconstruction effects are immutable.
sharedEffect.ord = 1;
// @ts-expect-error Materialization selections are immutable.
sharedSelection.effectSets.push({ id: "extra", effectCount: 0 });
// @ts-expect-error Parsed shared projections are immutable.
sharedProjection.schemaId = "other";
// @ts-expect-error Parsed host identities are immutable.
parsedIdentity.deviceId = "other";
void captureRecoveryCheckpoint(db, parsedIdentity, async (tx) => {
  const source: RecoveryCheckpointHistory = { history: sharedHistory, selection: sharedSelection };
  // @ts-expect-error Capture readers expose a restricted read facade.
  void tx.run;
  return source;
}).then((value) => {
  const captured: CapturedRecoveryCheckpoint = value;
  const local: LocalRecoverySnapshot = captured.local.snapshot;
  const shared: SharedRecoveryHistoryPayload = captured.shared.payload;
  void local;
  void shared;
  // @ts-expect-error Captured checkpoint descriptors are immutable.
  captured.local.checkpoint.sha256 = "changed";
  // @ts-expect-error Captured shared selections preserve immutable materialization order.
  captured.shared.payload.selection.effectSets.push({ id: "extra", effectCount: 0 });
});
void captureLocalRecoveryCheckpoint(db, checkpoint.identity, async () => checkpoint.selection).then(
  ({ snapshot, checkpoint }) => {
    const captured: LocalRecoverySnapshot = snapshot;
    void rememberLocalRecoveryCheckpoint(db, checkpoint);
    void validateStoredLocalRecoveryCheckpoint(db, async () => db, captured, checkpoint.identity);
    void describeRecoveryAssets({
      localSnapshot: captured,
      sharedHistory,
      binding: { localCheckpoint: checkpoint, checkpoint: {} },
      history: {},
    }).then(async ({ payload, checkpoint: assets }) => {
      const parsed: RecoveryAssetPayload = parseRecoveryAssetPayload(payload);
      const descriptor: RecoveryAssetCheckpoint = parseRecoveryAssetCheckpoint(assets);
      const verified: RecoveryAssetPayload = await requireRecoveryAssetCheckpoint(
        parsed,
        descriptor,
        captured.identity,
        { localSnapshot: captured, sharedHistory },
      );
      void verified.manifest.entries;
      void parseRecoveryAssetCheckpointRecord(checkpointKey, JSON.stringify(descriptor));
      void rememberRecoveryAssetCheckpoint(db, descriptor);
      void withTx(db, (tx) => rememberRecoveryAssetCheckpointInTx(tx, descriptor));
      void readRecoveryAssetCheckpoint(db, checkpointKey);
      void inspectRecoveryAssetCheckpoint(db, checkpointKey);
      const stored: RecoveryAssetPayload = await requireStoredRecoveryAssetCheckpoint(
        db,
        parsed,
        captured.identity,
        { localSnapshot: captured, sharedHistory },
      );
      void stored.manifest;
      // @ts-expect-error Asset descriptors retain immutable checkpoint bindings.
      descriptor.binding.localCheckpoint.sha256 = "b".repeat(64);
      // @ts-expect-error Per-record asset requirements are immutable.
      parsed.history.effectSets.push({ id: "extra", manifest: { version: 1, entries: [] } });
    });
  },
);
void parseLocalRecoveryCheckpointRecord(checkpointKey, JSON.stringify(checkpoint)).identity;
// @ts-expect-error Checkpoint descriptors are immutable.
checkpoint.sha256 = "b".repeat(64);
// @ts-expect-error History checks require an explicit supported mode.
void validateMigrationHistory([], "automatic");

declare const actionRecovery: LocalRecoveryHandlersV3;
declare const importInput: ActionInputsV3["system.import"];
const actionRegistry = createServiceActionRegistryV3(actionRecovery);
const actionBindings = () =>
  createActionBindings({ mode: "record", allocateId: () => "allocated", now: () => 123 });
const actionOptions = {
  db,
  schemaVersion: 39,
  registry: actionRegistry,
  invocation: { id: "root", kind: "system.import", contractVersion: 3, input: importInput },
  bindings: actionBindings(),
  createContext: (
    actions: ServiceActionContext["actions"],
    db: ServiceActionContext["db"],
  ): ServiceActionContext => ({ actions, db, value: context }),
};
void runActionGroup(actionOptions).then((group: ActionGroupResult) => {
  // @ts-expect-error Recorded root inputs and identities are immutable.
  group.invocation.id = "changed";
});
const historyCapture = createActionHistoryCaptureHooks(
  {
    id: "captured-import",
    source: "origin",
    deviceId: "device",
    epochId: "epoch",
    hlc: "1:0",
    schemaVersion: 40,
  },
  async (tx, receipt: ActionHistoryCaptureReceipt) => {
    void tx.values;
    void receipt.invocation.input;
    void receipt.effects[0]?.before;
    const required = effectAssetNames([receipt.invocation, ...receipt.executions], receipt.effects);
    void selectAssetManifest({ version: 1, entries: [] }, required);
    // @ts-expect-error Capture identities and image inventories are immutable.
    receipt.id = "changed";
    // @ts-expect-error Capture effects cannot be appended by the local publisher.
    receipt.effects.push({});
  },
);
void runActionGroup({ ...actionOptions, ...historyCapture });
const actionComposition: CompositionOptionsV3<typeof context, {}> = {
  db,
  id: "composition",
  schemaVersion: 39,
  registry: actionRegistry,
  bindings: actionBindings(),
  value: context,
  readers: {},
  operation: async (access: CompositionAccessV3<{}>) => {
    await access.dispatch(["import"], "system.import", importInput);
    await access.dispatch(["repair"], "system.repair", {
      args: {},
      body: { target: "inventories" },
    });
    // @ts-expect-error Batch creation is available starting with contract version 4.
    await access.dispatch(["batch"], "cards.createBatch", {});
    // @ts-expect-error Local-only methods cannot become syncable composition children.
    await access.dispatch(["local"], "taskspaces.saveFile", {});
  },
};
void composeActionsV3(actionComposition);
void withActionReplayTransaction(db, (session) => session.replay(actionOptions));
const recordingResult: Promise<string> = withActionRecordingTransaction(
  db,
  async (session: ActionRecordingSession) => {
    void session.db.values;
    // @ts-expect-error Recording sessions do not expose replay dispatch.
    void session.replay;
    // @ts-expect-error The owning transaction handle cannot be substituted.
    session.db = db;
    return (await session.record(actionOptions)).invocation.id;
  },
);
void recordingResult;
const recordingCleanup = new ActionRecordingCleanupError(new Error("root"), new Error("cleanup"));
const recordingCleanupCode: "action-recording-cleanup" = recordingCleanup.code;
void recordingCleanupCode;

declare const batchRecovery: LocalRecoveryHandlersV4;
declare const batchBody: CardBatchCreateInput;
const batchInput: ActionInputsV4["cards.createBatch"] = {
  args: { namespaceId: "namespace" },
  body: batchBody,
};
// @ts-expect-error Batch contents are immutable caller input.
batchBody.contents.push("extra");
const batchComposition: CompositionOptionsV4<typeof context, {}> = {
  ...actionComposition,
  registry: createServiceActionRegistryV4(batchRecovery),
  operation: async (access: CompositionAccessV4<{}>) => {
    await access.dispatch(["batch"], "cards.createBatch", batchInput);
    // @ts-expect-error Workspace pruning starts with version 5.
    await access.dispatch(["prune"], "taskspaces.prune", { args: { taskspaceId: "global" } });
    await access.dispatch(["import"], "system.import", importInput);
    // @ts-expect-error Local-only methods cannot become version 4 composition children.
    await access.dispatch(["local"], "taskspaces.saveFile", {});
  },
};
void composeActionsV4(batchComposition);

declare const pruneRecovery: LocalRecoveryHandlersV5;
const pruneInput: ActionInputsV5["taskspaces.prune"] = { args: { taskspaceId: "global" } };
const badPruneInput: ActionInputsV5["taskspaces.prune"] = {
  args: { taskspaceId: "global" },
  // @ts-expect-error Pruning has no local path or body payload.
  body: { path: "local" },
};
void badPruneInput;
const pruneComposition: CompositionOptionsV5<typeof context, {}> = {
  ...batchComposition,
  registry: createServiceActionRegistryV5(pruneRecovery),
  operation: async (access: CompositionAccessV5<{}>) => {
    await access.dispatch(["prune"], "taskspaces.prune", pruneInput);
    // @ts-expect-error Discovered identity reattachment starts with version 6.
    await access.dispatch(["reattach"], "taskspaces.reattach", {
      args: { taskspaceId: "global" },
      body: { namespaceId: null, name: "Exact" },
    });
    await access.dispatch(["batch"], "cards.createBatch", batchInput);
    // @ts-expect-error Local-only file operations remain unavailable in version 5 compositions.
    await access.dispatch(["local"], "taskspaces.saveFile", {});
  },
};
void composeActionsV5(pruneComposition);
void taskspaces.prune(db, context, "global");

declare const reattachRecovery: LocalRecoveryHandlersV6;
const reattachInput: ActionInputsV6["taskspaces.reattach"] = {
  args: { taskspaceId: "global" },
  body: { namespaceId: null, name: "Exact" },
};
const invalidReattach: ActionInputsV6["taskspaces.reattach"] = {
  args: { taskspaceId: "global" },
  // @ts-expect-error Reattachment requires an explicit namespace or null.
  body: { name: "Exact" },
};
void invalidReattach;
const reattachComposition: CompositionOptionsV6<typeof context, {}> = {
  ...pruneComposition,
  registry: createServiceActionRegistryV6(reattachRecovery),
  operation: async (access: CompositionAccessV6<{}>) => {
    await access.dispatch(["reattach"], "taskspaces.reattach", reattachInput);
    await access.dispatch(["prune"], "taskspaces.prune", pruneInput);
    // @ts-expect-error File recovery remains local-only in version 6.
    await access.dispatch(["local"], "taskspaces.saveFile", {});
  },
};
void composeActionsV6(reattachComposition);
void taskspaces.reattach(db, context, "global", { namespaceId: null, name: "Exact" });

declare const exactRecovery: LocalRecoveryHandlersV7;
const exactInput: ActionInputsV7["taskspaces.createExact"] = {
  args: { namespaceId: "n" },
  body: { name: " Exact ", scopeId: null },
};
const badExact: ActionInputsV7["taskspaces.createExact"] = {
  args: { namespaceId: "n" },
  // @ts-expect-error An explicit scope or null is required.
  body: { name: "Exact" },
};
void badExact;
const exactComposition: CompositionOptionsV7<typeof context, {}> = {
  ...reattachComposition,
  registry: createServiceActionRegistryV7(exactRecovery),
  operation: async (access: CompositionAccessV7<{}>) => {
    await access.dispatch(["exact"], "taskspaces.createExact", exactInput);
    await access.dispatch(["reattach"], "taskspaces.reattach", reattachInput);
    // @ts-expect-error Filesystem work remains local-only.
    await access.dispatch(["local"], "taskspaces.saveFile", {});
  },
};
void composeActionsV7(exactComposition);
declare const namedMoveRecovery: LocalRecoveryHandlersV8;
const namedMoveInput: ActionInputsV8["cards.move"] = {
  args: { namespaceId: "source" },
  body: { cardIds: ["card"], targetNamespaceId: "destination" },
};
const namedMoveComposition: CompositionOptionsV8<typeof context, {}> = {
  ...exactComposition,
  registry: createServiceActionRegistryV8(namedMoveRecovery),
  operation: async (access: CompositionAccessV8<{}>) => {
    await access.dispatch(["move"], "cards.move", namedMoveInput);
    // @ts-expect-error Filesystem recovery is not a syncable composition child.
    await access.dispatch(["local"], "taskspaces.saveFile", {});
  },
};
void composeActionsV8(namedMoveComposition);
void taskspaces.createExact(db, context, "n", { name: " Exact ", scopeId: null });
const oldExact: CompositionOptionsV6<typeof context, {}> = {
  ...reattachComposition,
  operation: async (access) => {
    // @ts-expect-error Exact creation starts in version 7.
    await access.dispatch(["exact"], "taskspaces.createExact", exactInput);
  },
};
void oldExact;

void readActionHistoryRoot(db, "root").then((history) => {
  if (!history) return;
  const seq: string = history.root.seq;
  void createActionBindings({ mode: "replay", bindings: history.root.generated });
  void seq;
  void history.effectSets[0]?.effects[0]?.before;
  // @ts-expect-error Read snapshots preserve immutable first-record sequences.
  history.root.seq = "1";
  // @ts-expect-error Returned set inventories are immutable.
  history.effectSets.push({});
});

const originExpectation: ActionHistoryOriginExpectation = {
  capture: {
    id: "origin-set",
    source: "origin",
    deviceId: "device",
    epochId: "epoch",
    hlc: "1:0",
    schemaVersion: migrations.at(-1)!.idx,
  },
  invocation: {
    id: "root",
    kind: "system.repair",
    contractVersion: 3,
    input: { args: {}, body: { target: "inventories" } },
  },
  generated: {},
};
void inspectActionHistoryOrigin(db, originExpectation).then(
  (result: ActionHistoryOriginInspection) => {
    if (result.status === "recorded") {
      const sequence: string = result.history.root.seq;
      void sequence;
      void result.origin.execution;
      // @ts-expect-error Recorded snapshots are immutable.
      result.origin.id = "changed";
    } else {
      // @ts-expect-error Absence carries no retained history.
      void result.history;
    }
  },
);
void withReadTx(db, (tx) => inspectActionHistoryOrigin(tx, originExpectation));
void withTx(db, (tx) => inspectActionHistoryOrigin(tx, originExpectation));
// @ts-expect-error Origin expectations cannot describe later replay sources.
const laterOriginSource: ActionHistoryOriginExpectation["capture"]["source"] = "rebase";
void laterOriginSource;

const canonicalHistorySelection: ActionHistoryCheckpointSelection = {
  baseline: { id: "baseline", projection: sharedProjection },
  effectSets: [{ id: "set", rootId: "root", effectCount: 0, executionCount: 1 }],
};
const canonicalArchivesSelection: ActionHistoryArchivesSelection = {
  checkpoint: canonicalHistorySelection,
  originals: { rootIds: ["root"], actionIds: ["root"] },
  runs: [
    {
      ...canonicalHistorySelection.effectSets[0],
      source: "origin",
      baseline: canonicalHistorySelection.baseline,
    },
  ],
};
void captureActionHistoryArchives(
  db,
  checkpoint.identity,
  async () => canonicalArchivesSelection,
).then((result) => {
  const captured: CapturedActionHistoryArchives = result;
  const sequence: string | undefined = captured.actionArchive.payload.actions[0]?.seq;
  void sequence;
  void captured.runArchive.checkpoint.sha256;
  const archiveAssetSources: ActionHistoryArchiveAssetSources = {
    localSnapshot: captured.local.snapshot,
    sharedHistory: captured.shared.payload,
    executions: captured.executions.payload,
    actions: captured.actions.payload,
    checkpoints: {
      local: captured.local.checkpoint,
      shared: captured.shared.checkpoint,
      executions: captured.executions.checkpoint,
      actions: captured.actions.checkpoint,
    },
    actionArchive: captured.actionArchive.payload,
    runArchive: captured.runArchive.payload,
    actionArchiveCheckpoint: captured.actionArchive.checkpoint,
    runArchiveCheckpoint: captured.runArchive.checkpoint,
  };
  void describeActionHistoryArchiveAssets(archiveAssetSources, { version: 1, entries: [] }).then(
    (assets) => {
      const sha256: string = assets.runAssets.checkpoint.sha256;
      void sha256;
      const contents = parseRecoveryBundleSources({
        localSnapshot: captured.local.snapshot,
        sharedHistory: captured.shared.payload,
        executions: captured.executions.payload,
        originalActions: captured.actions.payload,
        actionArchive: captured.actionArchive.payload,
        runArchive: captured.runArchive.payload,
        currentAssets: assets.currentAssets.payload,
        runAssets: assets.runAssets.payload,
      });
      void describeRecoveryBundleIndex(assets.runAssets.checkpoint, contents).then((bundle) => {
        const request: RecoveryActionHistoryOptions = {
          index: bundle.index,
          checkpoint: bundle.checkpoint,
          expected: captured.local.snapshot.identity,
          destinationExpected: captured.local.snapshot.identity,
          mode: "complete",
          contents,
          verify: async (tx) => {
            void tx;
          },
        };
        void installRecoveryActionHistory(db, async () => db, request).then((result) => {
          const installed: RecoveryActionHistoryInstallation = result;
          const changed: boolean = installed.changed;
          void changed;
          // @ts-expect-error Installed inventories are immutable.
          installed.effectSetIds.push("changed");
        });
        const inspection: RecoveryMaterializationOptions = {
          index: request.index,
          checkpoint: request.checkpoint,
          expected: request.expected,
          destinationExpected: request.destinationExpected,
          mode: request.mode,
          contents,
        };
        void inspectRecoveryActivationProgress(db, inspection).then(
          (progress: RecoveryActivationProgress) => {
            const phase: "staged" | "history" | "materialization" | "blocked" | "active" =
              progress.phase;
            const selection: ActionHistoryCheckpointSelection = progress.selection;
            void phase;
            void selection;
            // @ts-expect-error Activation progress snapshots remain immutable.
            progress.phase = "staged";
            // @ts-expect-error Current selection snapshots remain immutable.
            progress.selection.effectSets.push({});
          },
        );
        // @ts-expect-error Progress inspection accepts no writer callback.
        void inspectRecoveryActivationProgress(db, { ...inspection, verify: async () => {} });
        void withReadTx(db, (tx) => inspectRecoveryActivationProgress(tx, inspection));
        void withTx(db, (tx) => inspectRecoveryActivationProgress(tx, inspection));
        void installRecoveryMaterialization(db, request).then(
          (installed: RecoveryMaterializationInstallation) => {
            const changed: boolean = installed.changed;
            void changed;
            // @ts-expect-error Persisted initial selections are immutable.
            installed.selection.effectSets.push({});
          },
        );
        void readRecoveryMaterializationInstallation(db);
        void blockRecoveryWrites(db, request).then((blocked: RecoveryWriteBlockInstallation) => {
          const changed: boolean = blocked.changed;
          void changed;
          // @ts-expect-error Blocking intent retains an immutable selection.
          blocked.selection.effectSets.push({});
        });
        void readRecoveryWriteBlock(db);
        void activateRecoveryEpoch(db, request).then((active: RecoveryEpochActivation) => {
          const changed: boolean = active.changed;
          void changed;
          // @ts-expect-error Activation receipts remain immutable.
          active.selection.effectSets.push({});
        });
        void readRecoveryEpochActivation(db);
        void captureActiveRecoveryCheckpoint(db, request.destinationExpected, "next").then(
          (captured) => {
            const checkpoint: CapturedActionHistoryCheckpoint = captured;
            void checkpoint;
          },
        );
        void readActiveRecoveryMaterialization(db, request.destinationExpected).then(
          (selection) => {
            const current: ActionHistoryCheckpointSelection = selection;
            void current;
            // @ts-expect-error Current materialization snapshots remain immutable.
            selection.effectSets.push({});
          },
        );
        void verifyRecoveryActivation(db, request).then((result) => {
          const selection: ActionHistoryCheckpointSelection = result.selection;
          void selection;
          // @ts-expect-error Verified selection snapshots are immutable.
          result.selection.effectSets.push({});
        });
        void inspectRecoveryMaterialization(db, inspection).then(
          (result: RecoveryMaterializationInspection) => {
            const selection: ActionHistoryCheckpointSelection = result.selection;
            void selection;
            // @ts-expect-error Inspected materialization order is immutable.
            result.selection.effectSets.push({});
          },
        );
      });
      // @ts-expect-error Parsed source inventories are immutable.
      contents.runAssets = assets.runAssets.payload;
      // @ts-expect-error Parsed local rows remain immutable.
      contents.localSnapshot.tables.push({});
      // @ts-expect-error Broader manifest entries are immutable.
      assets.runAssets.payload.manifest.entries.push({});
      // @ts-expect-error Current manifest results are immutable.
      assets.currentAssets.checkpoint.sha256 = "changed";
    },
  );
  // @ts-expect-error Captured run inventories are immutable.
  captured.runArchive.payload.effectSets.push({});
  // @ts-expect-error Captured original sequences are immutable.
  captured.actionArchive.payload.actions[0].seq = "1";
});
void captureActionHistoryCheckpoint(
  db,
  checkpoint.identity,
  async () => canonicalHistorySelection,
).then((result) => {
  const captured: CapturedActionHistoryCheckpoint = result;
  void captured.local.snapshot.selection;
  void captured.shared.projection;
  void captured.executions.payload.effectSets[0]?.executions;
  const sequence: string | undefined = captured.actions.payload.actions[0]?.seq;
  void sequence;
  const descriptors: ActionHistoryCheckpointDescriptors = {
    local: captured.local.checkpoint,
    shared: captured.shared.checkpoint,
    executions: captured.executions.checkpoint,
    actions: captured.actions.checkpoint,
  };
  const assetSources: ActionHistoryCheckpointAssetSources = {
    localSnapshot: captured.local.snapshot,
    sharedHistory: captured.shared.payload,
    executions: captured.executions.payload,
    actions: captured.actions.payload,
    checkpoints: descriptors,
  };
  void describeActionHistoryCheckpointAssets(assetSources, { version: 1, entries: [] }).then(
    (assets) => {
      const hash: string = assets.checkpoint.sha256;
      void hash;
      // @ts-expect-error Derived image manifests are immutable.
      assets.payload.manifest.entries.push({});
    },
  );
  void rememberActionHistoryCheckpoint(db, descriptors).then(
    (saved: RememberedActionHistoryCheckpoint) => {
      const changed: boolean = saved.changed;
      void changed;
      // @ts-expect-error Registered checkpoint receipts are immutable.
      saved.changed = false;
    },
  );
  void withTx(db, (tx) => rememberActionHistoryCheckpointInTx(tx, descriptors));
  // @ts-expect-error Captured original inventories are immutable.
  captured.actions.payload.actions.push({});
});
