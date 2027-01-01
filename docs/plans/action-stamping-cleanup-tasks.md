# Action stamping pre-PR cleanup tasks

Complete CL-01 through CL-09 before opening the stamping and restoration PR
(PR-02 in the [completion checklist](action-stamping-tasks.md)). The
[merge plan](action-stamping-merge-plan.en.md) defines the scope and rationale.
CL-01 through CL-09 are complete. On 2026-12-29, the user confirmed that all CI
tests passed after [`e8d15cb5`](https://github.com/kozmof/kozane/commit/e8d15cb5).
This closes the previously pending Chromium and full-matrix acceptance checks.
No run URL or elapsed time was supplied. This is user-confirmed evidence,
not an independently retrieved GitHub report. The 15-minute CI target remains
separate and open.

The [final PR brief](action-stamping-pr.md) records the tested checkpoint, final
scope, compatibility changes, review map and retention limits. Continue with
PR-02 and PR-03. Earlier pending statements below describe their historical
checkpoints and are superseded by this final acceptance record.

Follow the order below. Keep task IDs stable and add evidence links when closing
a task. Preserve supported database upgrades, exact restoration and filesystem
recovery throughout the cleanup.

Keep migrations 0020–0048 and all compatibility corpus cohorts unchanged. CL-06
removes support code for unreleased intermediate epochs. CL-07 removes JSON
readers for formats 10–25 while retaining formats 7–9 and the current format 26.
Keep the corpus append-only and leave its retention checker unchanged.

After `6aaf17f5`, the user confirmed that all CI checks passed in 35m 48s. This
validated CL-01 and CL-02 and the CI follow-up changes at that earlier checkpoint.
The final `e8d15cb5` pass covers the remaining cleanup. Keep the earlier timings
as historical observations without assigning them to the latest run.

## Remove compatibility and duplicate paths

- [x] CL-01 Remove old-client compatibility. Remove the combined taskspace rename
      `PATCH`, directory movement in `renameTaskspace`, its legacy combined journal
      and recovery, `managed-taskspace-rename-action.ts`, and V1 local-only lifecycle
      handlers. Remove the read-only fallback and HTTP error mappings after checking
      current-client usage. Resolve whether CLI layout movement is sufficient when
      directory rename leaves the UI. Record the `@kozane/client` breaking change in
      release notes. Preserve the filesystem recovery and legacy layout handling
      listed in [what stays](action-stamping-merge-plan.en.md#6-what-stays).

  The first batch (`9193e465`) removes the page-data fallback and duplicate-name status 400
  overrides. [Client selection checks](../../packages/kozane/src/lib/client-session.test.ts)
  cover explicit metadata and embedded-data precedence.
  [Loader checks](../../packages/kozane/src/lib/server/page-client.test.ts) cover live
  read-only servers and static exports. [HTTP adapter checks](../../packages/kozane/src/lib/server/http/api-handler.test.ts)
  and the [client mutation contract suite](../../packages/client/tests/client/mutation-contract.test.ts)
  cover status 409 and the conflict code. The [release note](../../.changeset/require-explicit-page-client-metadata.md)
  records these integration changes.

  First-batch validation passed with 435 tests across 20 focused Vitest suites,
  `pnpm check` (no errors or warnings), `pnpm exec oxlint` and `git diff --check`.
  This evidence covers the first batch.

  The second batch removes the combined rename endpoint, its journal and recovery
  branches, both obsolete rename wrappers and V1 local-only lifecycle declarations.
  Shared lifecycle handlers remain in versions 2–8 until CL-05. The
  [contract checks](../../packages/kozane/src/db/api/action-taskspace-v2.test.ts)
  verify refusal of removed V1 kinds. The [route checks](../../packages/kozane/src/routes/[namespaceId]/api/taskspaces/[taskspaceId]/server.test.ts)
  retain deletion capture and rollback coverage. [Directory checks](../../packages/kozane/src/lib/server/taskspace-service/directory-operation.test.ts)
  and [recovery checks](../../packages/kozane/src/lib/server/taskspace-service/recover-directory.test.ts)
  cover layout and removal, including refusal of obsolete intents without changing
  files or evidence. The fixed capture inventory retains its 87 remaining suites.

  CLI layout movement through `kozane doctor --fix` is sufficient for this PR.
  The UI changes labels only. [CLI layout checks](../../packages/kozane/src/cli/lib/taskspace-layout-journal.test.ts)
  cover complete path plans and preserve large integer, REAL, text and blob
  observations through interrupted confirmation recovery. Layout readers omit
  unnecessary timestamps. The [breaking-change release note](../../.changeset/remove-combined-taskspace-renames.md)
  covers the client endpoint and core contract changes. File recovery, managed
  deletion and legacy layout handling remain supported.

  Second-batch validation passed with 702 tests across 23 focused suites, followed
  by 116 route and recovery checks, 44 CLI layout checks and 24 source/spec audit
  checks. Both inventory runner suites passed all 13 checks. Final `pnpm check`
  reported no errors or warnings, and lint and whitespace checks passed.
  The full native gate remains incomplete after a worker `EPIPE` on the first
  attempt. The isolated retry passed 20 suites before stalling and was stopped.
  Full native, WASM, browser and CI validation remain required by CL-09.

- [x] CL-02 Remove managed-host opt-in branches. Remove optional `recording?`
      arguments and unrecorded managed write paths. Keep the explicit
      `@kozane/core/actions` boundary for portable embeddings that supply trusted
      capture and recovery. Verify normal CLI and server startup still establish
      mandatory enrollment and capture.

  The first batch removes the managed host's `withoutCapture` callback and both
  unenrolled fallback branches. Managed service, exact-creation and CLI writes
  reject recording overrides. Raw connections with managed workspace file
  bindings refuse these writes until a host is installed. Service actions resolve
  the host at execution time. Managed imports require that host and never fall
  back to the legacy local replacement helper. Conversion fixtures initially
  called that helper directly. The final CL-02 batch removes it as a dependency
  of the remaining CLI preparation cleanup and completes that part of CL-03.

  [Managed service checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts),
  [managed CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts)
  and [managed import checks](../../packages/kozane/src/cli/enrolled-import.e2e.test.ts)
  cover refusal before shared changes, local completion, staging or publication.
  The [release note](../../.changeset/require-managed-host-capture.md) records the
  managed-host behavior change.
  The final batch below removes the remaining recording arguments and unbound
  adapter paths. Full CI remains required by CL-09.

  First-batch validation passed with 157 tests across six focused suites,
  `pnpm check` with no errors or warnings, lint and whitespace checks. Markdown
  parsing and all 216 local links and anchors in the changed docs passed. The
  service and startup run selected 31 checks and left 23 outside that selection.
  Broader managed-service runs did not complete locally and were stopped.
  Full capture, recovery and CI validation remain required by CL-09.

  The second batch removes `recording?` and `TaskspaceLabelRecording` from the
  label-only helpers. Label writes require a host even on otherwise unbound
  adapters. The [portable label suite](../../packages/kozane/src/db/api/taskspace-label-action.test.ts)
  and [HTTP label checks](../../packages/kozane/src/routes/[namespaceId]/api/taskspaces/[taskspaceId]/label/server.test.ts)
  now use production enrollment, capture and materialization verification through
  a portable test host. They no longer import the capture prototype. Keep the
  fixed gate inventory unchanged. Other resource and CLI wrappers remain open.

  Second-batch validation passed with 57 source checks, 33 Node WASM checks and
  two native-host integration checks. Type checking reported no errors or
  warnings. Browser runtime checks and full CI remain required by CL-09.

  The third batch removes `recording?` from the shared taskspace create, rename
  and remove services and the kept-directory removal helper. These wrappers and
  label-only writes share mandatory host admission. Their portable tests use
  production enrollment and capture. The DELETE endpoint tests now capture
  ordinary kept, missing and deleted directory outcomes. Publication and failed
  commit checks retain pending journal evidence after completed disk work.
  Managed creation, exact-name creation, managed removal and other resource and
  CLI recording arguments remain open.

  [Lifecycle checks](../../packages/kozane/src/db/api/taskspace-action.test.ts),
  [kept-directory removal checks](../../packages/kozane/src/db/api/taskspace-removal-action.test.ts)
  and [DELETE endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/taskspaces/[taskspaceId]/server.test.ts)
  cover the migrated wrappers. Third-batch validation passed with 94 unit checks,
  116 endpoint, journal and recovery checks, 61 Node WASM checks and seven
  native-host integration and routing checks. Type checking, lint and whitespace
  checks passed. Browser runtime checks and full CI remain required by CL-09.

  The fourth batch removes `recording?` and `ManagedTaskspaceCreationRecording`
  from managed creation. The wrapper requires the shared host preparation path.
  Its portable suite and HTTP creation and compensation checks use production
  enrollment and capture. Failure checks keep the canonical schema intact and
  exercise SQL or owned callback errors inside the captured transaction.
  Four concurrent-edit claim checks now record intervening edits through capture
  rather than bypassing enrollment guards. Other claim fixtures still use the
  prototype. Exact-name creation, managed removal and other resource and CLI
  recording arguments remain open.

  Evidence is in the [managed creation suite](../../packages/kozane/src/db/api/managed-taskspace-creation-action.test.ts),
  [creation endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/taskspaces/server.test.ts)
  and [claim checks](../../packages/kozane/src/lib/server/taskspace-service/claim.test.ts).
  Fourth-batch validation passed with 109 source checks, 15 Node WASM checks and
  seven native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The fifth batch removes `recording?` and `ExactTaskspaceCreationRecording`
  from exact-name creation and routes it through shared service preparation with
  mandatory host admission. Version 7 exact-name semantics and atomic pending
  claim intent remain intact. The portable exact-name suite and native claim
  and recovery fixtures now use production enrollment and durable capture.
  Concurrent shared edits are captured separately. Fault probes exercise the
  intended transaction stage while preserving the canonical capture schema.
  Managed removal and other resource and CLI recording arguments remain open.

  Evidence is in the [exact-name creation suite](../../packages/kozane/src/db/api/taskspace-exact-creation-action.test.ts),
  [claim checks](../../packages/kozane/src/lib/server/taskspace-service/claim.test.ts),
  [claim recovery checks](../../packages/kozane/src/lib/server/taskspace-service/recover-claim.test.ts)
  and [recovery evidence checks](../../packages/kozane/src/lib/server/taskspace-service/recovery-evidence.test.ts).
  Fifth-batch validation passed with 28 portable source checks, 130 native claim
  and recovery checks, 28 Node WASM checks, 15 native-host integration and routing
  checks and one fresh-process CLI check. Focused follow-up checks verify that
  older contracts refuse exact creation before binding allocation and that
  changed claim intent fails before disk work. Type checking, lint and whitespace
  checks passed. Browser runtime checks and full CI remain required by CL-09.

  The sixth batch removes `recording?` and `ManagedTaskspaceRemovalRecording`
  from managed removal. The helper requires the shared host preparation path.
  Its portable suite and native directory and removal recovery fixtures use
  production enrollment and capture. Fault probes run at shared deletion or local
  confirmation, and rejected commits preserve the canonical schema, shared rows,
  history and pending journal evidence. Reviewed recovery still confirms once
  without repeating deletion, including after a competing confirmation.
  Other resource and CLI recording arguments remain open.

  Evidence is in the [managed removal suite](../../packages/kozane/src/db/api/managed-taskspace-removal-action.test.ts),
  [directory journal checks](../../packages/kozane/src/lib/server/taskspace-service/directory-operation.test.ts)
  and [directory recovery checks](../../packages/kozane/src/lib/server/taskspace-service/recover-directory.test.ts).
  Sixth-batch validation passed with 12 portable source checks, 210 native claim,
  directory, recovery and endpoint checks, 12 Node WASM checks and nine native-host
  integration and routing checks. Type checking, lint and whitespace checks
  passed. Browser runtime checks and full CI remain required by CL-09.

  The seventh batch removes `recording?` and `NamespaceActionRecording` from
  namespace creation, rename, removal and default selection. The helper and
  services require shared host preparation. Portable and HTTP namespace suites
  now use production enrollment, durable capture and materialization verification.
  Allocation and identity collision checks use the explicit portable action API.
  Replay preserves each destination's existing local metadata. Managed service
  execution preserves original capture-hook errors when native adapters would
  otherwise normalize SQL-shaped errors into domain conflicts.
  Other resource and CLI recording arguments remain open.

  Evidence is in the [portable namespace suite](../../packages/kozane/src/db/api/namespace-action.test.ts),
  [HTTP creation checks](../../packages/kozane/src/routes/api/namespaces/server.test.ts),
  [namespace service checks](../../packages/kozane/src/services/namespaces.test.ts)
  and [commit revision checks](../../packages/kozane/src/db/internal/commit-revision.test.ts).
  Seventh-batch validation passed with 87 source checks, 70 Node WASM checks and
  ten native-host integration and routing checks. The source checks include three
  capture-error compatibility checks for shared service preparation. Type checking,
  lint and whitespace checks passed. Browser runtime checks and full CI remain
  required by CL-09.

  The eighth batch removes `recording?` and `LayerActionRecording` from layer
  creation, rename, removal and reordering. The helper and services require
  shared host preparation. Portable and HTTP layer suites use production
  enrollment, durable capture and materialization verification. They preserve
  default-layer protection, duplicate-name errors, card movement and stacking
  replies, exact timestamps and SQL update effects for unchanged values.
  Allocation failure checks use the explicit portable action API. SQL, capture,
  publication and rejected commit checks restore shared rows, local metadata and
  durable capture state. Other resource and CLI recording arguments remain open.

  Evidence is in the [portable layer suite](../../packages/kozane/src/db/api/layer-action.test.ts),
  [layer creation and ordering checks](../../packages/kozane/src/routes/[namespaceId]/api/layers/server.test.ts)
  and [layer rename and removal checks](../../packages/kozane/src/routes/[namespaceId]/api/layers/[layerId]/server.test.ts).
  Eighth-batch validation passed with 81 source checks, 62 Node WASM checks and
  nine native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The ninth batch removes `recording?` and `PartitionActionRecording` from
  partition creation, rename and removal. The helper and services require shared
  host preparation. Portable and HTTP partition suites use production enrollment,
  durable capture and materialization verification. They preserve duplicate-name
  errors, default-partition protection, atomic card reassignment, unchanged
  timestamps and replay against the destination's current default. SQL refusal
  checks verify the intended trigger error and complete rollback. Allocation
  failure checks use the explicit portable action API. A native-host check
  verifies partition roots, card reassignment and retained effect-set manifests.
  Other resource and CLI recording arguments remain open.

  Evidence is in the [portable partition suite](../../packages/kozane/src/db/api/partition-action.test.ts),
  [partition creation checks](../../packages/kozane/src/routes/[namespaceId]/api/partitions/server.test.ts),
  [partition rename and removal checks](../../packages/kozane/src/routes/[namespaceId]/api/partitions/[partitionId]/server.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Ninth-batch validation passed with 62 source checks, 47 Node WASM checks and
  nine native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The tenth batch removes `recording?` and `WarpActionRecording` from warp
  creation, position updates and removal. The helper and services require shared
  host preparation. Portable and HTTP warp suites use production enrollment,
  durable capture and materialization verification. They preserve rounding,
  configured canvas limits, owned context and replay using destination limits
  without changing the recorded coordinates. SQL refusal and identity collision
  probes run inside captured transactions and verify the intended SQL errors.
  Allocation failure checks use the explicit portable action API. A native-host
  check verifies all three roots, original coordinates and retained manifests.
  Other resource and CLI recording arguments remain open.

  Evidence is in the [portable warp suite](../../packages/kozane/src/db/api/warp-action.test.ts),
  [warp creation checks](../../packages/kozane/src/routes/[namespaceId]/api/warps/server.test.ts),
  [warp movement and removal checks](../../packages/kozane/src/routes/[namespaceId]/api/warps/[warpId]/server.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Tenth-batch validation passed with 65 source checks, 47 Node WASM checks and
  nine native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The eleventh batch removes `recording?` and `InventoryActionRecording` from
  inventory creation, updates, removal, stow and take. The helper and services
  require shared host preparation. Portable and HTTP inventory suites use
  production enrollment, durable capture and materialization verification.
  They preserve slot planning, displaced cards, glue cleanup, timestamp values,
  canvas limits and no-effect same-slot stow history. SQL refusal checks verify
  the intended trigger errors and complete rollback. Allocation failure checks
  use the explicit portable action API. A native-host check verifies all five
  roots, stored card release, retained timestamps and effect-set manifests.
  Standalone inventory repair remains for CL-03. Other resource and CLI recording
  arguments remain open.

  Evidence is in the [portable inventory suite](../../packages/kozane/src/db/api/inventory-action.test.ts),
  [inventory endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/inventories/server.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Eleventh-batch validation passed with 92 source checks, 77 Node WASM checks and
  nine native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The twelfth batch removes `recording?` and `GlueActionRecording` from glue
  creation and removal. The helper and services require shared host preparation.
  Portable and HTTP glue suites use production enrollment, durable capture and
  materialization verification. They preserve caller order, surviving group
  identities, orphan cleanup, stored-card rules and no-effect removal history.
  SQL refusal probes verify the intended errors and complete rollback. Allocation
  failure checks use the explicit portable action API. A native-host check
  verifies group replacement, orphan cleanup, unchanged card rows, no-effect
  removal roots and retained manifests. Other resource and CLI recording
  arguments remain open.

  Evidence is in the [portable glue suite](../../packages/kozane/src/db/api/glue-action.test.ts),
  [glue endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/glues/server.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Twelfth-batch validation passed with 50 source checks, 41 Node WASM checks and
  nine native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The thirteenth batch removes `recording?` and `ScopeActionRecording` from scope
  creation, rename, board removal, membership changes and area changes. The helper
  and services require shared host preparation. Portable and HTTP scope suites
  use production enrollment, durable capture and materialization verification.
  They preserve global creation and rename, references from other namespaces and
  taskspaces, stored-card membership, rectangle limits and no-effect history.
  SQL refusal probes verify the intended errors and complete rollback. Allocation
  failure checks use the explicit portable action API. A native-host check verifies
  all eight operations, original rectangle input, unchanged card rows and retained
  manifests. Other resource and CLI recording arguments remain open.

  Evidence is in the [portable scope suite](../../packages/kozane/src/db/api/scope-action.test.ts),
  [scope creation checks](../../packages/kozane/src/routes/[namespaceId]/api/scopes/server.test.ts),
  [scope rename and removal checks](../../packages/kozane/src/routes/[namespaceId]/api/scopes/[scopeId]/server.test.ts),
  [membership checks](../../packages/kozane/src/routes/[namespaceId]/api/scopes/[scopeId]/members/server.test.ts),
  [area checks](../../packages/kozane/src/routes/[namespaceId]/api/scopes/[scopeId]/areas/server.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Thirteenth-batch validation passed with 144 source checks, 108 Node WASM checks
  and nine native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The fourteenth batch removes `recording?` and `CardSquashActionRecording` from
  card splitting. The helper and service require shared host preparation.
  Portable and HTTP split suites use production enrollment, durable capture and
  materialization verification. They preserve piece layout, inventory numbering,
  pinned width, memberships, glue survival and one creation clock across batches.
  SQL fault probes use piece content rather than supplied IDs and verify the
  intended errors and complete rollback. Custom allocation and clock failure
  checks use the explicit portable action API. A native-host check verifies the
  shared clock, inherited memberships, pinned width and retained manifests.
  Card creation, updates, deletion, placement and CLI recording arguments remain
  open.

  Evidence is in the [portable split suite](../../packages/kozane/src/db/api/card-squash-action.test.ts),
  [split endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/cards/squash/server.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Fourteenth-batch validation passed with 47 source checks, 40 Node WASM checks
  and nine native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The fifteenth batch removes `recording?` and `CardCreationActionRecording` from
  card creation. The helper and service require shared host preparation. Portable
  and HTTP creation checks use production enrollment, durable capture and
  materialization verification. They retain complete replies, storage planning,
  scopes, replay, opaque pin timestamps and local upload completion. Shared rows,
  pins and history roll back together after SQL, local completion, publication
  and commit failures. Custom allocation and clock failure checks use the explicit
  portable action API. Native-host checks cover retained image manifests and
  changed-byte refusal. Local storage, deletion and prototype crash fixtures seed
  cards in an explicit owning transaction through the existing `createInTx`
  boundary, which remains for CL-03. Card updates, deletion, placement and CLI
  recording arguments remain open.

  Evidence is in the [portable creation suite](../../packages/kozane/src/db/api/card-creation-action.test.ts),
  [creation endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/cards/server.test.ts),
  [upload checks](../../packages/kozane/src/lib/server/image-upload.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Fifteenth-batch validation passed with 210 source checks, 39 Node WASM checks,
  ten native-host integration and routing checks and one focused process-death
  check. Type checking, lint and whitespace checks passed. Browser runtime checks
  and full CI remain required by CL-09.

  The sixteenth batch removes `recording?` and `CardUpdateActionRecording` from
  card updates. The helper and service require shared host preparation. Portable
  and HTTP update checks use production enrollment, durable capture and
  materialization verification. They retain complete replies, text-only clocks,
  unchanged-text effects, field-only edits, no-effect roots, inventory refits and
  replay. Shared rows, upload pins and history roll back together after SQL,
  local completion, publication and commit failures. Custom clock failure checks
  use the explicit portable action API. A native-host check verifies pending
  upload completion, retained image manifests, no-effect history and rollback
  after changed-byte refusal. Local upload storage fixtures use the existing
  `updateInTx` boundary in an explicit owning transaction until CL-03 removes that
  boundary. Card deletion, placement and CLI recording arguments remain open.

  Evidence is in the [portable update suite](../../packages/kozane/src/db/api/card-update-action.test.ts),
  [update endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/cards/[cardId]/server.test.ts),
  [upload checks](../../packages/kozane/src/lib/server/image-upload.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Sixteenth-batch validation passed with 142 source checks, 51 Node WASM checks
  and eleven native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The seventeenth batch removes `recording?` and `CardDeletionActionRecording`
  from single-card and batch card deletion. The helper and services require
  shared host preparation. HTTP routes pass their cleanup callbacks directly.
  Portable, HTTP and image-deletion suites use production enrollment, durable
  capture and materialization verification. They retain replies, full-ID replay,
  scope and orphan-glue cleanup, opaque timestamps and local authority. SQL,
  entry, completion, publication and commit failures roll back shared rows and
  history while harmless filesystem retry requests remain safe. Image fixtures
  supply their catalog and physical reader through baseline activation and retain
  baseline protection after the final live reference is deleted. A native-host
  check verifies single and batch roots, queue-publication rollback and retained
  effect-set manifests. Local storage tests still cover physical cleanup without
  retained history through the existing `removeInTx` boundary until CL-03 removes
  that boundary. Card placement and CLI recording arguments remain open.

  Evidence is in the [portable deletion suite](../../packages/kozane/src/db/api/card-deletion-action.test.ts),
  [batch endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/cards/server.test.ts),
  [single-card endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/cards/[cardId]/server.test.ts),
  [image-deletion checks](../../packages/kozane/src/cli/lib/http-card-delete-images.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Seventeenth-batch validation passed with 106 source checks, 27 Node WASM checks
  and eleven native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The eighteenth batch removes `recording?` and `CardPlacementActionRecording`
  from card position updates, layer and partition assignment, stacking and
  namespace moves. The helper and services require shared host preparation.
  Portable and HTTP placement and move suites use production enrollment, durable
  capture and materialization verification. They retain exact historical fields,
  no-effect roots, no-change SQL effects, destination limits and stacks, exact
  blank and padded names, storage release and membership cleanup. SQL fault
  probes verify their intended errors and complete rollback, including later
  batches. Publication and commit refusals preserve shared rows, local authority
  and history. Custom allocation failures use the explicit portable action API.
  A native-host check verifies all five roots, original requests, remapped entity
  bindings, retained coordinates and unchanged timestamps. CLI recording arguments
  and the shared preparation fallback remain open.

  Evidence is in the [portable placement suite](../../packages/kozane/src/db/api/card-placement-action.test.ts),
  [portable move suite](../../packages/kozane/src/db/api/card-namespace-action.test.ts),
  [position endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/cards/server.test.ts),
  [move endpoint checks](../../packages/kozane/src/routes/[namespaceId]/api/cards/move/server.test.ts)
  and [native-host integration checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts).
  Eighteenth-batch validation passed with 186 source checks, 123 Node WASM checks
  and eleven native-host integration and routing checks. Type checking, lint and
  whitespace checks passed. Browser runtime checks and full CI remain required
  by CL-09.

  The nineteenth batch removes `recording?` from CLI layer movement and routes it
  through the shared host-required CLI execution helper. Unbound connections
  refuse before reference reads. Capture-hook errors retain their identity after
  adapter normalization. The portable layer-move suite uses production enrollment,
  durable capture and materialization verification. It preserves reference
  resolution, resolved child inputs, position ordering, owned requests and replay
  after names and defaults change. SQL probes enter with the reorder child and
  verify the intended refusal. SQL, publication and commit failures retain shared
  rows, local attachments and history. Native-host checks cover resolved children,
  edge refusals and admission before reference reads. The fresh-process CLI check
  now includes layer movement. Other CLI recording arguments and the shared
  preparation fallback remain open.

  Evidence is in the [portable layer-move suite](../../packages/kozane/src/cli/lib/layer-move-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Nineteenth-batch validation passed with 25 source checks, 21 Node WASM checks
  and eight native CLI checks, including the fresh-process command check. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twentieth batch removes `recording?` from CLI scope creation, membership
  changes and workspace deletion. Both helpers use the host-required CLI execution
  boundary. The portable scope suite uses production enrollment, durable capture
  and materialization verification. Replay targets use independent enrolled
  baselines. The suite preserves resolved IDs, scope identity, global creation,
  cross-namespace deletion, local attachments, opaque timestamps, name conflicts
  and membership errors. Capture validation failures remain distinct from
  membership errors at entry, child exit and completion. SQL probes run inside
  the owning capture, and commit probes reject the owning transaction. Allocation
  failures use the explicit portable composition API. Native checks cover all
  scope operations and enrollment refusal. The fresh-process CLI check now
  includes scope creation. Other CLI recording arguments and shared preparation
  fallbacks remain open.

  Evidence is in the [portable scope suite](../../packages/kozane/src/cli/lib/scope-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Twentieth-batch validation passed with 55 source checks, 51 Node WASM checks
  and nine native CLI checks, including the fresh-process command check. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twenty-first batch removes `recording?` from CLI warp and inventory
  creation. Both helpers use the host-required CLI execution boundary. The
  portable resource-creation suite uses production enrollment, durable capture
  and materialization verification. It preserves namespace selection, validation
  order, coordinate clamping, optional and blank inventory names, retained rows
  and local authority. Replay uses an independent enrolled destination and keeps
  recorded identities after namespace defaults change. SQL, publication and
  commit failures roll back shared rows and history. Allocation failures and
  interleaved record writes use explicit portable action boundaries. The record
  interleaving check preserves UUIDv7 listing order under a fixed clock. Native
  checks cover original inputs, bound identities, local evidence and enrollment
  refusal. The fresh-process CLI check includes both creation commands. Other
  CLI recording arguments and shared preparation fallbacks remain open.

  Evidence is in the [portable resource-creation suite](../../packages/kozane/src/cli/lib/resource-create-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 44 source checks, 40 Node WASM checks
  and ten native CLI checks, including the fresh-process command check. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twenty-second batch removes `recording?` from CLI warp deletion and
  inventory rename and deletion. These helpers require a host before reference
  resolution. The portable record-management suite uses production enrollment,
  durable capture and materialization verification. It preserves short-reference
  selection, validation order, blank and trimmed names, card release and exact
  shared and local timestamps. Replay uses an independent enrolled destination
  and retains recorded targets after references become ambiguous and namespace
  defaults change. SQL fault probes run at child entry and verify their intended
  refusal. SQL, publication, capture-hook and commit failures preserve shared
  rows, local metadata and history. Native checks cover captured inputs and child
  bindings, enrollment refusal, card release and preservation of unrelated
  inventories. Fresh-process checks cover all three commands. Other CLI recording
  arguments and shared preparation fallbacks remain open.

  Evidence is in the [portable record-management suite](../../packages/kozane/src/cli/lib/record-management-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 51 source checks, 47 Node WASM checks
  and eleven native CLI checks, including the fresh-process command checks. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twenty-third batch removes `recording?` from CLI inventory put and take.
  Both operations require a host before reference resolution. Their portable
  suite uses production enrollment, durable capture and materialization
  verification. It preserves slot displacement, glue cleanup, workspace-wide
  card selection, coordinate clamping, no-op storage, service refusal messages
  and exact shared and local timestamps. Replay uses an independent enrolled
  destination after references become ambiguous and namespace defaults change.
  SQL fault probes run at child entry and verify their intended refusal. SQL,
  publication, capture-hook and commit failures roll back shared rows, local
  metadata and history. Capture-hook errors keep their identity without becoming
  service refusals. Native checks cover displacement, glue cleanup, retained
  timestamps, stored and explicit positions, local evidence and enrollment
  refusal. Fresh-process checks cover put and both forms of take. Other CLI
  recording arguments and shared preparation fallbacks remain open.

  Evidence is in the [portable inventory-transfer suite](../../packages/kozane/src/cli/lib/inventory-transfer-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 53 source checks, 49 Node WASM checks
  and nine native CLI checks, including the fresh-process command check. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twenty-fourth batch removes `recording?` from CLI inventory repair. The
  helper requires a host and records durable roots for both changed and no-op
  repairs. Its portable suite uses production enrollment, durable capture and
  materialization verification. It preserves workspace-wide repair, exact
  timestamps, local authorities, owned routing and context, and an empty binding
  map. Replay uses an independent enrolled destination and the current schema,
  including changed rows after an original no-op. Legacy half placements are
  injected at root entry after enrolling a valid baseline. SQL fault probes
  verify card and glue cleanup refusals. SQL, publication, capture-hook and
  commit failures roll back shared rows, local metadata and history. Native
  checks cover missing-image rollback, successful retry, retained image
  protection, exact timestamps and local metadata. Fresh-process checks cover
  dirty and no-op output, durable roots and empty effects for the no-op. The
  standalone repair consolidation remains for CL-03. Other CLI recording
  arguments and shared preparation fallbacks remain open.

  Evidence is in the [portable inventory-repair suite](../../packages/kozane/src/cli/lib/inventory-repair-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 25 source checks, 21 Node WASM checks
  and eight native CLI checks, including fresh-process command checks. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twenty-fifth batch removes `recording?` from CLI taskspace pruning. The
  helper requires a host and records durable roots for changed and already-absent
  targets. Its portable suite uses production enrollment, durable capture and
  materialization verification. It preserves full historical IDs, workspace-wide
  pruning without namespaces, linked-card cleanup, exact shared timestamps and
  local attachment evidence. Replay uses independent enrolled destinations and
  the current schema, including an already-absent target. Contract checks and
  nested compositions use explicit portable action boundaries with production
  capture. SQL fault probes verify taskspace deletion and card unlinking
  refusals. SQL, publication, capture-hook and commit failures roll back shared
  rows, local edits and history. Native checks verify durable changed and no-op
  roots and host and enrollment refusal. Fresh-process scan checks cover durable
  history, retained directories and local observations, card links and exact
  timestamps, and refusal under unregistered triggers with a successful retry.
  Reattachment and other CLI recording arguments and shared preparation
  fallbacks remain open.

  Evidence is in the [portable taskspace-pruning suite](../../packages/kozane/src/cli/lib/taskspace-prune-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [scan command checks](../../packages/kozane/src/cli/taskspace.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 42 source checks, 38 Node WASM checks
  and eight native CLI checks, including fresh-process scan checks. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twenty-sixth batch removes `recording?` from CLI taskspace reattachment.
  The helper requires a host before shared writes or local completion. Its
  portable suite uses production enrollment, durable capture and materialization
  verification. It preserves exact discovered identities and names, unplaced
  taskspaces, one shared creation clock and owned routing, context and local
  callbacks. Local observations update before history publication in the same
  transaction. Replay uses independent enrolled destinations and the current
  schema while preserving destination local evidence and requiring the recorded
  namespace and clock. Clock-provider failure, epoch zero, contract checks and
  nested compositions use explicit portable action boundaries with production
  capture. SQL fault probes verify insertion refusal. SQL, local completion,
  publication, capture-hook and commit failures roll back shared rows, local
  edits and history. Native checks cover captured identity and clocks, local
  completion exactly once, host and enrollment refusal, atomic local failure
  and a successful retry. Fresh-process scan checks cover durable history,
  exact names, retained files, namespace fallback, marker rewrites and refusal
  under unregistered triggers. Other CLI recording arguments and shared
  preparation fallbacks remain open.

  Evidence is in the [portable taskspace-reattachment suite](../../packages/kozane/src/cli/lib/taskspace-reattach-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [scan command checks](../../packages/kozane/src/cli/taskspace.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 55 source checks, 51 Node WASM checks
  and twelve native CLI checks, including fresh-process scan checks. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twenty-seventh batch removes `recording?` from workspace namespace
  seeding. The helper requires a host. Its portable suite uses production
  enrollment, durable capture and materialization verification. It preserves
  both fixed seed names, ordered creation and default-selection children, the
  three bound entity IDs, retained local evidence and owned inputs. Replay uses
  independent enrolled destinations with the recorded identities. Repeated
  seeding refuses before child entry or changing the existing default. SQL fault
  probes run at the selected child entry and verify creation and default-update
  refusals. SQL, child entry, capture-hook, publication and commit failures roll
  back shared rows and history. Allocation failure and fresh retry use an
  explicit portable action boundary with production capture. Native checks
  verify recorded structure, bindings, local evidence and repeated-seed refusal
  for both names. Startup checks verify enrollment and selected durable history
  for initialization and memory setup, temporary cleanup and unchanged persistent
  database bytes. Fresh-process checks cover initialization and database status.
  The native override check uses a remaining CLI namespace boundary. Other CLI
  recording arguments and shared preparation fallbacks remain open.

  Evidence is in the [portable namespace-seeding suite](../../packages/kozane/src/cli/lib/namespace-seed-action.test.ts),
  [startup checks](../../packages/kozane/src/cli/commands/namespace-seed.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [initialization command check](../../packages/kozane/src/cli/db.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 25 source checks, 21 Node WASM checks
  and eleven native CLI checks, including startup and fresh-process checks. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twenty-eighth batch removes `recording?` from CLI namespace creation and
  default selection. Both operations require a host before writes or reference
  resolution. Their portable suite uses production enrollment, durable capture
  and materialization verification. It preserves three generated creation IDs,
  the existing default, empty-workspace creation, duplicate names, trimming and
  validation, reference resolution, exact shared timestamps and local evidence.
  Replay uses independent enrolled destinations and recorded IDs after defaults
  change, names change and short references become ambiguous. SQL fault probes
  run at child entry and verify namespace, partition and layer refusals.
  SQL, publication, capture-hook and commit failures roll back shared rows,
  local metadata and history. Allocation failures use an explicit portable
  action boundary with production capture. Native checks verify captured inputs,
  bindings, repeated default selection, retained cards and local evidence, and
  host and enrollment refusal. Fresh-process commands verify durable creation
  and default selection, implicit card routing, duplicate names and validation
  messages. The native override check uses the remaining CLI namespace deletion
  boundary. Namespace deletion, other CLI recording arguments and shared
  preparation fallbacks remain open.

  Evidence is in the [portable namespace-action suite](../../packages/kozane/src/cli/lib/namespace-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [namespace command checks](../../packages/kozane/src/cli/api-namespace.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 50 source checks, 46 Node WASM checks
  and nine native CLI checks, including fresh-process namespace checks. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The twenty-ninth batch removes `recording?` from CLI namespace deletion. The
  helper requires a host before reference resolution or local callbacks. Its
  portable suite and filesystem fixtures use production enrollment, durable
  capture and materialization verification. They preserve exact cascades,
  surviving glue, global scopes, unplaced taskspaces, replacement defaults,
  signed 64-bit timestamps and local attachment evidence. The captured bulk case
  removes 2,101 cards. Replay uses independent enrolled destinations with changed
  names, ambiguous references and current survivors. Local callbacks remain
  owned and run before removal and publication without entering shared replay.
  SQL fault probes verify cascade and replacement-default refusals. SQL, local
  work, publication, capture-hook and commit failures roll back shared rows,
  local edits and history. Allocation failures use explicit portable action
  boundaries with production capture. Image baselines retain referenced bytes,
  including archived bytes and images whose last live reference was deleted.
  Queue failures, retries, memory modes and replay preserve the intended files
  and requests. Native checks verify image manifests, surviving cards, local
  attachments, replacement defaults, callback counts and host and enrollment
  refusal. Fresh-process checks cover image retention and final-namespace
  deletion with preserved global scopes. The native override check uses the
  remaining CLI structure boundary. Other CLI recording arguments and shared
  preparation fallbacks remain open.

  Evidence is in the [portable namespace-deletion suite](../../packages/kozane/src/cli/lib/namespace-delete-action.test.ts),
  [filesystem checks](../../packages/kozane/src/cli/lib/namespace-delete-images.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [namespace command checks](../../packages/kozane/src/cli/api-namespace.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 50 source checks, 36 Node WASM checks
  and eight native CLI checks, including fresh-process namespace checks. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The thirtieth batch removes `recording?` from CLI layer creation, rename and
  deletion and partition creation and deletion. The helper requires a host
  before reference resolution or writes. Its portable suite uses production
  enrollment, durable capture and materialization verification. It preserves
  generated identities, name validation and conflicts, exact-name priority,
  short references, default-deletion safeguards, no-op rename, card reassignment
  and stacking, storage, glue, exact timestamps and local attachments. Replay
  uses independent enrolled destinations after defaults and references change.
  SQL fault probes run at child entry and verify the intended refusal. SQL,
  publication, capture-hook and commit failures roll back shared rows, local
  metadata and history. Capture failures keep their identity through duplicate-name
  translation, including SQL-shaped errors at child entry and leave. Native
  checks cover all five operations, recorded inputs and bindings, retained card
  storage and local evidence, and host and enrollment refusal. Fresh-process
  checks cover layer and partition creation and deletion, layer rename, name
  conflicts, default-deletion safeguards and durable layer-deletion history.
  The native override check uses the remaining CLI card-assignment boundary.
  Other CLI recording arguments and shared preparation fallbacks remain open.

  Evidence is in the [portable structure-action suite](../../packages/kozane/src/cli/lib/structure-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [layer command checks](../../packages/kozane/src/cli/layer.e2e.test.ts),
  [partition command check](../../packages/kozane/src/cli/management-more.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 81 source checks, 77 Node WASM checks
  and fourteen native CLI checks, including fresh-process structure checks. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The thirty-first batch removes `recording?` from CLI card layer and partition
  assignment. Both operations require a host before reference reads. Their
  portable suite uses production enrollment, durable capture and materialization
  verification. It preserves card and target resolution, exact-name priority,
  batch ownership, relative stacking, storage, glue, taskspace attachments,
  canvas positions, exact timestamps, no-op capture and owned inputs. Replay
  uses independent enrolled destinations after names, defaults and references
  change. SQL probes run at child entry and verify the intended refusal. SQL,
  publication, capture-hook and commit failures roll back shared rows, local
  metadata and history. Capture validation and SQL-shaped errors at child entry
  and leave retain their identity instead of becoming CLI namespace refusals.
  Native checks verify recorded targets and bindings, batch stacking, retained
  storage and local evidence, no-op history and host and enrollment refusal.
  Fresh-process commands verify durable layer and partition assignment history,
  foreign-namespace refusal messages and no partial batch changes. The native
  override check uses the remaining CLI card-position boundary. Other CLI
  recording arguments and shared preparation fallbacks remain open.

  Evidence is in the [portable card-assignment suite](../../packages/kozane/src/cli/lib/card-assignment-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [layer command checks](../../packages/kozane/src/cli/layer.e2e.test.ts),
  [partition command check](../../packages/kozane/src/cli/management-more.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 53 source checks, 49 Node WASM checks
  and nine native CLI checks, including fresh-process assignment checks. Type
  checking, lint and whitespace checks passed. Browser runtime checks and full CI
  remain required by CL-09.

  The thirty-second batch removes `recording?` from CLI card position and text
  changes. Both helpers require a host before reference reads or local
  completion. Their portable suite uses production enrollment, durable capture
  and materialization verification. It preserves relative movement, bounds,
  untouched axes, concrete recorded positions, edit clocks, normalized no-ops,
  inventory refits, exact timestamps, local evidence and owned inputs. Replay
  uses independent enrolled destinations after references, defaults and card
  state change. Clock failure uses an explicit portable action boundary with
  production capture. Capture validation and SQL-shaped errors retain their
  identity at child entry and leave instead of becoming CLI ownership or
  inventory-full refusals. SQL, local completion, publication, capture-hook and
  commit failures roll back shared rows, upload bookkeeping and history. SQL
  probes run at child entry for card updates and inside local completion for
  upload writes so the intended refusal is reached. Six image-edit completion
  checks move from the creation suite to the production change fixture. Native
  checks verify concrete positions, clocks, durable no-ops, retained local
  evidence, host and enrollment refusal, and image-edit rollback with successful
  retry and retained image history. Fresh-process commands cover coordinates,
  text validation, inventory refit output, normalized timestamps and durable
  move and edit history. The native override check uses the remaining CLI card
  creation boundary. Other CLI recording arguments and shared preparation
  fallbacks remain open.

  Evidence is in the [portable card-change suite](../../packages/kozane/src/cli/lib/card-change-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [move and text command checks](../../packages/kozane/src/cli/card-limits.e2e.test.ts),
  [inventory refit command check](../../packages/kozane/src/cli/inventory.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 54 source checks, 50 Node WASM checks
  and thirteen native CLI checks, including fresh-process move and edit checks.
  Type checking, lint and whitespace checks passed. Browser runtime checks and
  full CI remain required by CL-09.

  The thirty-third batch removes `recording?` from CLI card creation. The helper
  requires a host before reference reads or local completion. Its portable suite
  uses production enrollment, durable capture and materialization verification.
  It preserves defaults, layer-name priority, short IDs, reference-error order,
  global scopes, content validation, clamped positions, stacking, owned inputs,
  exact existing timestamps and retained local evidence. Creation uses UUIDv7
  root, child and card IDs and binds one clock shared by both timestamps.
  Replay uses an independent enrolled destination after defaults, names and
  prefixes change. Allocation and clock refusal checks use the explicit portable
  action boundary with production capture. Capture validation and SQL-shaped
  errors retain their identity at child entry, child leave and root completion.
  SQL, scope-membership, local completion, publication and commit refusals roll
  back shared rows, upload bookkeeping and history. SQL probes run at child
  entry for shared inserts and inside local completion for upload writes.
  Referenced image uploads complete through the host without an extra callback.
  Replay leaves destination upload bookkeeping unchanged. Native checks verify
  resolved targets, generated identities and clocks, retained local evidence,
  host and enrollment refusal, and image completion rollback with fresh retry
  and retained image history. Fresh-process commands cover content limits,
  normalization, coordinates and retained text and image history. The native
  override check uses the remaining CLI batch-creation boundary. Other CLI
  recording arguments and shared preparation fallbacks remain open.

  Evidence is in the [portable creation suite](../../packages/kozane/src/cli/lib/card-create-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [card command checks](../../packages/kozane/src/cli/card-limits.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 61 source checks, 57 Node WASM checks
  and sixteen native CLI checks, including fresh-process card creation checks.
  Type checking, lint and whitespace checks passed. Browser runtime checks and
  full CI remain required by CL-09.

  The thirty-fourth batch removes `recording?` from CLI batch card creation.
  The helper requires a host before reference reads. Its portable suite uses
  production enrollment, durable capture and materialization verification.
  It preserves resolved default and explicit targets, scope membership, batch
  content validation, inventory overflow refusal, `Squash N` naming, occupied
  canvas layout, bounds, stacking, slots, owned inputs, exact existing timestamps
  and retained local evidence. Generated bindings retain the inventory and card
  IDs in input order and one clock shared by every card. A 300-card check covers
  insert chunks. Replay uses independent enrolled destinations under reversed
  reads and after defaults and layer names change. Nested replay and caught
  child rollback use explicit portable compositions with production capture.
  Registry and contract checks retain existing version and schema gates.
  Allocation and clock refusal checks use the explicit portable action boundary.
  Capture validation and SQL-shaped errors retain their identity at child entry,
  child leave and root completion. SQL, scope-membership, publication and commit
  refusals roll back shared rows and history. SQL probes run at child entry so
  the intended inserts fail. The host completes referenced image uploads before
  publication. Publication and commit refusals also roll back upload completion,
  and replay leaves destination bookkeeping unchanged. Native checks verify
  resolved targets, layout, scope membership, generated IDs, one clock, retained
  local evidence, host and enrollment refusal, and image history after deletion.
  Fresh-process commands cover content limits, layout, standard input and durable
  batch history. The native override check uses the remaining CLI deletion
  boundary. Other CLI recording arguments and shared preparation fallbacks
  remain open.

  Evidence is in the [portable batch suite](../../packages/kozane/src/cli/lib/card-batch-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [batch command checks](../../packages/kozane/src/cli/card-limits.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 60 source checks, 56 Node WASM checks
  and twelve native CLI checks, including fresh-process batch commands.
  Type checking, lint and whitespace checks passed. Browser runtime checks and
  full CI remain required by CL-09.

  The thirty-fifth batch removes `recording?` from CLI card deletion. The helper
  requires a host before reference reads or local callbacks. Its portable suite
  and filesystem image fixtures use production enrollment, durable capture and
  materialization verification. Deletion preserves caller order, reference
  checks, duplicate and namespace refusals, the 2,000-card limit, scope and glue
  cleanup, retained inventory, exact timestamps and local evidence. The two
  service-limit checks allow 30 seconds for baseline preparation and capture.
  Roots and children use UUIDv7 IDs without entity or clock bindings. Replay
  uses independent enrolled destinations after ambiguous prefixes, changed
  defaults and reversed reads, and leaves local bookkeeping unchanged.
  Allocation refusal checks use the explicit portable action boundary with
  production capture. Capture and local callback validation and SQL-shaped
  errors retain their identity after adapter normalization instead of becoming
  namespace refusals. SQL probes run at child entry so the intended card,
  scope-membership and glue writes fail. SQL, local callback, publication and
  commit refusals roll back shared rows, local SQL and history. Callback order
  remains capture before removal and completion before publication.
  Image fixtures verify shared references, archived bytes, retained manifests,
  memory mode, queue failure, SQL, publication and commit rollback, safe retry,
  and replay with unchanged destination upload rows, bytes and requests.
  Production baselines protect bytes after the last live reference is removed,
  so cleanup requests remain pending while history retains the image. Native
  checks verify ordered removal, cleanup, retained rows and timestamps, local
  callback rollback, host and enrollment refusal, and retained image history.
  A fresh-process image creation and deletion check preserves protected bytes.
  The native override check uses the remaining CLI namespace-move boundary.
  Other CLI recording arguments and shared preparation fallbacks remain open.

  Evidence is in the [portable deletion suite](../../packages/kozane/src/cli/lib/card-delete-action.test.ts),
  [image deletion fixtures](../../packages/kozane/src/cli/lib/card-delete-images.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [image command check](../../packages/kozane/src/cli/card-limits.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 50 source checks, 37 Node WASM checks
  and eight native CLI checks, including the fresh-process image command check.
  Type checking, lint and whitespace checks passed. Browser runtime checks and
  full CI remain required by CL-09.

  The thirty-sixth batch removes `recording?` from CLI card namespace moves.
  The helper requires a host before card or destination reference reads. Its
  portable suite uses production enrollment, durable capture and materialization
  verification. It preserves full-ID resolution, exact historical partition and
  layer names, destination stacking, inventory release, glue cleanup, taskspace
  link rules, scope membership, coordinates, exact timestamps and local evidence.
  Contracts 1–7 retain their legacy allocation paths. Contract 8 retains names
  and destination IDs in allocation paths, including replay that skips matching
  names, reverses reads or refuses unbound names and destinations. Serialized
  compositions use explicit portable actions with production capture. Replay
  uses independent enrolled destinations after defaults and prefixes change and
  compares local state against each destination's own baseline. Roots and new
  entities use UUIDv7 IDs without clock bindings. Capture validation and
  SQL-shaped errors retain their identity at child entry, child leave and root
  completion instead of becoming CLI source-namespace refusals. SQL probes run
  at child entry so the intended partition, layer and card writes fail. SQL,
  publication, capture-hook and commit failures roll back shared rows and
  history before fresh retries. Allocation refusal uses the explicit portable
  action boundary with production capture. Native checks verify exact names,
  storage release, scope and glue handling, retained coordinates, timestamps and
  local metadata, atomic service refusals, and host and enrollment refusal.
  Fresh-process commands retain distinct destination structure, recorded full
  IDs, bound allocations and durable history. The native override check uses the
  remaining CLI glue boundary. Other CLI recording arguments and shared
  preparation fallbacks remain open.

  Evidence is in the [portable namespace-move suite](../../packages/kozane/src/cli/lib/card-namespace-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [namespace command check](../../packages/kozane/src/cli/management-more.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 55 source checks, 51 Node WASM checks
  and nine native CLI checks, including the fresh-process namespace command.
  Type checking, lint and whitespace checks passed. Browser runtime checks and
  full CI remain required by CL-09.

  The thirty-seventh batch removes `recording?` from CLI glue and unglue. Both
  helpers require a host before reference reads. Their portable suite uses
  production enrollment, durable capture and materialization verification.
  It preserves replacement and additive membership, index order, deduplication,
  orphan cleanup, pinned widths, bounds, concrete list positions, exact
  timestamps, local attachments, owned inputs and durable no-op unglue.
  Independent enrolled destinations replay recorded membership and positions
  after groups, coordinates, defaults and prefixes change. Allocation refusal
  checks use explicit portable compositions with production capture. Capture
  validation and SQL-shaped errors retain their identity at child entry, child
  leave and root completion instead of becoming CLI namespace or stored-card
  refusals. Alignment checks target the second child after glue has changed.
  SQL probes run at the relevant child entry. SQL, publication and commit
  refusals roll back shared rows, local evidence and history before fresh
  retries. The alignment timing probe installs a temporary trigger at glue
  child entry and removes it before production capture validates child leave.
  The shared fixture exposes a callback before leave for this cleanup and still
  runs the production hooks. The 2,000-card check seeds groups before baseline
  preparation, retains exact timestamps and allows 60 seconds for capture,
  bounded aligned writes and materialization verification. Native checks verify
  additive alignment, individual unglue, group removal, durable no-ops, timestamps,
  local evidence, service refusals and host and enrollment refusal. Fresh-process
  commands cover short IDs, alignment, additive merging, refusal messages,
  concrete recorded positions and durable history. The native override check
  uses the shared CLI preparation and execution boundary. Shared preparation
  and legacy JSON replacement recording arguments and fallbacks remain open.

  Evidence is in the [portable glue suite](../../packages/kozane/src/cli/lib/card-glue-action.test.ts),
  [production capture fixture](../../packages/kozane/src/test-utils/service-action-capture.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [glue command checks](../../packages/kozane/src/cli/card-glue.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 77 source checks, 73 Node WASM checks
  and thirteen native CLI checks, including fresh-process glue commands.
  Type checking, lint and whitespace checks passed. Browser runtime checks and
  full CI remain required by CL-09.

  The thirty-eighth batch consolidates shared resource preparation in
  `prepareHostedServiceAction`. It removes `prepareServiceAction`,
  `ServiceActionRecording`, the optional recording argument, caller-supplied
  capture routing and the unbound execution fallback. The single entry point
  owns inputs, context and local callbacks before yielding and resolves the host
  when the prepared operation executes. A host installed after preparation can
  own that action. Missing hosts refuse execution before shared writes or local
  callbacks. Root IDs and binding providers stay fresh. Contract selection stays
  at version 3 for shared resources, version 7 for exact taskspace creation and
  version 8 for card namespace moves. Local callbacks run in the owning
  transaction through the host. Hook and local callback errors retain their
  identity after adapter normalization, and handler name conflicts retain their
  domain errors. The layer action suite checks preparation directly across all
  three contracts with production enrollment, durable capture and materialization
  verification. It covers unbound refusal, late host installation, owned inputs
  and callbacks, ignored removed recording options and rollback of shared rows,
  local SQL and history after completion refusal. Existing layer checks retain
  replay, domain conflict, capture-error and SQL, publication and commit coverage.
  Native service checks use the single entry point and verify managed service
  families, local completion, image manifests, clock ordering, cached server
  connections, late host installation, enrollment refusal and retained filesystem
  evidence. Shared CLI preparation and legacy JSON replacement arguments and
  fallbacks remain open.

  Evidence is in [shared service preparation](../../packages/kozane/src/db/service-actions.ts),
  the [portable layer and preparation suite](../../packages/kozane/src/db/api/layer-action.test.ts),
  [native service checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 78 source checks, 74 Node WASM checks
  and twenty-nine native service checks. Type checking, lint and whitespace
  checks passed. Browser runtime checks and full CI remain required by CL-09.

  The thirty-ninth batch consolidates shared CLI execution in
  `runHostedCliAction`. It removes `runCliAction`, its unbound execution fallback
  and the unused fallback persistence retained with prepared runtimes. The host
  is resolved at execution time and owns capture and completion. Missing hosts,
  copied runtimes and explicit recording overrides refuse execution before the
  action callback. Capture errors retain their identity after adapter
  normalization. Preparation for contracts 4, 5, 6 and 8 accepts no recording
  argument. Contract 6 takes local completion as its second argument, and the
  reattachment wrapper uses that signature. Prepared roots retain fresh UUIDv7
  IDs, fresh providers and owned context. The reattachment suite checks shared
  execution across contracts 3, 4, 5, 6 and 8 with production enrollment, durable
  capture and materialization verification. It covers unbound refusal, late host
  installation, copied-runtime refusal, owned completion, rollback of local SQL
  after SQL-shaped completion errors and replay without local callbacks. The
  legacy JSON suite retains its existing compatibility checks. Native checks
  verify mixed contract roots, image handoff, local completion and rollback,
  enrollment and override refusal, managed imports, the legacy replacement guard
  and fresh-process startup. The routing audit no longer accepts `runCliAction`
  as a captured application boundary. Version 3 preparation and the legacy JSON
  helper still retain their recording arguments until that helper is removed.

  Evidence is in [shared CLI preparation and execution](../../packages/kozane/src/cli/lib/reference-action.ts),
  the [portable reattachment and execution suite](../../packages/kozane/src/cli/lib/taskspace-reattach-action.test.ts),
  [legacy JSON checks](../../packages/kozane/src/cli/lib/db-json/import-action.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [native import checks](../../packages/kozane/src/cli/enrolled-import.e2e.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation for this batch passed with 87 source checks, 83 Node WASM checks
  and sixteen native CLI and import checks. Type checking, lint and whitespace
  checks passed. Browser runtime checks and full CI remain required by CL-09.

  The fortieth batch removes the application legacy JSON replacement helper and
  completes CL-02. It removes `CliActionRecording`, the last version 3 recording
  argument, caller-supplied CLI IDs and providers, prepared capture hooks and the
  remaining override flag. Contracts 3 and 6 take trusted local completion as
  their second argument. Updated creation, edit, deletion, namespace deletion
  and replay checks use that signature. Prepared runtimes retain fresh UUIDv7
  IDs, fresh providers and private completion ownership. The routing audit has
  no exception for a legacy application import path.

  The existing portable import suite now uses production enrollment, durable
  capture and materialization verification. It covers shared-only import and
  replay, destination-local preservation, zero and negative timestamps, owned
  shared input and path permissions, empty and repeated imports, ignored large
  local batches, capture-error identity and rollback with fresh retry. Clock
  refusal uses an explicit portable action boundary with production capture.
  Format-conversion setup stays under `test-utils`, invokes the public core
  import action and loads parsed local fixture rows in the same fixture
  transaction. It refuses managed file connections and enrolled databases. Its
  tests retain supported-format conversion, portable local catalogs, destination
  authority and one commit revision. This removes that production helper as a
  CL-03 dependency. Other CL-03 work remains open.

  Native checks verify managed import staging, image handoff, repair, rollback,
  preserved local rows, ignored removed recording fields, enrollment refusal,
  copied-runtime refusal, version 3 callback ownership and CLI and server startup.
  No managed `recording?` arguments or uncaptured execution fallbacks remain.
  The fixed capture inventory, migrations and compatibility corpus are unchanged.
  Evidence is in [CLI preparation](../../packages/kozane/src/cli/lib/reference-action.ts),
  [managed imports](../../packages/kozane/src/cli/lib/db-json/managed-import.ts),
  the [portable import suite](../../packages/kozane/src/cli/lib/db-json/import-action.test.ts),
  [conversion fixture setup](../../packages/kozane/src/test-utils/db-json-conversion.ts),
  [conversion checks](../../packages/kozane/src/cli/lib/db-json.test.ts),
  [native import checks](../../packages/kozane/src/cli/enrolled-import.e2e.test.ts),
  [native CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts),
  [native service checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts)
  and [routing audit](../../packages/kozane/src/action-production-routing.test.ts).
  Validation passed with 138 source checks, 87 Node WASM checks and twenty-nine
  native CLI, import and server checks. Type checking, lint and whitespace
  checks passed. Full CI remains required by CL-09 and will be run by the user
  after cleanup implementation is complete.

- [x] CL-03 Clean up write entry points and duplicate implementations. Replace
      production `composeWrite` usage and remove exported `*InTx` bypasses while
      preserving transaction ownership and atomic host bookkeeping. Remove the legacy
      local JSON replacement helper. Merge standalone inventory repair into captured
      production repair. Verify shared replacement, image handoff and requested repair
      remain atomic. Record removed published APIs as an `@kozane/core` breaking change
      in release notes. List affected exports and give migration guidance to the
      supported action boundary while preserving caller-owned transaction needs.
      The application legacy JSON replacement helper is removed by the final CL-02
      batch above. The CL-03 batches below remove `composeWrite` and the legacy
      image deletion wrapper. The standalone Node inventory repair runner is also
      removed. Namespace, layer, partition, scope, warp, inventory, glue, taskspace
      and card batch transaction handlers are internal. Eight card operation
      transaction exports are removed. Card creation and editing transaction
      exports are also removed, completing published service `*InTx` cleanup.
      Record-level inventory repair writers are removed from both public
      namespaces. Four scope membership transaction exports are also removed.
      Structural cascade, reordering and composite reassignment transaction
      exports are also removed. All remaining shared record transaction writers
      are internal. Read-only stacking and local attachment transaction helpers
      remain public. Breaking release notes and migration guidance cover all
      removed APIs. Final full CI remains under CL-09.

  The first batch removes `composeWrite` from the public core database entry.
  Image collection and deletion retries use explicit local `withTx` boundaries
  with their existing writer locks. The legacy deletion wrapper also uses that
  boundary until its remaining test callers are migrated. Shared service
  composition checks now use registered version 8 children with production
  enrollment, durable capture and materialization verification. Commit-revision
  checks preserve one outer commit for several children and unchanged revisions
  after failed compositions.

  The [breaking-change release note](../../.changeset/remove-compose-write.md) and
  [migration guide](../actions/core-write-boundaries.md) list the removed export and explain
  captured compositions, caller-owned recording sessions and local transactions.
  Packed consumers check both runtime and declaration removal while retaining
  native and WASM adapter transaction checks. Evidence is in the
  [composition fixture](../../packages/kozane/src/test-utils/service-action-capture.ts),
  [card checks](../../packages/kozane/src/services/cards.test.ts),
  [batch checks](../../packages/kozane/src/services/card-batch.test.ts),
  [glue checks](../../packages/kozane/src/services/glues.test.ts),
  [commit revision checks](../../packages/kozane/src/db/internal/commit-revision.test.ts)
  and [image maintenance checks](../../packages/kozane/src/lib/server/image-assets.test.ts).

  Validation passed with 227 source checks across twelve suites and 67 focused
  Node WASM checks across five suites. Source checks include native image process
  interruption, recovery, cleanup contention and retained-manifest protection.
  Packed core runtime, declarations, native and WASM consumers, browser exports
  and the unchanged compatibility corpus passed. The corpus retained both same-ID
  view outcomes and all 336 earlier-ID envelope outcomes. Type checking, lint,
  formatting and all 375 local documentation links and anchors passed. Migrations,
  corpus cohorts and fixed capture inventories are unchanged. CL-03 remains open
  for the other removals. Browser runtime checks and full CI remain required by
  CL-09 after cleanup implementation is complete.

  The second batch removes the unused `withImageDeletion` callback wrapper from
  shipping server code. Managed card and namespace deletion keep their captured
  host boundary, owned reference capture, queue publication and post-commit
  cleanup. Low-level filesystem fault checks now use the production deletion
  phases through an isolated fixture under `test-utils`. That fixture refuses
  bound hosts, managed file bindings, enrollment, recorded history and recovery
  authority before invoking its callback. It rechecks admission before queue
  publication and commit. It is not part of the CLI output.

  [Fixture admission checks](../../packages/kozane/src/lib/server/image-deletion-fixture.test.ts)
  verify unchanged SQL and files after refusal and rollback after a host appears
  during a fixture callback. The existing image asset, cleanup, retention and
  process-interruption checks retain their physical byte and identity checks.
  The [release note](../../.changeset/remove-legacy-image-deletion.md) records the
  server cleanup. Fixed capture inventories, migrations and compatibility corpus
  cohorts remain unchanged.

  Validation passed with 132 source checks across seven suites and 34 focused
  Node WASM checks across two suites. An additional native selection passed all
  ten [deletion interruption boundaries](../../packages/kozane/src/lib/server/image-crash.test.ts)
  and one [captured host deletion case](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts),
  leaving 105 other tests outside that selection. The
  [CLI namespace image suite](../../packages/kozane/src/cli/lib/namespace-delete-images.test.ts)
  retains captured cascades, queue failure, replay and memory-mode coverage.
  Type checking, lint and CLI compilation passed. CLI output excludes both the
  fixture and the removed wrapper. Formatting and all 333 local documentation
  links and anchors passed. Exported transaction bypasses and standalone repair
  consolidation remain open under CL-03. Browser runtime checks and full CI remain
  required by CL-09 after cleanup implementation is complete.

  The third batch removes `inventories.repair` and `inventories.repairInTx` from
  `@kozane/core/services` and removes their application aliases. The registered
  `system.repair` handler calls the shared repair kernel directly. Action and
  kernel admission remain in place. Action admission runs before input validation,
  and the kernel checks ownership even for no-effect repairs. Failures still latch.

  The repair algorithm, recorded envelope, registry versions and timestamp behavior
  are unchanged.

  [Enrollment checks](../../packages/kozane/src/db/api/action-workspace-enrollment.test.ts)
  now exercise the internal requested-repair handler for captured, nested,
  uncaptured, transition-blocked and historical-schema calls. The
  [managed import suite](../../packages/kozane/src/cli/enrolled-import.e2e.test.ts)
  injects repair failure at the action handler and keeps staging, shared rows,
  image ownership and history rollback checks. The
  [release note](../../.changeset/remove-inventory-repair-services.md) and
  [migration guide](../actions/core-write-boundaries.md#request-inventory-repair-through-an-action)
  list both removed exports and retain caller-owned recording sessions. Packed
  runtime and declaration checks refuse both methods.

  Validation passed with 275 source checks across six suites and 216 Node WASM
  checks across three repair and enrollment suites. Native source checks include
  managed import rollback, supplied and discovered image ownership, and
  caller-owned recording sessions. Packed core runtime, declarations, native and
  WASM consumers, browser exports and the unchanged compatibility corpus passed.
  Both same-ID view outcomes and all 336 earlier-ID envelope outcomes passed.
  Type checking, lint, CLI compilation and Node/core integration checks passed.
  Formatting and all 321 local documentation links and anchors passed. Migrations,
  registry versions, corpus cohorts and fixed capture inventories are unchanged.
  The standalone Node repair runner and remaining record-level and service
  transaction exports still require consolidation. CL-03 stays open. Browser
  runtime checks and full CI remain required by CL-09 after cleanup implementation.

  The fourth batch removes the standalone Node repair runner and its
  caller-owned-session variant from shipping CLI code. The enrolled CLI remains
  the managed repair entry. Portable hosts dispatch the same `system.repair`
  envelope through the public action API. There is no second application repair
  runner that accepts a capture factory, schema and bindings from its caller.

  Existing image and repair checks use a
  [generic recording fixture](../../packages/kozane/src/test-utils/record-image-action.ts)
  that accepts complete action options and delegates to public recording sessions
  and the production image boundary. It defines no repair contract, registry or
  binding policy. Schema, identity and recording-mode admission come from the
  supported boundaries. Caller-owned sessions keep one outer writer, failed-root
  savepoints and atomic local bookkeeping. The
  [repair fault suite](../../packages/kozane/src/cli/lib/action-repair.test.ts),
  [canonical image suite](../../packages/kozane/src/cli/lib/action-history-image-capture.test.ts)
  and all six
  [repair interruption boundaries](../../packages/kozane/src/lib/server/image-crash-repair.test.ts)
  keep their existing cases and physical image checks. Prototype capture in the
  fault and crash fixtures remains tracked under CL-04. The
  [release note](../../.changeset/consolidate-node-inventory-repair.md) and
  [migration guide](../actions/core-write-boundaries.md#request-inventory-repair-through-an-action)
  describe the removed runners and supported replacements.

  Validation passed with 65 source checks across the repair fault, canonical
  image and managed CLI repair suites. A native selection passed all six repair
  interruption boundaries, leaving 55 unrelated cases outside that selection.
  An additional 36 Node WASM checks passed across managed repair and portable
  image capture. Type checking, lint, CLI compilation and Node/core integration
  checks passed. CLI output excludes the removed runner and test orchestration.
  Formatting and all 407 local documentation links and anchors passed. Core
  exports, migrations, registry versions, corpus cohorts and fixed gate inventories
  are unchanged. CL-03 stays open for remaining record-level and service
  transaction exports. Browser runtime checks and full CI remain required by
  CL-09 after cleanup implementation.

  The fifth batch removes eleven `*InTx` service exports across namespaces,
  layers and partitions, along with their application aliases. The registered
  handlers move to private modules without changing their bodies. Public DB-level
  methods keep their existing signatures and use those handlers internally.
  Namespace readers and input types remain public. No private package subpath
  exposes the removed handlers.

  Low-level frame, allocation, nested-failure and enrollment checks exercise
  those internal handlers directly. The
  [caller-owned boundary suite](../../packages/kozane/src/db/api/service-boundaries.test.ts)
  now records complete registered roots through production enrollment and capture.
  It checks rollback of renames, creations and area removal, including history
  and materialization. A successful session records two roots and exact local
  bookkeeping under one adapter writer. The
  [release note](../../.changeset/remove-structure-service-transactions.md) and
  [migration guide](../actions/core-write-boundaries.md#replace-transaction-bound-service-calls)
  list each removed export and preserve caller-owned composition and session
  needs. Packed runtime and declaration checks require the removals, retained
  DB-level methods and blocked private subpaths.

  Validation passed with 617 source checks across ten suites and the same 617
  Node WASM checks. All 25 contract-inventory checks passed separately. A native
  host selection passed the namespace and layer case and the partition
  reassignment case, leaving 53 unrelated cases outside that selection.
  Function comparison confirmed unchanged declarations and bodies for all eleven
  moved handlers and thirteen retained public methods. Packed runtime,
  declarations, native and WASM consumers, browser exports and the unchanged
  compatibility corpus passed. The corpus retains both same-ID view outcomes
  and all 336 earlier-ID envelope outcomes. Type checking, lint, CLI compilation
  and Node/core integration checks passed. Formatting and all 347 local
  documentation links and anchors passed. Migrations, registry versions, corpus
  cohorts and fixed gate inventories are unchanged. CL-03 stays open for other
  service families and transaction-bound record exports. Browser runtime checks
  and full CI remain required by CL-09 after cleanup implementation.

  The sixth batch removes nineteen `*InTx` service exports across scopes,
  warps, inventories and glues, along with their application aliases. Registered
  handlers and private geometry helpers move into internal modules. All nineteen
  handler bodies, five helper bodies and nineteen retained public DB-level
  methods are unchanged. Service input types remain public. CLI glue and inventory
  transfer result types now derive from the retained service methods.

  Existing allocation, capture, nested-failure and enrollment checks keep
  exercising the internal handlers. Portable action suites retain configured
  geometry, scope lifecycle and membership, inventory displacement, glue cleanup,
  no-op capture and publication rollback coverage. Caller-owned session checks
  retain shared and local atomicity. The
  [release note](../../.changeset/remove-resource-service-transactions.md) and
  [migration guide](../actions/core-write-boundaries.md#replace-transaction-bound-service-calls)
  list each removed export and its action replacement. Packed runtime and
  declaration checks require export removal, retained methods and input types,
  and blocked internal package subpaths.

  Validation passed with 739 source checks across twelve suites and the same
  739 Node WASM checks. All 25 contract-inventory checks passed separately. A
  native host selection passed scope, warp, inventory and glue capture, leaving
  51 unrelated cases outside that selection. Function comparison confirmed
  unchanged declarations and bodies for all nineteen handlers, five helpers and
  nineteen retained public methods. Packed runtime, declarations, native and
  WASM consumers, browser exports and the unchanged compatibility corpus passed.
  Both same-ID view outcomes and all 336 earlier-ID envelope outcomes passed.
  Type checking, lint, CLI compilation and Node/core integration checks passed.
  Formatting and all 349 local documentation links and anchors passed. Migrations,
  registry versions, corpus cohorts and fixed gate inventories are unchanged.
  CL-03 stays open for card, card batch, taskspace and record transaction exports.
  Browser runtime checks and full CI remain required by CL-09 after cleanup
  implementation.

  The seventh batch removes six taskspace `*InTx` service exports and
  `cardBatch.createInTx`. Application taskspace creation, rename and removal
  transaction aliases and the application batch writer are also removed.
  Registered handlers move to internal modules. All seven handlers, three
  private helpers and six retained DB-level taskspace methods have unchanged
  declarations and bodies. Four taskspace input types and the card batch input
  type remain public. The `cardBatch` namespace retains types and no runtime
  writer.

  The [caller-owned session suite](../../packages/kozane/src/db/api/service-boundaries.test.ts)
  now rolls back and retries exact taskspace creation, card batch creation, label
  changes, shared removal and exact local attachment bookkeeping together. It
  checks complete history and materialization, one outer writer per attempt and
  retained local evidence after shared removal. Packed native and WASM consumers
  record taskspace lifecycle roots through the public session API and retain a
  created taskspace across a failed root's savepoint. The
  [release note](../../.changeset/remove-taskspace-batch-transactions.md) and
  [migration guide](../actions/core-write-boundaries.md#replace-transaction-bound-service-calls)
  list the removed methods and supported action replacements. Runtime and
  declaration checks require export removal, retained input types and blocked
  internal package subpaths.

  Validation passed with 521 source checks across nine suites and the same 521
  Node WASM checks. All 25 contract-inventory checks passed separately. Seven
  native checks across two suites passed batch creation, upload handoff, exact
  creation, HTTP label writes, pruning, reattachment and rollback, leaving 121
  unrelated cases outside that selection. Function comparison confirmed unchanged
  declarations and bodies for all seven handlers, three helpers and six retained
  taskspace methods. Packed runtime, declarations, native and WASM consumers,
  browser exports and the unchanged compatibility corpus passed. Both same-ID
  view outcomes and all 336 earlier-ID envelope outcomes passed. Type checking,
  lint, CLI compilation and Node/core integration checks passed. Formatting and
  all 352 local documentation links and anchors passed. Migrations, registry
  versions, corpus cohorts and fixed gate inventories are unchanged. CL-03 stays
  open for card service and record transaction exports. Browser runtime checks
  and full CI remain required by CL-09 after cleanup implementation.

  The eighth batch removes eight card placement, move, deletion and squash
  `*InTx` service exports and their application aliases. Registered handlers move
  to [an internal module](../../packages/core/src/services/internal/cards.ts).
  All eight handler bodies and the thirteen functions retained in the original
  module are unchanged. The ten DB-level card methods and ten card input types
  remain public. `cards.createInTx` and `cards.updateInTx` stay open for the
  remaining fixture and upload-completion migration.

  Low-level frame and capture checks call the internal handlers. Image asset,
  retention and process-interruption fixtures call internal deletion explicitly.
  Managed deletion keeps captured references, local queue publication, retained
  manifests and cleanup after commit. Creation and editing keep their upload
  completion. The
  [caller-owned boundary suite](../../packages/kozane/src/db/api/service-boundaries.test.ts)
  now rolls back and retries placement, deletion and exact local bookkeeping in
  one outer recording session. The
  [release note](../../.changeset/remove-card-operation-transactions.md) and
  [migration guide](../actions/core-write-boundaries.md#replace-transaction-bound-service-calls)
  list each removed export and its recorded replacement. Runtime and declaration
  checks require the removals, retained methods and types, and blocked internal
  package subpaths.

  Validation passed with 467 source checks across eleven suites and 412 Node
  WASM checks across eight suites. All 25 contract-inventory checks passed
  separately. Ten native checks across two suites passed five captured-image
  interruption boundaries, two atomic card handoff boundaries and three managed
  card flows, leaving 106 unrelated cases outside that selection. Function
  comparison confirmed unchanged declarations and bodies for all eight moved
  handlers and thirteen retained functions. Packed runtime, declarations, native
  and WASM consumers, browser exports and the unchanged compatibility corpus
  passed. Both same-ID view outcomes and all 336 earlier-ID envelope outcomes
  passed. Type checking, lint, CLI compilation and Node/core integration checks
  passed. Formatting and all 356 local documentation links and anchors passed.
  Migrations, registry versions, corpus cohorts and fixed gate inventories are
  unchanged. CL-03 stays open for card creation and editing transaction exports
  and transaction-bound record exports. Browser runtime checks and full CI remain
  required by CL-09 after cleanup implementation.

  The ninth batch removes `cards.createInTx` and `cards.updateInTx` and their
  application wrappers. Creation, editing and the prepared-input helper move to
  the internal card module. All thirteen affected function signatures and bodies
  are unchanged. The prepared-input helper is exported only inside that module
  so the public DB-level creation method retains input copying before dispatch.
  The ten card DB-level methods and ten card input types remain public. Every
  published service `*InTx` export is now removed.

  Managed creation and editing keep upload completion in their captured owning
  transaction. The [raw card fixture](../../packages/kozane/src/test-utils/card-fixture.ts)
  now uses internal handlers and explicit upload completion. It shares
  [admission checks](../../packages/kozane/src/test-utils/unrecorded-fixture.ts)
  with the isolated deletion fixture. It refuses managed bindings, enrollment,
  canonical history and recovery authority before mutation and rechecks authority
  before and after completion. The
  [fixture admission suite](../../packages/kozane/src/lib/server/card-fixture-admission.test.ts)
  checks early refusal and rollback after a host appears during a handler or
  upload completion. Captured prototype image checks call completion explicitly
  in the owning transaction. Native raw card interruption uses the checked
  fixture within its caller-owned transaction.

  The [caller-owned session suite](../../packages/kozane/src/db/api/service-boundaries.test.ts)
  now includes creation and editing beside placement, deletion and exact local
  bookkeeping through rollback and retry. Packed consumers replace removed card
  transaction calls with public recording-session roots. Node integration checks
  preserve public DB-level admission before validation on historical, unenrolled
  and enrolled adapters. The
  [release note](../../.changeset/remove-card-creation-editing-transactions.md) and
  [migration guide](../actions/core-write-boundaries.md#replace-transaction-bound-service-calls)
  list the removed methods and supported replacements. Package checks require no
  published service namespace to expose `*InTx` functions.

  Validation passed with 574 source checks across sixteen suites and 437 Node
  WASM checks across ten suites. Both fixture admission suites are included in
  the local Node WASM selection. All 25 contract-inventory checks passed
  separately. Twenty-two native checks across three suites passed raw and
  managed image handoff, captured image ownership, durable deletion recovery and
  managed card writes, leaving 100 unrelated cases outside that selection.
  Function comparison confirmed unchanged card signatures and bodies, with the
  prepared-input helper exported only inside the private module. Packed runtime,
  declarations, native and WASM consumers, browser exports and the unchanged
  compatibility corpus passed. Both same-ID view outcomes and all 336 earlier-ID
  envelope outcomes passed. Type checking, lint, CLI compilation and Node/core
  integration checks passed. CLI output excludes raw card, admission and deletion
  fixtures. Formatting and all 362 local documentation links and anchors passed.
  Migrations, registry versions, corpus cohorts and fixed gate inventories are
  unchanged. CL-03 stays open for record-level transaction exports. Browser
  runtime checks and full CI remain required by CL-09 after cleanup implementation.

  The tenth batch removes `repairInventories` and `repairInventoriesInTx`
  from both `records.inventory` and `records.inventoryRepair` and their
  application aliases. The unused DB-level wrapper is removed. The requested
  `system.repair` action calls the same guarded private kernel. Function
  comparison confirms unchanged repair and conflict-reader signatures and
  bodies, including inventory batching and timestamp preservation.

  Both namespaces retain `findInventoryConflicts`, `InventoryConflicts`
  and `InventoryRepair`. Packed consumers check all four qualified removals,
  retained reader and type signatures, and refusal of the private package path.
  Node integration checks verify both application aliases. Raw algorithm checks
  and consistent seed setup use the private kernel in an explicit fixture
  transaction. Managed repair, import and caller-owned recording sessions keep
  the public action boundary. The
  [release note](../../.changeset/remove-record-inventory-repair-writers.md) and
  [migration guide](../actions/core-write-boundaries.md#request-inventory-repair-through-an-action)
  name the removed exports and supported replacements.

  Inventory repair benchmark scripts now measure the private kernel in an
  adapter transaction and label new output with that measurement scope.
  Historical performance reports and raw results are unchanged. These script
  changes establish no new performance claim.

  Validation passed with 312 source checks across eight suites and 271 Node
  WASM checks across five suites. Nineteen native interruption checks passed
  the six requested-repair boundaries, eleven staged-import boundaries and
  two initial-repair boundaries. Sixty-two unrelated cases were outside that
  additional import and crash selection. Packed runtime, declarations, native
  and WASM consumers, browser exports and the unchanged compatibility corpus
  passed. Both same-ID view outcomes and all 336 earlier-ID envelope outcomes
  passed. Type checking, lint, CLI compilation and Node/core integration passed.
  Both benchmark scripts passed a one-sample smoke run with their existing
  workloads and result assertions. Formatting passed for all 1,889 files and
  all 350 local documentation links and anchors passed. Migrations, registry
  versions, corpus cohorts and fixed gate inventories are unchanged. CL-03 stays
  open for other record-level transaction exports. Browser runtime checks and
  full CI remain required by CL-09 after cleanup implementation.

  The eleventh batch removes `addScopeRelInTx`, `addScopeRelsInTx`,
  `addScopeMembersInTx` and `removeScopeMembersFromNamespaceInTx` from
  `records.scopeRel` and their application aliases. All ten membership write
  functions share one private module. The six DB-level methods remain publicly
  re-exported. The four readers and `CardWithPartitionName` and
  `ScopeMemberResult` types remain public. Function comparison confirms all
  fourteen signatures and bodies are unchanged. Single card, batch card and
  scope registry handlers import the private transaction functions directly.

  Caller-owned session checks include scoped card and batch creation and
  membership removal and addition with existing members and duplicate-ID
  refusal. They verify an outer
  rollback and fresh retry with exact local bookkeeping. Packed consumers
  require all four transaction exports to be absent, preserve DB-level methods
  and reader and result types, and refuse the private package path. Node
  integration checks verify the matching application aliases. The
  [release note](../../.changeset/remove-scope-membership-transactions.md) and
  [migration guide](../actions/core-write-boundaries.md#replace-transaction-bound-record-calls)
  give the recorded replacements and preserve caller-owned commit guidance.

  Focused validation covered 476 source checks across eight suites and 472
  Node WASM checks across seven suites. The new session assertion initially
  supplied duplicate card IDs to a recorded request. It now verifies that
  refusal before a valid retry with an existing member. All six session checks
  then passed separately on both adapters. Five native checks across two suites
  passed global scope membership, CLI scope changes and scoped single and batch
  card creation, leaving 123 unrelated cases outside that selection. The first
  native selection stopped with a test-runner IPC `EPIPE` after the four CLI
  cases passed. The unchanged selection passed on retry.

  Packed runtime, declarations, native and WASM consumers and browser exports
  passed. The unchanged compatibility corpus passed both same-ID view outcomes
  and all 336 earlier-ID envelope outcomes. Type checking, lint, CLI compilation
  and Node/core integration passed. Function and type comparison confirmed all
  fourteen functions and eight type aliases are unchanged. Formatting passed
  for all 1,891 files and all 353 local documentation links and anchors passed.
  Migrations, registry
  versions, corpus cohorts and fixed gate inventories are unchanged. CL-03 stays
  open for other record transaction exports. Browser runtime checks and full CI
  remain required by CL-09 after cleanup implementation.

  The twelfth batch removes `records.layer.deleteLayerCascadingInTx`,
  `records.layer.reorderLayersInTx` and
  `records.partition.deletePartitionCascadingInTx`. It also removes
  `deleteLayerWithReassignInTx` and `deletePartitionWithReassignInTx` from
  both `records.composite` and `records.compositeReassign` and their application
  aliases. Nine write functions move to private layer, partition and
  reassignment modules. All nineteen affected functions and fourteen type
  aliases have unchanged signatures and bodies. Public DB-level helpers,
  readers, `ReorderResult`, `ReorderRejection` and `PartitionCardCount`
  remain available.

  Registered layer and partition actions call the private handlers. Raw cascade
  algorithm checks use the private kernel in an explicit fixture transaction.
  Caller-owned session checks now reorder layers and remove a populated layer
  and partition through rollback and retry. They verify preserved card rows,
  exact timestamps, destination stacking and local bookkeeping. Packed consumers
  require all seven qualified removals, retain DB-level helpers and result types,
  and refuse all three private package paths. Node integration checks verify
  the matching application aliases. The
  [release note](../../.changeset/remove-structural-record-transactions.md) and
  [migration guide](../actions/core-write-boundaries.md#replace-transaction-bound-record-calls)
  distinguish recorded removal with reassignment from explicit card deletion.

  Validation passed with 474 source checks across ten suites and 470 Node WASM
  checks across nine suites. Three native checks across two suites passed
  structural removal, card reassignment and CLI layer movement, leaving 125
  unrelated cases outside that selection. Packed runtime, declarations, native
  and WASM consumers and browser exports passed. The first package attempt hit
  a local process-spawning limit with `EAGAIN` while adapter suites were running.
  It passed on an isolated retry. The unchanged compatibility corpus passed
  both same-ID view outcomes and all 336 earlier-ID envelope outcomes. Type
  checking, lint, CLI compilation and Node/core integration passed. Formatting
  passed for all 1,895 files and all 356 local documentation links and anchors
  passed. Migrations, registry versions, corpus cohorts and fixed gate inventories
  are unchanged. CL-03 stays open for other record transaction exports. Browser
  runtime checks and full CI remain required by CL-09 after cleanup implementation.

  The final batch removes thirty remaining shared transaction writers across
  namespace, scope, taskspace, glue, card, inventory and composite records. Their
  public aggregate aliases bring this batch to 48 qualified removals. The
  `reassignPartitionCards` and `writePlacements` kernels are transaction-only
  writers despite lacking an `InTx` suffix and are also private. Each module has
  an explicit retained export list. Comparison confirms unchanged signatures and
  bodies for all 114 moved functions and 58 type aliases. Registered handlers and
  private cross-table writers use private imports. There is one implementation
  of each helper. Public DB-level methods, readers and types remain.

  `nextLayerZIndexInTx` remains a read helper through both card namespaces.
  `updateTaskspaceLocationInTx` remains a local attachment helper. Packed and
  compiled application checks allow exactly these remaining record transaction
  exports and require every shared transaction writer to be absent. They verify
  every retained leaf export and block the private package paths. The
  [release note](../../.changeset/finish-shared-record-transactions.md) and
  [migration guide](../actions/core-write-boundaries.md#replace-transaction-bound-record-calls)
  list all affected namespaces and replacements.

  Packed native and WASM consumers now record taskspace creation, rename and
  deletion through caller-owned sessions while preserving local attachment
  updates and outer rollback. Raw algorithm checks use a
  [test-only nominal handle bridge](../../packages/kozane/src/test-utils/record-kernel-fixture.ts)
  with unchanged private admission. Enrollment checks retain private no-effect
  refusal, rollback and retry coverage. Prototype orchestration remains a CL-04
  concern. No prototype runner or fallback was added to shipping code.

  Validation covered 597 source checks across 28 suites and 582 Node WASM
  checks across 26 suites. This includes 131 action and replay cases per
  adapter, with 582 unrelated cases outside each action selection. Three
  fixture calls initially referenced removed exports. Their private-kernel
  admission checks passed after migration. All 132 enrollment checks and
  fifteen low-level taskspace checks passed on both adapters. All 128 native
  enrolled-service and CLI checks passed across two complete suites. Fifteen
  interruption checks across two additional suites passed repair, staged import,
  captured image ownership and managed upload/card handoff, leaving 52 unrelated
  cases outside that selection.

  Packed runtime, declarations, native and WASM adapters, browser exports and
  the unchanged compatibility corpus passed. Both same-ID view outcomes and
  all 336 earlier-ID envelope outcomes passed. The migrated packed taskspace
  fixture now supplies the version 3 contract's required scope through a
  recorded scope creation root. Type checking, lint, CLI compilation and
  Node/core integration passed. Formatting passed for all 1,913 files and all
  360 local documentation links and anchors passed. Shipping CLI output excludes
  raw record and image fixtures. Migrations, registry versions, corpus cohorts and fixed gate
  inventories are unchanged. This completes CL-03 implementation and focused
  verification. CL-04 through CL-09 remain open. Browser runtime verification
  and full CI remain required by CL-09 after the other cleanup tasks.

- [x] CL-04 Move prototype-dependent tests to production implementations, then
      remove `test-utils/action-capture.ts`, `action-epochs.ts` and
      `action-initialization.ts`. The original inventory identified 108 test
      files, including indirect consumers. The user selected persistent production recording on 2026-12-27.
      Add migration 0049 without rewriting older migrations or corpus cohorts.
      Remove the persistent-capture prototype after production parity checks. Preserve the fixed native, Node WASM
      and browser gate coverage and update suite inventories when paths change.

  CL-02 also migrates the portable taskspace label, lifecycle, kept-directory
  removal, managed creation, exact-name creation and managed removal suites,
  their HTTP checks and native claim, directory and recovery fixtures to
  production capture. The namespace, layer, partition, warp, inventory, glue,
  scope and card splitting suites and their HTTP checks also use production capture.
  The portable card creation, update, deletion, placement and namespace move
  suites and their HTTP paths use production capture. The HTTP image-deletion
  suite also uses production capture and baseline image protection.
  The portable CLI layer-move and scope suites also use production enrollment
  and capture.
  The portable CLI resource-creation suite also uses production enrollment and capture.
  The portable CLI record-management suite also uses production enrollment and capture.
  The portable CLI inventory-transfer suite also uses production enrollment and capture.
  The portable CLI inventory-repair suite also uses production enrollment and capture.
  The portable CLI taskspace-pruning suite also uses production enrollment and capture.
  The portable CLI taskspace-reattachment suite also uses production enrollment and capture.
  The portable namespace-seeding suite also uses production enrollment and capture.
  The portable CLI namespace-action suite also uses production enrollment and capture.
  The portable CLI namespace-deletion suite and its filesystem image fixtures
  also use production enrollment and capture.
  The portable CLI structure-action suite also uses production enrollment and capture.
  The portable CLI card-assignment suite also uses production enrollment and capture.
  The portable CLI card-change suite and six image-edit completion checks also
  use production enrollment and capture. The portable CLI card-creation suite
  also uses production enrollment and capture. The portable CLI batch-creation
  suite also uses production enrollment and capture. The portable CLI deletion
  suite and its filesystem image fixtures also use production enrollment and
  capture.
  The portable CLI card-namespace suite also uses production enrollment and capture.
  The portable CLI glue suite also uses production enrollment and capture.
  The portable action suites keep their existing paths in all three adapter gates.
  The JSON import suite also uses production enrollment and capture at its
  existing parity path. Conversion checks no longer use the capture prototype.
  The user confirmed all CI passed after `be6988f8` on
  2026-12-27. No elapsed time was provided. Persistent production recording is
  implemented with migration 0049. Its two transaction buffers and 36 capture
  triggers replace per-root temporary schema DDL. Six buffer guards preserve
  attribution and append-only effects until canonical publication, and exact
  receipts protect local publication callbacks. Existing shared baselines and
  integrity checks remain. Buffers clear atomically with publication and remain
  outside shared projections and recovery archives.

  Focused checks passed for persistent capture, enrollment, schema admission,
  trigger policy, native startup, fresh connections and process-death recovery.
  The packed check also uses the retained schema-48 producer to enroll and
  record a real old workspace, upgrades it without changing its original ledger,
  and records again after an explicit epoch transition. A capture check verifies
  zero per-action `CREATE`, `DROP` or `ALTER` statements. No elapsed-time speedup
  is claimed. The schema-49 boundary cohort was appended without changing any
  earlier cohort or retention policy. Packed corpus checks passed two same-ID
  view outcomes and 338 earlier-ID envelope outcomes. Source checks passed 251
  focused tests, Node WASM passed 212, and native startup, host and process-death
  checks passed 100. Type checking, lint, formatting, CLI compilation and the
  Node package check passed. Browser runtime checks could not start because this environment
  denied the test server's loopback listener with `EACCES`. Full CI remains
  required. This persistent-capture batch was committed as `65036617`.

  The final batch removes all three prototype helpers and their remaining
  imports. The [capture fixture](../../packages/kozane/src/test-utils/captured-workspace.ts)
  delegates to production initialization, enrollment, history capture and
  restoration; it installs no schema. Table metadata remains in the shared
  test inventory. Initialization and epoch checks now inspect canonical
  transition, baseline, ownership and selection records. Migration callbacks
  must preserve exact progress and boundary ownership before publication.

  The [restoration receipt matrix](../../packages/kozane/src/db/api/action-restoration-receipts.test.ts)
  retains all 44 combinations of replacement boundaries and protected metadata.
  Codec checks retain unsafe integers, storage classes, invalid UTF-8 and opaque
  local observations. Replays use independent destinations so immutable original
  actions are never inserted twice. Failed preparation preserves existing owners
  while allowing the production protocol's new pending image protection.
  Native initialization, epoch, image publication and acknowledged crash
  boundaries use the same production protocols and actual image files.
  Fixed native, Node WASM and browser suite paths and inventories are unchanged.
  The prototype design documents remain as explicitly archived records.

  Final source checks passed 253 tests across eight maintenance, restoration,
  publication, import and manifest suites. All 1,077 affected API checks passed
  on Node WASM across 31 suites, with the corrected import and asset-history
  suites rerun separately. Native initialization, epoch, image publication,
  CLI repair and import staging passed 121 checks across seven suites. All 61
  acknowledged crash cases passed across the full run and isolated retries;
  two retries were needed after local thread exhaustion. Three final fault
  probes confirm repair SQL rejection and changed image-owner receipts at the
  intended transaction boundary. The fixed adapter inventory passed all seven
  runner checks. Type checking reported no errors or warnings; CLI compilation,
  Node/core integration and lint passed. Browser runtime and full CI remain
  required by CL-09. The latest user-confirmed CI pass remains `be6988f8`.

  Packed-core runtime, declarations, native/WASM schema parity and browser export
  builds passed in an isolated offline installation. The retained schema-48
  producer upgraded to schema 49 without changing its ledger. Corpus checks
  passed two same-ID view outcomes and 338 earlier-ID envelope outcomes; earlier
  corpus files, migrations and generated manifests are unchanged in this batch.
  This completes CL-04 implementation and focused verification. Continue with
  CL-05; retain final browser runtime and full CI verification under CL-09.

## Consolidate contracts and formats

- [x] CL-05 Consolidate contracts V1–V8 into contract version 1 using the latest
      semantics. Resolve which local-only kinds remain in the registry. Switch
      production callers and client operation kinds to the consolidated registry and
      types. Rename public APIs whose names include a version. Keep persisted
      `contract_ver` and version-based selection for future contracts. Replace obsolete
      per-version tests with final-behavior coverage.

  The consolidated implementation uses contract 1 and unversioned public APIs.
  It removes the 21 version-specific contract, composition and registry files.
  Production service preparation, CLI preparation, JSON import and the client
  operation classification use the same contract and types. Shared taskspace
  lifecycle, exact creation, pruning, reattachment, imports and card batches
  remain syncable. Exactly five filesystem kinds remain local-only with
  required host recovery handlers. Namespace moves always bind identities to
  the destination and exact source name, including a single missing name.

  Persisted `contract_ver`, generic registry catalogs and version/schema refusal
  remain. No original actions or generated bindings are relabeled. The
  [migration guide](../actions/core-write-boundaries.md#replace-version-suffixed-action-apis)
  and [release note](../../.changeset/consolidate-action-contract.md) explain the
  breaking API change and development-workspace reset. Audited schema admission
  remains 19–49 for this task. CL-06 narrows intermediate-schema support.
  Migrations, retained corpus bytes and fixed adapter gate paths remain unchanged.

  Final focused source checks passed 66 tests across five suites. The broader
  Node WASM run covered 2,012 affected checks across 45 suites, with the corrected
  composition suite rerun separately. Native managed-host and HTTP checks passed
  all 353 tests across 24 suites. Six selected CLI and exact-creation checks
  passed, including fresh-process commands, repair, batch creation, namespace
  moves, pruning and reattachment. Import and staging checks passed 83 tests
  across the full run and targeted retries. Follow-up checks use the bundled
  enrollment schema and verify unsupported-schema refusal before allocation.
  Generic registry catalog tests retain future version selection and refusal.
  The fixed adapter inventory passed all seven runner checks. Client contract
  coverage passed for 55 methods. Type checking reported no errors or warnings;
  CLI compilation, Node/core integration and lint passed.

  Packed core and client checks passed runtime, declarations, native/WASM
  adapters, SSR, browser compilation, stylesheet retention and error identity.
  Packed exports and archive contents exclude the retired implementations.
  The unchanged schema-48 producer records contract 8; its exact ledger survives
  upgrade and epoch activation before a new contract 1 root is recorded.
  Retained corpus checks passed two same-ID view outcomes and 338 earlier-ID
  envelope outcomes without changing producer bytes or retention policy.
  This completes CL-05 implementation and focused verification. Continue with
  CL-06. Browser runtime and full CI remain under CL-09. The latest user-confirmed
  full CI pass remains `be6988f8`.

- [x] CL-06 Remove support code for unreleased intermediate schemas. Keep
      migrations 0020–0048, their metadata and handwritten DDL unchanged. Narrow the
      consolidated registry's supported schema list to schemas where released records
      can exist. Remove schema 44/47 epoch handling from managed startup and workspace
      maintenance, along with tests and notes for those unreleased source epochs.
      Preserve trusted migrate mode, resumable transitions and future upgrades from
      released enrolled schemas. Verify populated main schema 19 and supported 0.1.0
      rc databases upgrade to the current schema (currently 49) without data loss.
      Verify current enrollment, restoration, transition interruption and refusal of
      unsupported epochs. Use migration and upgrade tests for this evidence, since
      the corpus does not apply upgrades. Document that development databases enrolled
      at removed intermediate epochs may need to be recreated.

  The [shared action schema policy](../../packages/core/src/actions/schema-policy.ts)
  starts at schema 49 and derives later supported indices from bundled migrations.
  The service registry, startup and maintenance use this policy. Maintenance
  rechecks the source before resuming a pending transition. The old schema 44/47
  admission branches, schema-47 empty-baseline exception and missing persistent
  capture-table fallback are removed. Trusted migrate mode and durable epoch
  progress remain available for future released-schema upgrades. A simulated next
  migration verifies that schema 49 stays admitted when schema 50 is bundled.

  [Startup checks](../../packages/kozane/src/lib/server/workspace-startup.test.ts)
  verify populated main schema 19 and unenrolled schema 48 upgrades, stable current
  enrollment and capture across fresh connections. The new
  [released-schema upgrade suite](../../packages/kozane/src/cli/lib/released-schema-upgrade.test.ts)
  migrates copies of all 12 databases from the four 0.1.0 release-candidate cohorts.
  It compares every original table's stored values, including relocated taskspace
  attachments, preserves the original migration history, checks schema and SQLite
  integrity, and verifies an idempotent retry. Retained database bytes stay unchanged.
  These migration tests are separate from the corpus compatibility gate.

  [Native recovery integration](../../packages/kozane/src/action-workspace-recovery.integration.test.ts)
  refuses recovered schemas 44, 47 and 48 without changing their rows or authority.
  Pending unsupported sources refuse before migration or validation callbacks run.
  Restoring valid source authority permits the current epoch transition to finish.
  Complete and shared-only recovery, selected restoration, native restart and
  portable interruption checks pass. An actual retained schema-48 producer also
  verifies refusal without changing its old contract-8 ledger or enrollment.
  Development databases enrolled at removed intermediate epochs may need recreation.
  The [enrollment guide](../actions/action-workspace-enrollment.md#normal-application-startup)
  and [release note](../../.changeset/drop-intermediate-action-epochs.md) record this boundary.

  Focused verification passed 629 distinct Node WASM checks across 16 suites and
  145 native/source checks across 11 suites, including targeted retries after
  correcting stale schema expectations. Core and CLI builds, Node/core integration,
  type checking, lint, all seven fixed-gate checks and the 55-method client contract
  check passed. Packed core/client checks passed runtime, declarations, adapters,
  SSR and browser compilation. The unchanged corpus gate passed two same-ID view
  outcomes and 338 earlier-ID envelope outcomes. Migrations 0020–0049, generated
  SQL and schema manifests, all cohort bytes and retention policy are unchanged.
  This completes CL-06 implementation and focused verification. Continue with CL-07.
  Browser runtime and full CI remain under CL-09. The latest user-confirmed full
  CI pass remains `be6988f8`.

  CI after `ab6c79d2` exposed three remaining CLI catalog checks that still
  admitted schema 39, stale repair and compensation contract expectations, and
  missing schema-49 checkpoint vectors. The follow-up admits the current bundled
  schema in those CLI checks and tests refusal at schema 48 before allocation.
  Repair and compensation expectations use contract 1. The new checkpoint vectors
  use independently constructed fixed payloads and Node SHA-256. The same
  calculation reproduces the retained schema-48 vectors before adding schema 49.

  The portable image capture suite now uses an explicit type-only import for its
  Node host publication type. Its browser import graph excludes the filesystem
  host. Fresh-process recovery checks accept either of the two applicable SQL
  guard messages and verify that card content and context mode remain unchanged.
  Production guards, migrations, retained cohorts and retention policy stay
  unchanged. Browser runtime could not start locally because the listener at
  `::1:63315` was denied. Full CI remains required by CL-09.

  Focused follow-up verification passed 216 Node WASM checks and 29 native/source
  checks. The latter include all six repair interruption boundaries and the entire
  seven-case capture-crash suite under the CI worker pool with V8 coverage.
  Diagnostics recorded a clean worker exit with code 0, no unfinished suites and no
  unhandled errors. The original worker exit was not reproduced. The supplied CI
  excerpt omits its signal and resource details, so its cause remains unclassified.
  The four affected portable suites passed a browser import-graph build. Type
  checking, lint, formatting and local documentation links passed. These local
  results do not replace the complete CI rerun required by CL-09.

  Further CI after `2f6afb82` found a schema-defect fixture that failed before
  validation. Persistent capture triggers prevent dropping `card.content`. The
  fixture now removes `taskspace_local.last_seen_at` and requires exactly one
  altered-table diagnostic, while preserving all capture guards and the original
  history and schema observations through validation. All 24 schema checks pass
  under the CI worker pool with V8 coverage. Production schema validation,
  migrations, generated manifests and retained cohorts are unchanged.

- [x] CL-07 Remove readers for unreleased JSON formats 10–25. Keep
      `EXPORT_VERSION = 26` and accept formats 7–9 and 26. Simplify version gating in
      `TABLE_ORDER` and `COLUMNS_SINCE` while preserving the pre-10 taskspace path and
      observation conversion. Verify legacy imports and current-format round trips,
      and refuse formats 10–25 with a clear message. Keep all 35 corpus cohorts,
      manifests, producer archives and fixture bytes unchanged. Keep the append-only
      policy and `scripts/compatibility/retention.mjs` unchanged. Run the existing
      corpus, retention and package checks for current-ID views, refusal of earlier-ID
      recovery copies and Chromium restoration. Add a new cohort only when a future
      migration changes the current migration ID.

  Implementation now accepts exactly formats 7, 8, 9 and 26. Unreleased formats
  10–25 refuse before reading rows or opening the managed destination. All local
  tables have their first supported format set to 26, and nullable abandonment
  columns are mandatory in current journals. The only remaining column fallback
  is the two inventory fields added in format 9. Inline paths and observations
  still split into local rows for formats 7–9 without mutating the caller's dump.

  [Parser checks](../../packages/kozane/src/cli/lib/db-json/parse.test.ts) cover all
  sixteen removed formats, every required current table and exact legacy
  observations. The full conversion, import preparation, image staging and
  captured import suites passed 233 cases. Nine CLI and twelve corpus assertions
  also passed. An initial narrow coverage selection missed the repository
  thresholds. Including the complete conversion suite passed all 166 selected
  cases with 100% parser lines and 98.7% parser branches. Focused Node WASM
  preparation and capture checks passed all 35 cases. CLI compilation,
  application type checking and packed core/client checks passed on Node 26.13.1.

  Retention passed for 35 cohorts against 34 historical indexes. The previous
  requirement's count of 34 preceded the schema-49 cohort added during CL-04.
  Packed corpus checks passed two same-ID views and 338 earlier-ID envelope
  outcomes. No cohort, manifest, producer archive, fixture, migration or retention
  checker changed. The restoration harness built successfully. Its Chromium
  run stopped before tests because the local server could not bind
  `127.0.0.1:4181` with `EACCES`. The user-confirmed full CI pass after
  `e8d15cb5` supplies the previously missing Chromium acceptance and closes
  CL-07. The local browser attempt remains recorded as blocked.

## Set operational limits and verify completion

- [x] CL-08 Decide a minimal retention and purge policy for deletions and text.
      Address retained copies in baselines, history/effects, inputs, recovery records
      and assets where applicable. Record supported behavior and limits in
      [the PR brief](action-stamping-pr.md) before opening the PR. Keep remaining
      protocol policy work in the [sync checklist](action-sync-tasks.md).

  The [local retention policy](../actions/action-data-retention.md) keeps recorded action
  data without automatic expiry. Edits and deletions change live rows while
  baselines, original and execution inputs, full effects, recovery catalogs and
  payload files may retain earlier content. There is no supported complete
  text/history purge, compaction, automatic history eviction or secure erasure guarantee.
  Exports, backups and external copies require separate handling.

  Pending and retained image owners do not expire. Explicit host release records
  one owner's decision without deleting its manifest, files or other owners.
  Queued file deletion waits for all live references and pins. Collection after
  24 hours can archive unreferenced and unpinned images while preserving bytes.
  Abandoned upload temporary files have separate eligible cleanup. None of these
  rules provides a complete content purge or a deletion deadline.

  The PR's [operational limits](action-stamping-pr.md#operational-limits-and-follow-up)
  now record this supported behavior. Coordinated compaction and purge, recovery
  artifact invalidation, interrupted purge recovery, rejected text and remote or
  offline copies remain explicit phase 6 decisions. All 113 cases across five
  existing deletion, manifest, image retention, epoch and cleanup suites passed
  on Node 26.13.1 against `d095a942`. This is a documentation and policy decision.
  It adds no purge code and changes no migrations or retained corpus data.

- [x] CL-09 Verify the final cleanup and update its evidence. Rerun full CI,
      including native, both Node versions, Node WASM, browser capture and end-to-end,
      package checks and coverage. Repeat P4-08 checks for the corpus, populated
      upgrades, restoration constraints, corrupt images and interrupted activation.
      Verify main schema 19 and supported 0.1.0 rc upgrades to the current schema with
      migration tests. Verify current enrollment, restoration and epoch transitions
      after removing intermediate-schema code. Check JSON imports of formats 7–9 and
      26 and refusal of 10–25. Run corpus checks unchanged for current-ID views and
      earlier-ID recovery refusal. The corpus does not verify database upgrades.
      Rerun the contract, production routing and filesystem audit suites (23 current
      checks after contract consolidation, 44 at the earlier checkpoint). Update the completion checklist, PR validation record
      and review map, migration references and contract names. Rewrite the PR brief
      around the final cleanup scope and remove claims about fixtures or adapters
      deleted by this work. Link final validation to the tested revision.

  Final acceptance is the user-confirmed all-CI pass after `e8d15cb5`, reported
  on 2026-12-29. The configured workflow includes both Node entries (`24` and
  `node`), package and production checks, native source tests and merged coverage,
  Node WASM, browser capture and application, client and restoration end-to-end
  checks. This closes the earlier full-matrix and Chromium gaps. No run URL,
  exact CI Node versions, per-suite totals or elapsed time were supplied, so
  none are inferred here. The result was not independently fetched from GitHub.

  The final [PR brief](action-stamping-pr.md) is rewritten around managed
  capture, exact recovery, persistent recording, the consolidated contract,
  supported schemas and JSON formats, and the selected local retention policy.
  Its review map points to the current implementations and tests. Prototype
  helpers are described as removed, and the fixed adapter gate remains current.
  All 35 corpus cohorts and the append-only retention checker remain unchanged.
  This closes CL-09. PR publication, review and merge remain under PR-02 and
  PR-03, while CI timing remains under CI-09.

  Local final-verification preparation against `d095a942` passed all 23 current
  contract inventory, production routing and filesystem audit checks. Contract
  consolidation reduced its inventory suite from 25 cases to four. Production
  and filesystem routing still cover 19 cases. The earlier 44-case total is a
  historical count. At that local checkpoint, both Node matrix entries,
  Chromium runtime and final CI were still pending. The final acceptance above
  now closes those gaps.

  Another 24 native checks passed for released-schema upgrades and workspace
  startup against `d095a942`. These cover copies of all twelve supported release
  fixtures, populated main schema 19, schema 48, stable enrollment, protected
  baseline images, interrupted startup, custom paths and memory isolation.
  All local checks used Node 26.13.1. They remain separate from the subsequently
  user-confirmed full matrix and Chromium result.

  The first cleanup CI run found stale package recording assertions, unenrolled
  decoder and directory-recovery fixtures, removed directory-move expectations
  and incorrect first-version entries for shared taskspace actions. The follow-up
  uses production capture in those fixtures and verifies their materialization.
  It checks missing-host refusal before SQL, keeps absence-race checks for the
  supported operations and explicitly rejects the removed combined move intent.
  Six multi-step checks have individual 30-second budgets, and native recovery
  fixture removal has bounded retries for transient filesystem errors.
  Focused local V8 coverage passed 183 tests, including all 102 recovery run-asset
  checks. The full production build and Node package verification also passed
  locally on Node 26.13.1. Full CI on both supported Node versions was still pending
  at that checkpoint.

  Further CI failures exposed the remaining unenrolled structure-decoder and root
  page-action fixtures. Both now use production capture and verify materialization.
  Memory-seed checks checkpoint committed WAL frames before comparing database
  bytes, so a deferred checkpoint cannot look like an application write. UUIDv7
  ordering checks have individual 30-second budgets for their eight captured writes.
  Run-archive payload fixture cleanup retries transient filesystem errors after
  closing its databases. Focused V8 coverage passed 205 checks, including all 122
  run-archive payload checks and all 31 image-installation checks. The separate
  Node 27 worker exit was not reproduced on Node 26.13.1. Its original signal and
  exit code are absent from the supplied excerpt, so its cause remains unclassified.

  After `6aaf17f5`, the user confirmed that all CI checks passed in 35m 48s,
  including both Node configurations and the native, Node WASM, browser and package
  gates. The earlier worker failure did not recur in this passing run. Its
  original cause remains unclassified. This validates the current checkpoint.
  The user also confirmed all CI passed after `be6988f8` on 2026-12-27, covering
  CL-01 through CL-03. No elapsed time was provided for this checkpoint.
  Those earlier passes did not close CL-09. The later `e8d15cb5` confirmation
  above supplies its final acceptance evidence.

CL-01 through CL-09 have acceptance evidence, and the PR materials describe the
final implementation. Continue with PR-02 and PR-03. Sync phases 6–9 remain
deferred until PR review and merge are complete.

The sync appendix's [required verification cases](action-stamping-merge-plan.en.md#required-sync-verification)
belong to phases 6–9. Implement them with the sync work after the stamping PR.

## CI time proposals

The [2026-12-29 bundle fixture follow-up](../performance/ci-bundle-fixtures.md)
records the newly supplied source and WASM suite timings and local comparisons.
The source log identifies one 38-minute suite as a shard lower bound. Full CI
timing and repeated-run validation remain under CI-09.

The user selected a 15-minute target for the complete CI run. The first batch
implements CI-02 and CI-03, reduces repeated schema work and uses bounded
parallelism inside the existing capture jobs. After `6aaf17f5`, the user confirmed
that all CI checks passed in 35m 48s. The 15-minute target remains unmet. CI-01
still needs per-job timings, queue and memory observations from several complete
runs. CI-09 remains open for performance validation.
The remaining proposals from [section 10 of the merge plan](action-stamping-merge-plan.en.md#10-ci-time-improvements)
remain unselected. Keep both Node versions, merged coverage thresholds and the
complete capture inventories.

The later checkpoint-retention timeout was investigated against `0d99e33c`.
Migration 0049 grew the schema from 47,092 to 127,908 SQL tokens. That size has
remained unchanged since `65036617`, so it does not by itself establish the cause
of the user's reported change from under 30 minutes to roughly 60 minutes.
Local native read transactions took a median 6.23 ms at schema 48 and 12.52 ms at
schema 49. Child-process profiling found 25 complete validation-database migration
batches in each of the two retention resume processes.

Four subprocess helpers now copy independent validation databases from one pristine
migrated template per process. Every attempt still runs production validation with
its own database and connection flags. Source and destination data, file evidence,
crash acknowledgements and retry assertions remain separate. In a controlled local
before/after run with the same coverage command, the reservation-before-commit
case fell from 19.62 s to 15.61 s. Its 30-second budget is unchanged. All five
retention death points also passed with two coverage workers alongside the reported
recovery-bundle case. The two validation factories passed isolation, connection-flag
and timestamp-admission checks.

Timing estimates previously refreshed only after the final successful coverage
merge. Failed runs could not teach the scheduler about completed heavy suites.
The new `source-timings` job records completed passing suites from non-cancelled
runs, using both the JSON report and worker completion events. It preserves earlier
estimates for failed or interrupted suites. Both Node versions, shard inventories,
required verification results and merged coverage thresholds remain unchanged.
Focused verification passed the full 45-case checkpoint-image suite and all four
validation-factory cases under two V8 coverage workers. Six prepared-checkpoint
checks and both final activation death-point checks passed. CI tooling passed all
31 checks, including actual shard coverage merging, threshold refusal and worker
crash diagnostics. Type checking and lint passed.
The next complete CI run must establish the overall timing improvement. This local
measurement does not establish the 15-minute target or a return to 30 minutes.

The user identified the later comparison as run 327 at `be6988f8` and run 332 at
`b30ba366`. Completed source job groups grew about 54–55%, and the unsharded WASM
jobs grew 35–65%. The same two validation-factory refusal cases took 20.50 s and
39.72 s at those revisions locally. Preparing the common published source once
per staging suite reduced the latter measurement to 20.24 s. Each case receives
independent database, payload and image copies and still performs its own
production validation and staging. The default 30-second test budget remains.
The one-time publication has a separate 120-second setup budget.
The full validation and activation suites passed all 41 cases with V8 coverage
and two workers. Five covered consumer checks passed across the other four staging
suites, including source-copy isolation, CLI retries and process-death recovery.
Type checking and lint passed.
The [run comparison](../performance/ci-performance-327-332.md) records the measurements, limits
and repeatable schema probe. The reported activation worker exit remains
unclassified without its exit and resource evidence. A complete CI rerun is
still required.

The subsequent user-reported 44-minute CI run timed out in the first
archive-image case. That suite still migrated a database for every validation
callback. Independent validation copies reduced the covered local case from
38.70 s to 27.29 s. Reusing immutable SQL token values in production schema
inspection reduced it further to 24.60 s. The three archive cases also passed
alongside block-commit activation recovery with two coverage workers, taking
about 29–31 s each against unchanged 60-second limits. Native correctness checks
passed all 74 cases with coverage, and SQLite WASM checks passed all 195 cases.
The [schema inspection report](../performance/schema-inspection-performance.md) records the
native and WASM measurements and the local temporary-volume failures that were
excluded from passing verification. The complete CI runtime remains unverified.

The next reported failure was the 2,000-card glue limit case in a roughly
40-minute CI run. The complete case passed locally in 19.05 s, and four concurrent
copies passed in about 30.4–30.6 s each. The case now has a 120-second budget and
explicitly requires all 6,003 effects. Its data and atomicity checks are retained.
This is test-budget headroom rather than a claimed runtime improvement. All 156
targeted cases passed on native with coverage and on SQLite WASM. Thirteen gate
and verification checks passed. WASM reports are now retained as CI artifacts
even after a runner failure, with stale-report removal and unchanged admission
requirements. The [glue CI follow-up](../performance/glue-limit-ci-followup.md) records the phase
profile and the reported source-job tail of 30m 56s. The workflow target remains
unmet.

Further production measurements found allocation overhead in hex decoding for
captured TEXT and BLOB values. Decoding validated hex directly into bytes reduced
three fresh receipt observations over 2,000–6,000 effects by about 63%. Two runs
of the complete 2,000-card WASM glue case improved from about 19.1 s to 12.0 s,
retaining all 6,003 effects and the atomicity checks. All 408 focused native cases
passed with coverage, and all 408 passed on SQLite WASM. The
[receipt decoding report](../performance/receipt-decoding-performance.md) records the raw
measurements and the workloads that showed little benefit. This is a local
production-code gain. The subsequent `e8d15cb5` confirmation closes CL-07 and
CL-09. CI-09 remains open because no runtime was supplied for that passing run.
CL-08's local retention policy is complete.

- [ ] CI-01 Collect baseline per-suite and per-job durations, queue times and
      memory observations from several CI runs. Identify the measured critical path
      before choosing an optimization.
- [x] CI-02 Split the recovery-staging bottleneck into six suites. Collection
      confirms the same 84 cases. Each case keeps independent databases, files and
      canonical source data. The source data is prepared once per suite.
- [x] CI-03 Balance 16 execution lanes across eight two-worker shards and run
      the longest estimated files first. Deterministic scheduling tests preserve
      the complete inventory and exercise an improved two-worker execution tail.
      The first user-confirmed complete passing run after these changes took
      35m 48s. Further runtime validation remains under CI-09.

  The first batch reduces current-schema introspection from 200 queries to five
  while retaining fresh live observations. It reuses bounded pure SQL
  tokenization and serialized deeply frozen canonical objects. A local scope
  workflow with V8 coverage took 7.51 seconds before and 4.37 seconds after these
  changes. The schema and capture regression run passed 134 tests. The complete
  WASM gate passed all 3,664 checks across 88 suites in 9m 37s on Node 26.13.1 with
  four forks. All 84 recovery cases passed with V8 coverage across the six new
  suites. Their combined local run took 15m 43s with two workers. CI can schedule
  those files across eight shards. These local measurements do not establish the full CI target.
  The later user-confirmed CI pass covers browser runtime and both CI Node
  versions. Its 35m 48s runtime exceeds the 15-minute target.

  The run reported on 2027-01-01 took 23m 21s. Its slowest source shards took
  16m 59s and 14m 24s, while most others took 7 to 11 minutes. Shards 1 and 2
  receive the longest files, and one worker must run each file. The next change
  therefore splits `recovery-bundle`, `recovery-run-assets` and
  `run-archive-asset-payload` into two files each. All 328 cases remain.
  `run-archive-asset-payload`, `recovery-image-installation`,
  `recovery-bundle-installation` and `staged-recovery-bundle` also publish their
  source data once per file instead of once per case. In local runs the last two
  went from 619 s to 131 s and from 365 s to 194 s. Other tests were running at
  the same time, so these times are approximate. The user confirmed a passing CI
  run with these changes after `841d6d31` on the same day. It took 19m 33s, which
  is 3m 48s shorter and still exceeds the 15-minute target. This compares one run
  with one run, and its job times were not recorded.

  Keeping temporary test files in memory was not adopted. It showed little
  difference on a quiet local machine, with 28.3 s against 29.2 s for the same 16
  cases, and four workers filled a 1 GB folder.

- [ ] CI-04 Evaluate a smaller PR Node matrix. Record the coverage tradeoff and
      define pre-merge verification for both supported Node versions before adopting
      it. Keep full newest-Node coverage on main or a schedule if PR coverage changes.
- [ ] CI-05 Evaluate a Playwright browser cache or a matching official container
      image. Measure setup savings and preserve the required browser checks.
- [ ] CI-06 Benchmark restoration browser jobs with two workers, then consider
      four if memory and isolation permit. Compare against the current three jobs.
- [ ] CI-07 Evaluate sharing package build artifacts between package checks and
      browser builds. Preserve exact Node-version expectations and isolated consumer
      verification.
- [x] CI-08 Use shallow history only in jobs that do not run corpus retention or
      another full-history check. Preserve complete history for all retention checks.
      Only `package-checks` and `browser-build` fetch the complete history.
- [ ] CI-09 Validate selected optimizations over several runs. Compare execution
      and queue times, require every source suite exactly once per retained Node
      configuration, enforce merged coverage thresholds and preserve complete native,
      Node WASM and browser capture inventories without skipped checks.
