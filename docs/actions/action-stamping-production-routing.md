# Phase 3 write routing

Enrolled managed workspaces record shared application writes through captured
handlers. Device-local file work uses separate journal transactions. This guide
maps the completed P3 implementation to its production entry points and checks.

Required CI passed for the P3 implementation at `46d79087`. Browser runtime
verification runs in CI. [Workspace recovery](action-workspace-recovery.md)
describes the P4 baseline, restoration and migration boundaries. Shipping service
openers now establish [mandatory enrollment](action-workspace-enrollment.md#normal-application-startup)
before normal writes.

## Production boundaries

| Caller                                                          | Write boundary                                                                                                                                                                                                     | Evidence                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP resource writes                                            | `hooks.server.ts` obtains `getServiceDb`. Node service adapters prepare named roots through `service-actions.ts`. The native host publishes history and retained images in the same transaction.                   | [Managed service checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts)                                                                                                                                                                                     |
| CLI resource and system writes                                  | Workspace commands obtain `openServiceDb`. `runHostedCliAction` routes prepared roots and compositions through the same host. Registered readers resolve references before named child dispatch.                   | [Managed CLI checks](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts)                                                                                                                                                                                                    |
| JSON imports and repair                                         | Managed imports stage incoming images before a composition records shared replacement and explicit repair. Destination-local rows and authority remain local.                                                      | [Managed import checks](../../packages/kozane/src/cli/enrolled-import.e2e.test.ts)                                                                                                                                                                                                  |
| Taskspace creation, label changes, removal, prune and reattach  | Shared changes use versioned action helpers. Claim, directory and attachment journals keep their own pending and confirmed evidence. Recovery records a shared root only when shared rows must change.             | [Managed lifecycle checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts), [directory recovery checks](../../packages/kozane/src/lib/server/taskspace-service/recover-directory.test.ts)                                                                    |
| File contents, directory entries, layout paths and observations | Local journal or observation transactions remain outside shared replay. Layout changes update the attachment without changing the shared taskspace label or timestamp.                                             | [File journal checks](../../packages/kozane/src/lib/server/taskspace-service/file-operation.test.ts), [layout checks](../../packages/kozane/src/cli/lib/taskspace-layout.test.ts), [local observation checks](../../packages/kozane/src/db/api/action-workspace-enrollment.test.ts) |
| Low-level shared records                                        | Every exported shared record writer requires its owning captured handler after enrollment. This includes compound operations, empty batches, missing targets and helpers exported through multiple public barrels. | [Record admission checks](../../packages/kozane/src/db/api/action-workspace-enrollment.test.ts), [source routing audit](../../packages/kozane/src/action-production-routing.test.ts)                                                                                                |

The source audit follows direct and indirect record writes across leaf modules and
barrel exports. It rejects exported writers without admission, explicit shared-row
SQL in application modules and filesystem dependencies in portable handlers.
Runtime admission remains necessary for arbitrary raw SQL and dynamic imports.
Persistent guards reject unstamped shared row changes across connections.

Database convenience methods do not invent a root invocation. Use the corresponding
transaction-bound record method inside a captured handler, or use the managed
resource services. Low-level historical and unenrolled adapters remain available
for explicit integrations. Normal application service openers require current
migrations and validated enrollment.

Managed hosts refuse writes when the enrollment migration or workspace identity
is missing. Managed service and CLI adapters reject caller-supplied recording
overrides. A raw connection with a managed workspace file binding also refuses
these writes until its host is installed. Prepared service actions resolve the
host when executed, including when installation follows preparation.

Managed JSON imports require both the workspace file binding and its capture host.
They preserve destination-local rows and never fall back to local replacement.
Normal service openers establish enrollment before admitting imports.

Inventory repair service wrappers are removed. Registered `system.repair`
dispatch calls the shared repair kernel directly while retaining action-frame
admission and failure latching. Managed CLI repair and import-requested repair
use that same handler. The standalone Node runner is removed. Its filesystem,
recording-session and process-interruption checks now dispatch repair through
the public action API with the production image boundary. Test-only orchestration
is excluded from shipping CLI code. Prototype capture fixtures remain for CL-04.

Namespace, layer, partition, scope, warp, inventory, glue and taskspace `*InTx` service
exports and application aliases are removed. Their registry handlers are internal.
Managed writes still use the captured host. Portable hosts use registered
compositions or recording sessions to preserve caller-owned commits. Card-batch
creation also uses its internal registered handler. The public `cardBatch`
namespace exposes types. Eight card placement, move, deletion and squash
transaction exports are also removed. The managed host retains image capture,
local queue publication and cleanup after commit. Card creation and editing
transaction exports are also removed. Managed creation and editing retain upload
completion in their captured transaction. Raw filesystem card fixtures are
test-only and refuse managed connections, enrollment, canonical history and
recovery authority. The record-level inventory repair writers are also removed
from both public record namespaces and their application aliases. The registered
`system.repair` action calls the unchanged private kernel. Conflict readers and
repair result types remain public. Four scope membership record transaction
exports are also removed. Scope and card actions use private membership handlers.
DB-level methods, readers and result types remain public. Caller-owned sessions
retain membership rollback and retry. Layer and partition cascade writers,
layer transaction reordering and composite reassignment transaction exports are
also internal. Recorded removal retains card reassignment and stacking. Public
DB-level methods, readers and result types remain. The remaining shared record
transaction writers are also internal. Only the stacking read helper and local
attachment helper retain public record `InTx` exports. This completes CL-03
implementation and focused checks. See the
[export migration list](core-write-boundaries.md#replace-transaction-bound-service-calls).

The legacy application JSON replacement helper was removed in CL-02. Conversion
fixtures use test-only setup that refuses managed connections and enrolled
databases. Write-entry cleanup and its focused evidence are recorded under
[CL-03](../plans/action-stamping-cleanup-tasks.md#remove-compatibility-and-duplicate-paths).
Prototype migration and final full CI remain in later cleanup tasks.

Image uploads, cleanup, manifests, local journals and recovery catalogs also write
SQL. Those writes maintain local evidence rather than shared application rows.
Their transactions retain their existing locks and commit checks. Trusted import,
restoration and migration infrastructure has separate validation and authority
requirements. It is not a generic composition callback.

## Composition and replay

Application compositions use registered readers and dispatcher calls. The callback
can resolve references, expand a glue selection, plan positions or choose a batch.
The root records the finalized ordered direct children with full IDs and inputs.
Replay interprets that list without rerunning the callback or reference resolution.
Named handlers retain their own nested execution order and generated bindings.

The [composition checks](../../packages/kozane/src/db/api/action-composition.test.ts)
cover nested handlers, caught failures, reentrant input preparation, overlapping
calls and outstanding children. The
[execution checks](../../packages/kozane/src/db/api/action-execution.test.ts) verify
ownership, pending SQL, failure latching and rollback. The fixed adapter gate also
runs the migrated CLI composition suites and their callback-free replay checks.

`composeWrite` is removed from the public database entry. Image maintenance uses
`withTx` for local protection and shared-reference reads while retaining the same
writer locks. The unused `withImageDeletion` callback wrapper is also removed.
Shared deletion commands use the recorded deletion helper and its owned local
completion callbacks. Low-level filesystem fault fixtures live under `test-utils`
and refuse managed, recorded and recovery databases. They are not shipped with
the CLI. See the
[write boundary migration guide](core-write-boundaries.md) for compositions and
caller-owned recording sessions.

## Filesystem separation

Versions 2–8 replay taskspace lifecycle intents through shared database services.
Those handlers refuse local paths and observation fields and do not import host
filesystem code. Version 1 no longer declares taskspace lifecycle kinds.
All versions keep file operations local-only. Generic roots, compositions and named
child dispatch refuse those declarations before invoking their recovery handlers.

The [contract compatibility checks](../../packages/kozane/src/db/api/action-contract-compatibility.test.ts)
exercise every version. The
[taskspace separation checks](../../packages/kozane/src/db/api/action-taskspace-v2.test.ts)
verify shared lifecycle execution without local metadata tables and restoration
that preserves destination-local evidence. The
[shared-only installation checks](../../packages/kozane/src/db/api/shared-only-recovery-installation.test.ts)
verify that another device receives no source directory attachments, uploads,
pending operations or local authority.

Native production checks cover separate label, file and layout operations between
shared roots. Layout changes and recovery preserve shared labels and timestamps.
Managed deletion captures a shared removal root. If its confirmation cannot commit,
pending evidence survives the completed disk deletion. Explicit recovery captures
the shared removal once and acknowledges later retries without another root.

## Completion checkpoint

P3-01 through P3-05 have production paths and local verification. The
[contract inventory](action-contract-inventory.md) accounts for every registered
kind. The source audit and portable record matrix account for shared record
writers. Native host and CLI checks connect those contracts to the managed
production boundary. The [fixed capture gate](../archive/prototypes/action-capture-prototype.md#run-the-checks)
verifies capture, restoration, composition and replay across the declared suites.

Required CI passed for `46d79087`. Preserve the full native, Node WASM and Chromium
gate inventories for subsequent changes. The
[completion checklist](../plans/action-stamping-tasks.md) tracks later phases.
