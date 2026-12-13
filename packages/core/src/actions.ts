import type { ActionInputsV7, SyncableActionKindV7 } from "./actions/contracts-v7.js";
import type { ActionInputsV8, SyncableActionKindV8 } from "./actions/contracts-v8.js";
/** Opt-in service action execution. Trusted hosts own persistent capture and activation. */
import type { ActionInputsV3, SyncableActionKindV3 } from "./actions/contracts-v3.js";
import type { ActionInputsV4, SyncableActionKindV4 } from "./actions/contracts-v4.js";
import type { ActionInputsV5, SyncableActionKindV5 } from "./actions/contracts-v5.js";
import type { ActionInputsV6, SyncableActionKindV6 } from "./actions/contracts-v6.js";
import type {
  CompositionAccess,
  CompositionOptions,
  CompositionReaders,
} from "./actions/composition.js";
export {
  ACTION_CONTRACT_VERSION_V3,
  actionContractsV3,
  type ActionInputsV3,
  type ActionKindV3,
  type SyncableActionKindV3,
} from "./actions/contracts-v3.js";
export {
  ACTION_CONTRACT_VERSION_V4,
  actionContractsV4,
  type ActionInputsV4,
  type ActionKindV4,
  type SyncableActionKindV4,
} from "./actions/contracts-v4.js";
export {
  createServiceActionRegistryV4,
  type LocalRecoveryHandlersV4,
} from "./actions/service-registry.js";
export { composeActionsV4 } from "./actions/composition-v4.js";
export type CompositionAccessV4<R extends CompositionReaders> = CompositionAccess<
  R,
  ActionInputsV4,
  SyncableActionKindV4
>;
export type CompositionOptionsV4<C, R extends CompositionReaders> = CompositionOptions<
  C,
  R,
  ActionInputsV4,
  SyncableActionKindV4
>;
export {
  ACTION_CONTRACT_VERSION_V5,
  actionContractsV5,
  type ActionInputsV5,
  type ActionKindV5,
  type SyncableActionKindV5,
} from "./actions/contracts-v5.js";
export {
  createServiceActionRegistryV5,
  type LocalRecoveryHandlersV5,
} from "./actions/service-registry.js";
export { composeActionsV5 } from "./actions/composition-v5.js";
export type CompositionAccessV5<R extends CompositionReaders> = CompositionAccess<
  R,
  ActionInputsV5,
  SyncableActionKindV5
>;
export type CompositionOptionsV5<C, R extends CompositionReaders> = CompositionOptions<
  C,
  R,
  ActionInputsV5,
  SyncableActionKindV5
>;
export {
  ACTION_CONTRACT_VERSION_V6,
  actionContractsV6,
  type ActionInputsV6,
  type ActionKindV6,
  type SyncableActionKindV6,
} from "./actions/contracts-v6.js";
export {
  createServiceActionRegistryV6,
  type LocalRecoveryHandlersV6,
} from "./actions/service-registry.js";
export { composeActionsV6 } from "./actions/composition-v6.js";
export type CompositionAccessV6<R extends CompositionReaders> = CompositionAccess<
  R,
  ActionInputsV6,
  SyncableActionKindV6
>;
export type CompositionOptionsV6<C, R extends CompositionReaders> = CompositionOptions<
  C,
  R,
  ActionInputsV6,
  SyncableActionKindV6
>;
export {
  createActionBindings,
  actionBindingPath,
  ActionBindingError,
  type ActionBinding,
  type ActionBindingMap,
  type ActionBindings,
} from "./actions/bindings.js";
export {
  createServiceActionRegistryV3,
  type LocalRecoveryHandlersV3,
  type ServiceActionContext,
} from "./actions/service-registry.js";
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
export { effectAssetNames, selectAssetManifest } from "./actions/asset-manifest.js";
export {
  createActionHistoryCaptureHooks,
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
export { composeActionsV3 } from "./actions/composition-v3.js";
export {
  defineCompositionReader,
  type CompositionReadHandle,
  type CompositionReader,
  type CompositionReaders,
  type CompositionContext,
  type CompositionPersistence,
} from "./actions/composition.js";
export type CompositionAccessV3<R extends CompositionReaders> = CompositionAccess<
  R,
  ActionInputsV3,
  SyncableActionKindV3
>;
export type CompositionOptionsV3<C, R extends CompositionReaders> = CompositionOptions<
  C,
  R,
  ActionInputsV3,
  SyncableActionKindV3
>;
export {
  withActionReplayTransaction,
  withActionRecordingTransaction,
  ActionReplayCleanupError,
  ActionRecordingCleanupError,
  type ActionReplaySession,
  type ActionRecordingSession,
} from "./actions/replay.js";

export {
  ACTION_CONTRACT_VERSION_V7,
  actionContractsV7,
  type ActionInputsV7,
  type ActionKindV7,
  type SyncableActionKindV7,
} from "./actions/contracts-v7.js";
export {
  createServiceActionRegistryV7,
  type LocalRecoveryHandlersV7,
} from "./actions/service-registry.js";
export { composeActionsV7 } from "./actions/composition-v7.js";
export type CompositionAccessV7<R extends CompositionReaders> = CompositionAccess<
  R,
  ActionInputsV7,
  SyncableActionKindV7
>;
export type CompositionOptionsV7<C, R extends CompositionReaders> = CompositionOptions<
  C,
  R,
  ActionInputsV7,
  SyncableActionKindV7
>;

export {
  ACTION_CONTRACT_VERSION_V8,
  actionContractsV8,
  type ActionInputsV8,
  type ActionKindV8,
  type SyncableActionKindV8,
} from "./actions/contracts-v8.js";
export {
  createServiceActionRegistryV8,
  type LocalRecoveryHandlersV8,
} from "./actions/service-registry.js";
export { composeActionsV8 } from "./actions/composition-v8.js";
export type CompositionAccessV8<R extends CompositionReaders> = CompositionAccess<
  R,
  ActionInputsV8,
  SyncableActionKindV8
>;
export type CompositionOptionsV8<C, R extends CompositionReaders> = CompositionOptions<
  C,
  R,
  ActionInputsV8,
  SyncableActionKindV8
>;

export {
  readActionHistoryRoot,
  inspectActionHistoryOrigin,
  ActionHistoryReadError,
  type ActionHistoryRoot,
  type ActionHistoryEffectSet,
  type ActionHistoryOriginExpectation,
  type ActionHistoryOriginInspection,
} from "./actions/history-reader.js";
