export type {
  NeedsDB,
  NeedsReader,
  ReadsNamespace,
  NeedsTx,
  NeedsNamespace,
  NeedsPartition,
  NeedsLayer,
  NeedsWarp,
  NeedsInventory,
  NeedsScope,
  NeedsTaskspace,
  NeedsCards,
  NeedsNamespaceCards,
  NeedsNamespacePartition,
  NeedsNamespaceLayer,
  NeedsNamespaceWarp,
  NeedsNamespaceInventory,
  Namespace,
  Partition,
  Layer,
  Card,
  Scope,
  ScopeRel,
  ScopeArea,
  Glue,
  GlueRel,
  Taskspace,
  Warp,
  Inventory,
  CardPositionUpdate,
} from "./database-types.js";
export type {
  CardInventory,
  CardData,
  CardWithGlue,
  PartitionWithColor,
  TaskspaceSummary,
  TaskspaceDirectoryOutcome,
  TaskspaceEntryKind,
  TaskspaceEntry,
  TaskspaceListing,
  WalkTruncation,
  TaskspaceTruncation,
  TaskspaceFileNode,
  TaskspaceFileTree,
  TagSource,
  TagHit,
  TagScanTruncation,
  NamespaceDataSnapshot,
} from "./types.js";
export type {
  PositionInput,
  CardIdsInput,
  NamedInput,
  CardCreateInput,
  CardBatchCreateInput,
  CardUpdateFields,
  CardUpdateInput,
  CardUpdatePositionsInput,
  CardRemoveInput,
  CardMoveInput,
  CardSetLayerInput,
  CardSetPartitionInput,
  CardSetStackingInput,
  CardSquashInput,
  GlueCreateInput,
  GlueRemoveInput,
  LayerCreateInput,
  LayerRenameInput,
  LayerReorderInput,
  PartitionCreateInput,
  PartitionRenameInput,
  ScopeCreateInput,
  ScopeRenameInput,
  ScopeAddMembersInput,
  ScopeRemoveMembersInput,
  ScopeCreateAreaInput,
  ScopeUpdateAreaInput,
  WarpCreateInput,
  WarpUpdateInput,
  InventoryCreateInput,
  InventoryUpdateInput,
  InventoryStowInput,
  InventoryTakeCardInput,
  InventoryTakeInput,
  NamespaceCreateInput,
} from "./services/inputs.js";
export {
  NotFoundError,
  DefaultPartitionError,
  DefaultLayerError,
  ValidationError,
  ConflictError,
  LimitError,
  UnavailableError,
} from "./errors.js";
export { domainErrorCode, type DomainErrorCode } from "./services/error-code.js";

export type {
  MigrationRecord,
  MigrationHistoryMode,
  MigrationHistoryRow,
  MigrationHistoryValidation,
  MigrationApplicationResult,
} from "./migration-types.js";
export {
  MigrationHistoryError,
  SchemaMismatchError,
  type MigrationHistoryFailure,
} from "./migrations/errors.js";

export type {
  SchemaValue,
  SchemaRow,
  SchemaQuery,
  SchemaIndex,
  SchemaObject,
  SchemaManifest,
  SchemaComparison,
} from "./schema-types.js";

export type { TagsViewData } from "./services/tags.js";
export type { TreemapSnapshot, TreemapPartition } from "./services/map.js";

export {
  cardSpan,
  footprintCells,
  lastCell,
  planStow,
  planRefit,
  overlappingCards,
  planRepair,
  inventoryFootprints,
  storedCardIds,
  slotCell,
  inventoryRows,
  type SlotPlacement,
  type InventoryPlacement,
  type Footprint,
  type Sized,
  type TakenCard,
  INVENTORY_LINE_CHARS,
  INVENTORY_SPAN_SOURCE_CHARS,
} from "./inventory.js";
export {
  splitCardContent,
  squashCardPositions,
  squashInventorySlots,
  nextSquashInventoryName,
  DEFAULT_SQUASH_PATTERN,
  type CardPosition,
} from "./squash.js";
export {
  CANVAS_W,
  CANVAS_H,
  type BoardRect,
  SCOPE_AREA_MIN_SIZE,
  clamp,
  WARP_HINT_MAX_CHARS,
  contentLimitIssue,
  checkCardContent,
  chunked,
  CONTENT_MAX,
  type CardContentCheck,
  NAME_MAX,
  BATCH_MAX,
  INSERT_CHUNK_MAX,
  STATEMENT_PARAMS_MAX,
  PATH_KINDS,
  type PathKind,
  DEFAULT_LAYER_NAME,
  DEFAULT_PARTITION_NAME,
  TAG_SIGIL,
  TAG_SEGMENT_CHARS_MAX,
  TAG_LEVELS_MAX,
  TAG_EXCERPT_CHARS_MAX,
  TAG_CARD_HITS_MAX,
  TAG_CARD_ROWS_PAGE,
  CARD_WIDTH_RANGE,
  CONTENT_MAX_RANGE,
  CANVAS_WIDTH_RANGE,
  CANVAS_HEIGHT_RANGE,
  INVENTORY_COLUMNS,
  INVENTORY_MIN_ROWS,
  INVENTORY_SLOT_MAX,
  INVENTORY_CELL,
  INVENTORY_SPAN_MAX,
  INVENTORY_TAB_SIZE,
  taskspaceNameIssue,
  TASKSPACE_DIR_ENTRIES_MAX,
  TASKSPACE_FILE_BYTES_MAX,
  TASKSPACE_SSG_TOTAL_BYTES_MAX,
  TASKSPACE_SSG_DEPTH_MAX,
  TASKSPACE_SSG_NODES_MAX,
} from "./constants/index.js";

export { normalizeTag, splitTag, tagMatches, tagMatcher, TAG_RE } from "./tag/syntax.js";
export { scanTagPositions, scanTagLines, type TagPosition, type TagLineHit } from "./tag/scan.js";
export {
  sourceKey,
  hitRowKey,
  capHitsByKind,
  groupHitRows,
  groupHitsByTaskspace,
  taggedWith,
  type TagHitOf,
  isCardHit,
  isFileHit,
  type CappedHits,
  type TagHitRow,
  type TaskspaceHitGroup,
} from "./tag/hits.js";
export { buildTagTree, type TagCounts, type TagNode } from "./tag/tree.js";
export { scanUrls, type UrlSpan } from "./urls.js";
export { applyPalette, PALETTE } from "./palette.js";
export { compareIds } from "./order.js";

export { byteLength } from "./byte-length.js";
export { isPlainObject } from "./plain-object.js";
export { entryNameIssue } from "./entry-name.js";
export { errorMessage } from "./error-message.js";

export { IMAGE_MAX_BYTES, imagePath, imageReference } from "./images.js";
export {
  ASSET_MANIFEST_VERSION,
  AssetManifestError,
  parseAssetManifest,
  mergeAssetManifests,
} from "./actions/asset-manifest.js";
export type { AssetManifest, AssetManifestEntry } from "./actions/asset-manifest.js";
export {
  LOCAL_RECOVERY_CHECKPOINT_VERSION,
  parseLocalRecoveryCheckpoint,
  parseLocalRecoveryCheckpointRecord,
} from "./actions/local-recovery-checkpoint.js";
export type {
  LocalRecoveryCheckpoint,
  LocalRecoveryCheckpointKey,
} from "./actions/local-recovery-checkpoint.js";
export { LocalRecoveryError } from "./actions/local-recovery.js";
export type { LocalRecoveryIdentity, LocalRecoverySelection } from "./actions/local-recovery.js";

export type { ActionInputsV1, ActionKindV1 } from "./actions/contracts.js";
export type { ActionInputsV2, ActionKindV2 } from "./actions/contracts-v2.js";
export type { ActionInputsV3, ActionKindV3 } from "./actions/contracts-v3.js";
export type { ActionInputsV4, ActionKindV4 } from "./actions/contracts-v4.js";
export type { ActionInputsV5, ActionKindV5 } from "./actions/contracts-v5.js";
export type { ActionInputsV6, ActionKindV6 } from "./actions/contracts-v6.js";
export { prepareSharedImportInput, sharedImportAssetNames } from "./actions/import-input.js";
export type { SharedTaskspace } from "./database-types.js";
