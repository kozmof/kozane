/** Service actions with trusted host capture and explicit filesystem recovery. */
export { actionSchemaVersions } from "./actions/schema-policy.js";
export {
  ACTION_CONTRACT_VERSION,
  actionContracts,
  type ActionInputs,
  type ActionKind,
  type SyncableActionKind,
  type CompositionChild,
} from "./actions/contracts.js";
export {
  createServiceActionRegistry,
  type LocalRecoveryHandlers,
  type ServiceActionContext,
} from "./actions/service-registry.js";
export {
  createActionBindings,
  actionBindingPath,
  ActionBindingError,
  type ActionBinding,
  type ActionBindingMap,
  type ActionBindings,
} from "./actions/bindings.js";
export {
  runActionGroup,
  ActionExecutionError,
  type ActionInvocation,
  type ActionExecutionRecord,
  type ActionGroupResult,
  type ActionChildResult,
  type ActionFrameAccess,
  type ActionGroupOptions,
} from "./actions/execution.js";
export { ActionContractRequiredError } from "./actions/registry.js";
export { ActionScopeRequiredError } from "./actions/allocations.js";
export { ActionWriteError } from "./actions/write-policy.js";
export { readForWriter, type WriterRead } from "./read-for-writer.js";
export { effectAssetNames, selectAssetManifest } from "./actions/asset-manifest.js";
export {
  createActionHistoryCaptureHooks,
  prepareActionHistoryCapture,
  ActionHistoryCaptureError,
  type ActionHistoryCaptureOptions,
  type ActionHistoryCaptureReceipt,
} from "./actions/history-capture.js";
export {
  enrollEmptyActionWorkspace,
  readActionWorkspaceEnrollment,
  ActionWorkspaceEnrollmentError,
  type ActionWorkspaceIdentity,
  type ActionWorkspaceEnrollment,
} from "./actions/workspace-enrollment.js";
export {
  composeActions,
  defineCompositionReader,
  type CompositionReadHandle,
  type CompositionReader,
  type CompositionReaders,
  type CompositionContext,
  type CompositionPersistence,
  type CompositionAccess,
  type CompositionOptions,
} from "./actions/composition.js";
export {
  withActionReplayTransaction,
  withActionRecordingTransaction,
  ActionReplayCleanupError,
  ActionRecordingCleanupError,
  type ActionReplaySession,
  type ActionRecordingSession,
} from "./actions/replay.js";
export {
  readActionHistoryRoot,
  inspectActionHistoryOrigin,
  ActionHistoryReadError,
  type ActionHistoryRoot,
  type ActionHistoryEffectSet,
  type ActionHistoryOriginExpectation,
  type ActionHistoryOriginInspection,
} from "./actions/history-reader.js";
