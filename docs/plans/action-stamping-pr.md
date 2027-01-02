# Stamping and restoration PR brief

## Title

Record managed writes and restore exact workspace history

## Description

Normal CLI and server writes enroll the workspace and record each action group,
its complete row effects and required image ownership in one transaction. For
example, `kozane init` activates an empty baseline before capturing its namespace
seed. Opening a populated workspace validates its baseline before admitting
shared writes. Unstamped shared writes refuse after enrollment, including through
independent connections.

Workspace recovery reconstructs selected history from exact tagged SQLite rows.
It preserves signed 64-bit integers, finite REAL bits, historical timestamps and
device-local metadata. Initialization, restoration and epoch migration keep
progress and image protection across interruption. Requested inventory repair
runs separately from exact installation.

Taskspace mutations commit local intent before disk work and confirm the observed
result afterward. Image uploads, retained history, staged imports and recovery
bundles transfer protection without a gap. Managed JSON imports capture shared
replacement and requested repair together while preserving destination-local
attachments and authority.

The cleanup removes prototype consumers and obsolete compatibility paths.
Migration 0049 provides persistent capture buffers and triggers. The current
service registry uses contract 1 and action schema 49. Existing migrations,
original stored records and retained compatibility producers keep their identities.

The verification workflow splits source coverage and browser work across jobs
while enforcing complete suite inventories and merged coverage thresholds.
Validation fixtures use independent database copies, and production schema and
receipt processing reduce repeated allocation. Worker failures remain failures
with retained diagnostics. The 15-minute CI target remains open.

The server keeps its database connections open and runs writes in order. The first captured write on a
connection verifies the complete history. Later writes reuse that result while the connection and
protected state are unchanged. At 121 actions, adding a card takes about 22 ms instead of 100 ms. The
board shows most card changes before the server answers and undoes a change that fails. The
[operation latency report](../performance/operation-latency-performance.md) records the measurements and
the remaining cost of a first write.

Recovery publication tests prepare common source evidence once and copy independent
databases, files and metadata for each case. The [documentation index](../README.md)
groups current guides, recovery workflows, plans, performance reports and historical
design notes.

## Compatibility changes

- Clients must provide explicit page metadata. The combined taskspace rename and
  directory-move interface is removed. Directory layout changes retain their CLI
  journal and recovery path.
- Core callers must replace removed record transaction aliases and `composeWrite`
  with captured compositions or caller-owned recording sessions. Read-only and
  device-local attachment helpers retain their documented roles. Follow the
  [API migration guide](../actions/core-write-boundaries.md).
- Unversioned contract 1 APIs replace the development version-suffixed APIs.
  Exactly five filesystem kinds remain local-only. Existing original records are
  preserved without relabeling their contract or schema identities.
- Current action enrollment and activated recovery require schema 49. Unenrolled
  main schema 19 and all twelve supported release-candidate fixture databases
  still upgrade. Recreate workspaces enrolled at unsupported development epochs.
- JSON imports accept formats 7, 8, 9 and 26. Formats 10–25 refuse before destination
  access. Legacy taskspace paths and observations remain supported. Format 26
  requires every current table and column.

The client and core API changes have breaking release notes. All 35 compatibility
cohorts remain unchanged, including their manifests, producer archives and
fixture bytes. Corpus checks cover current-ID views and refusal of earlier-ID
recovery copies. Database upgrades have separate migration tests.

## Review map

| Boundary                           | Implementation and acceptance evidence                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts and captured writes      | [Contract inventory](../actions/action-contract-inventory.md), [execution scopes](../actions/action-execution-scopes.md), [production routing](../actions/action-stamping-production-routing.md) and [source audit](../../packages/kozane/src/action-production-routing.test.ts).                                                                           |
| Exact row capture and installation | [Fixed adapter gate](../testing/verification.md#run-the-capture-gates), [codec checks](../../packages/kozane/src/db/api/action-codec-compatibility.test.ts) and [restoration plan checks](../../packages/kozane/src/services/action-restoration-plan.test.ts).                                                                                              |
| Managed entry points               | [Startup contract](../actions/action-workspace-enrollment.md#normal-application-startup), [service constructors](../../packages/kozane/src/lib/server/service-database.ts) and [startup checks](../../packages/kozane/src/lib/server/workspace-startup.test.ts). Raw adapter embeddings supply trusted capture explicitly.                                  |
| Baselines, recovery and upgrades   | [Workspace recovery](../actions/action-workspace-recovery.md), [enrollment checks](../../packages/kozane/src/db/api/action-workspace-enrollment.test.ts), [production recovery](../../packages/kozane/src/action-workspace-recovery.integration.test.ts) and [released-schema upgrades](../../packages/kozane/src/cli/lib/released-schema-upgrade.test.ts). |
| Filesystem and image evidence      | [Filesystem inventory](../filesystem/action-filesystem-coverage.md), [manifest contract](../actions/action-asset-manifests.md), [managed services](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts) and [production crash checks](../../packages/kozane/src/lib/server/managed-image-crash.test.ts).                                  |
| JSON compatibility                 | [Parser checks](../../packages/kozane/src/cli/lib/db-json/parse.test.ts), [conversion and round trips](../../packages/kozane/src/cli/lib/db-json.test.ts) and [shared import capture](../../packages/kozane/src/cli/lib/db-json/import-action.test.ts).                                                                                                     |
| Write speed and board updates      | [Specification](operation-latency-specification.md), [reuse checks](../../packages/kozane/src/lib/server/verified-state-reuse.test.ts) and [measurements](../performance/operation-latency-performance.md).                                                                                                                                                 |
| Retention and deletion             | [Local retention policy](../actions/action-data-retention.md), [independent image owners](../actions/asset-manifest-retention.md#release-only-the-owners-protection) and [retention evidence](../actions/action-data-retention.md#evidence).                                                                                                                |

Production constructor and routing audits cover the managed entry points,
compositions, maintenance and filesystem boundaries. Former prototype consumers
use production initialization, canonical capture and workspace recovery. The
[historical write inventory](../archive/stamping/action-stamping-write-inventory.md) and archived
prototype design notes preserve earlier implementation context. Fixed adapter
gate paths remain current.

## Validation

On 2026-12-29, the user confirmed that all CI tests passed after
[`e8d15cb5`](https://github.com/kozmof/kozane/commit/e8d15cb5). This is the final
cleanup checkpoint for CL-01 through CL-09. The confirmation covers the previously
pending Chromium and full-matrix gates. No run URL or elapsed time was supplied.
GitHub results were not independently retrieved from this workspace.

The subsequent documentation reorganization and fixture update passed 195 recovery
cases with coverage and 59 documentation and security checks locally. Type checking,
lint, formatting, links and corpus retention also passed. The
[fixture performance report](../performance/ci-bundle-fixtures.md) records measured
comparisons and the complete local rerun.

The operation latency work passed its local source, native and WASM capture, package and release
checks. Some source files needed a second run after the test machine ran out of processes and
temporary space. The [task list](operation-latency-tasks.md#verification-and-release) records the
details. On 2027-01-01, the user confirmed that all CI tests passed after `27f645f9`, including
every browser check. The run took 23 minutes 21 seconds. The user confirmed another passing run the
same day after `841d6d31`. It took 19 minutes 33 seconds and included the new browser test for
editing and moving a card.

The [required workflow](../../.github/workflows/ci.yml) includes package checks,
production audit, native source tests and coverage merging on both configured
Node entries (`24` and `node`), Node WASM capture, browser capture, and application,
client and restoration end-to-end checks. The
[verification guide](../testing/verification.md) describes commands and artifact checks.

Focused local verification before that CI confirmation also passed.

| Scope                       | Local evidence                                                                                                                                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSON compatibility          | 233 native conversion, preparation, staging and capture cases. A complete 166-case conversion coverage run reached 100% parser lines and 98.7% parser branches. Another 35 Node WASM preparation and capture cases passed. |
| Retention                   | 113 deletion, manifest, captured image, epoch and cleanup cases.                                                                                                                                                           |
| Final source audits         | 23 contract inventory, production routing and filesystem cases. Contract consolidation reduced the inventory suite from 25 cases to four, while routing still covers 19.                                                   |
| Upgrades and startup        | 24 cases, including copies of all twelve supported release fixtures, populated main schema 19 and schema 48, enrollment, interrupted startup, custom paths and memory isolation.                                           |
| Packed consumers and corpus | Packed core/client runtime, declarations and browser builds passed. Retention passed for 35 cohorts against 34 historical indexes. The packed corpus passed two same-ID views and 338 earlier-ID envelope outcomes.        |

These local counts describe the recorded focused runs at `d095a942`; they are
not CI totals. The detailed [cleanup evidence](action-stamping-cleanup-tasks.md)
retains earlier failures, fixture fixes and measurements. Local listener denial
prevented a Chromium run here. The user-confirmed CI pass closes that acceptance
check without claiming a successful local browser run.

## Operational limits and follow-up

Interrupted initialization retains its reservation and blocks writes. Inspect
its evidence and run `kozane db migrate` to resume. Changed image hashes, unsafe
paths and unsupported enrolled epochs refuse admission. Filesystem receipts
detect observed changes, but final Node rename and unlink operations cannot
atomically compare file identity against arbitrary external writers.

Recorded action data has no automatic expiry. Editing or deleting a live row can
leave earlier text in baselines, original inputs, executions, effects, recovery
payloads, exports and backups. This release provides no complete text/history
purge, automatic history eviction, compaction or secure erasure guarantee.

Pending and retained image owners do not expire. Explicit host release records
one owner's decision and drops only its protection. Queued image deletion waits
for live references and all active pins to disappear. Ordinary collection may
archive unpinned images after 24 hours while preserving bytes. These cleanup
rules do not establish a deletion deadline or complete erasure. The
[retention policy](../actions/action-data-retention.md) records the supported limits.

Network transport, hub acceptance, spoke reconciliation, conflict handling,
cross-device compaction and coordinated purge remain in
[phases 6–9](action-sync-tasks.md). Begin those after this PR is reviewed and
merged. The last reported CI run took 19 minutes 33 seconds, so the 15-minute
target remains unmet.

## PR state

CL-01 through CL-09 are complete at the user-confirmed `e8d15cb5` checkpoint.
The title, description, compatibility notes, review map and validation record
are prepared locally. Opening or updating the GitHub PR and completing review
and merge remain outstanding. GitHub access is unavailable in this workspace,
so its current PR state has not been verified. No branch was pushed and no PR
was created or updated during this documentation follow-up.
