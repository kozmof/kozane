# action-stamping-and-sync: pre-merge cleanup plan

Target branch: `action-stamping-and-sync`. The latest user-confirmed CI checkpoint is [`e8d15cb5`](https://github.com/kozmof/kozane/commit/e8d15cb5). The user confirmed all CI tests passed on 2026-12-29. No run URL or elapsed time was supplied, and the result was not independently retrieved from GitHub. CL-01 through CL-09 are complete. PR publication or update, review and merge remain outstanding.

Track cleanup progress in the [pre-PR cleanup checklist](action-stamping-cleanup-tasks.md).

Change log:

- 2026-12-11 First version
- 2026-12-13 Reflected the task document restructure (`ad6d50c8`) and migrations 0041–0045
- 2026-12-14 Added "8. Capture trigger design" (replacing temporary triggers with persistent triggers)
- 2026-12-14 Reflected completion of P1-02 to P2-02, contract version 8 and migration 0046
- 2026-12-15 Reflected completion of P2-03, empty workspace enrollment and persistent guards (migration 0047)
- 2026-12-18 Reflected completion of P2-04 and phase 3 (P3-01 to P3-05). No change to migrations, contract versions or corpus
- 2026-12-18 Revised the sync conflict rules in the appendix to have no last-writer-wins exceptions
- 2026-12-18 Added the "hub data is always authoritative" principle and the overlap check to the appendix, and settled the three remaining decisions
- 2026-12-19 Reflected completion of phase 4 (P4-01 to P4-08) and migration 0048
- 2026-12-19 Reflected completion of phase 5 and PR-01. Decided to do all cleanup before opening the PR, and added "9. Pre-PR cleanup plan"
- 2026-12-19 Corrected the sync appendix after review. Added complete deletion-set checks, authoritative scope membership, explicit same-result checks and required verification cases
- 2026-12-19 Added intended-target preconditions for requests that originally made no changes and scoped enforcement of the unreleased corpus-retention exception
- 2026-12-19 Started CL-01 by removing the page-data fallback and duplicate-name status 400 overrides. Remaining compatibility removals stay open in the cleanup checklist
- 2026-12-19 Completed CL-01 with combined rename and V1 lifecycle removal. Retained deletion and layout recovery, narrowed CLI layout readers and recorded the CLI layout decision. Full CI remains in CL-09
- 2026-12-20 Decided not to squash migrations 0020–0048. Redefined CL-06 as removal of intermediate-schema support code and CL-07 as removal of readers for unreleased JSON formats. The corpus stays append-only with no retention exception. CL-05 (contract registry consolidation) stays
- 2026-12-20 Corrected 3.5, 3.6 and 9.3 after checking how the compatibility corpus is used. The corpus checks browser recovery copies and read-only views, not upgrades
- 2026-12-20 Decided to keep all corpus cohorts as they are. Added "10. CI time improvements"
- 2026-12-20 Adopted the revised plan and aligned the task lists. Corrected the CI model to two workers and 16 scheduling slots. CI optimizations remain proposals
- 2026-12-21 Completed CL-02 implementation and focused checks. Removed managed recording options and execution fallbacks, including the legacy application JSON replacement helper required by CL-03. Full CI remains in CL-09
- 2026-12-21 Recorded the user-confirmed full CI pass after `6aaf17f5` in 35m 48s, covering CL-01, CL-02, CI fixes and the selected performance changes. Remaining cleanup and the 15-minute CI target stay open
- 2026-12-26 Resumed CL-03 after measured performance work. Removed the public `composeWrite` alias, moved service composition checks to production capture and added migration guidance for shared writes and caller-owned recording sessions. Other CL-03 removals remain open
- 2026-12-26 Removed the unused server image deletion wrapper. Isolated filesystem fault fixtures refuse managed and recorded databases. Captured production deletion keeps its existing transaction and cleanup boundaries
- 2026-12-26 Removed the public inventory repair service wrappers and their application aliases. The requested repair action calls the shared kernel directly. Standalone Node runner consolidation and other transaction-bound exports remain open
- 2026-12-26 Removed the standalone Node repair runner and its session variant. Image and repair fault checks use public recording sessions and the production image boundary. The enrolled CLI remains the managed repair entry. Other transaction-bound exports remain open
- 2026-12-26 Removed the eleven namespace, layer and partition `*InTx` service exports and their application aliases. Registries use internal handlers. Caller-owned rollback and commit checks use captured recording sessions. Other transaction-bound exports remain open
- 2026-12-26 Removed the nineteen scope, warp, inventory and glue `*InTx` service exports and their application aliases. Registries use internal handlers and CLI result types use retained DB-level methods. Card, card batch, taskspace and record transaction exports remain open
- 2026-12-26 Removed six taskspace transaction exports and `cardBatch.createInTx`. Registered handlers are internal. Input types and DB-level taskspace methods remain. Captured sessions verify taskspace lifecycle, card batches and local bookkeeping under one outer commit. Card service and record transaction exports remain open

- 2026-12-26 Removed eight card placement, move, deletion and squash transaction exports and their application aliases. Registered handlers are internal. Captured sessions retain shared and local rollback. Card creation and editing transaction exports and record transaction exports remain open

- 2026-12-27 Removed the final two card transaction service exports and their application wrappers. All service transaction handlers are internal. Managed card writes retain upload completion. Raw card fixtures refuse managed, enrolled, recorded and recovery databases. Record-level transaction exports remain open

- 2026-12-27 Removed the record-level inventory repair writers from both public record namespaces and application aliases. Requested repair uses the unchanged private kernel. Conflict readers and result types remain public. Other record transaction exports remain open

- 2026-12-27 Removed four scope membership record transaction exports and their application aliases. Scope and card actions use private handlers. DB-level methods, readers and result types remain public. Caller-owned sessions retain membership rollback and retry. Other record transaction exports remain open

- 2026-12-27 Removed layer and partition cascade transaction exports, layer transaction reordering and both composite reassignment transaction exports. Recorded structural actions use private handlers. DB-level helpers, readers and result types remain public. Other record transaction exports remain open

- 2026-12-27 Completed CL-03 implementation and focused verification. Removed the final thirty shared record transaction writers and 48 qualified aliases. Kept read-only stacking and local attachment helpers. Source, WASM, native capture, interruption, packed API and unchanged corpus checks passed. CL-04 through CL-09 remain open

- 2026-12-27 Recorded the user-confirmed full CI pass after `be6988f8`, covering CL-01 through CL-03. CL-09 remains open for final cleanup verification
- 2026-12-27 Selected persistent production recording for CL-04. Add migration 0049 and append its corpus cohort while preserving all existing migrations and cohorts. Prototype removal follows production parity checks
- 2026-12-27 Implemented persistent production recording in migration 0049 with guarded transaction buffers and no per-action schema DDL. Focused native and WASM checks, packed schema-48 enrollment upgrade and the appended schema-49 boundary corpus passed. Browser runtime verification remains pending because the local listener was denied. CL-04 remains open for prototype-dependent tests
- 2026-12-27 Completed CL-04 implementation and focused verification. Removed all three prototype helpers and migrated their remaining consumers to production initialization, canonical capture and workspace recovery. Source, Node WASM, native image and restart checks, acknowledged crash boundaries and packed corpus checks passed. Fixed gate inventories remain unchanged. CL-05 through CL-09 remain open
- 2026-12-27 Completed CL-05 implementation and focused verification. Consolidated the unreleased contracts into contract 1 with the latest lifecycle and namespace-move semantics. Removed version-suffixed public APIs and 21 implementation files. Five filesystem kinds retain explicit local recovery. Source, Node WASM, native host/HTTP, CLI, packed core/client and unchanged corpus checks passed. CL-06 through CL-09 remain open

- 2026-12-27 Completed CL-06 implementation and focused verification. Action schema support starts at 49. Main schema 19 and all 12 copied release-candidate databases upgrade without losing stored rows. Removed intermediate enrollment and recovery epochs refuse without changing their history or authority. Current restoration, interruption, native restart, package and unchanged corpus checks passed. CL-07 through CL-09 remain open
- 2026-12-29 Implemented CL-07 JSON cleanup. Accept formats 7–9 and 26, refuse 10–25 before destination access and remove intermediate table and column gates. Native, Node WASM, CLI, packed packages and unchanged corpus checks passed. Chromium restoration remains blocked by local socket permissions, so CL-07 remains open for that check
- 2026-12-29 Completed CL-08's minimal local retention policy. Keep recorded action data without automatic expiry and expose no complete text/history purge or compaction. Document retained copies, image owner release, cleanup and erasure limits in the PR brief and retention guide. All 113 focused deletion and retention checks passed. Coordinated cross-device purge remains in phase 6
- 2026-12-29 Recorded the user-confirmed full CI pass after `e8d15cb5`. Closed CL-07's Chromium acceptance and CL-09's final matrix verification. Rewrote the PR brief around the final implementation, compatibility changes, review map and retention limits. PR publication or update remains unverified because GitHub access is unavailable. Sync phases 6–9 remain deferred until review and merge

## 1. Assumptions

- The branch is unmerged and unreleased. All published npm versions (`kozane` 0.24.0, `@kozane/core` 0.2.0, `@kozane/client` 0.3.0) were published from main before the branch point.
- Released main databases have no registry or recorded action history. The branch's development databases and retained test producers may contain unreleased contracts. Preserve their stored records and producer bytes without relabeling them. Recreate enrolled development workspaces when testing the reset contract. In the retained corpus databases for schemas 40–48, the history, enrollment and baseline tables were empty when checked on 2026-12-19.
- Old clients are not supported. Browser tabs left open from before an upgrade are out of scope, and no reload prompt will be added.
- Migration of old databases (main's schema 19 and the 0.1.0 rc series) remains supported as data compatibility.

## 2. Current progress

The task document was split into three files in `ad6d50c8`.

- `docs/plans/action-stamping-tasks.md`: working checklist for phases 1–5 (stable IDs P1-01 to P5-05 and PR-01 to PR-03)
- `docs/archive/stamping/action-stamping-progress.md`: snapshot of the implementation history so far
- `docs/plans/action-sync-tasks.md`: phases 6–9 (41 items, not started)

The [pre-PR cleanup checklist](action-stamping-cleanup-tasks.md) tracks CL-01 to CL-09 before PR-02.

The flow is "complete phases 1–5 → PR → sync". A task closes when its production path and acceptance checks are in place (passing a prototype alone does not close it).

| Group   | Done               | Open | Open tasks                                       |
| ------- | ------------------ | ---- | ------------------------------------------------ |
| Phase 1 | 4 (P1-01 to P1-04) | 0    | —                                                |
| Phase 2 | 4 (P2-01 to P2-04) | 0    | —                                                |
| Phase 3 | 5 (P3-01 to P3-05) | 0    | —                                                |
| Phase 4 | 8 (P4-01 to P4-08) | 0    | —                                                |
| Phase 5 | 5 (P5-01 to P5-05) | 0    | —                                                |
| PR      | 1 (PR-01)          | 2    | PR-02 open the PR, PR-03 review and CI follow-up |

Total: 27 done, 2 open (PR-02, PR-03).

Cleanup status: CL-01 through CL-09 are complete at the user-confirmed
`e8d15cb5` checkpoint. CI acceptance closes the previously pending Chromium
and full-matrix checks. The legacy JSON helper, public
`composeWrite` alias, unused image deletion wrapper and standalone repair
runners are removed. Shared service and record transaction writers are internal.
Read-only stacking and local attachment transaction helpers remain public.
DB-level helpers, readers and types remain available. The
[migration guide](../actions/core-write-boundaries.md) and breaking release notes list the
removed APIs and captured composition or caller-owned recording replacements.

CL-03 verification covers source and Node WASM algorithms, action recording and
replay, complete native enrolled-service and CLI suites, repair/import/image
interruption boundaries, packed public APIs and the unchanged compatibility
corpus. The latest user-confirmed full CI pass is `e8d15cb5`, confirmed on
2026-12-29 without a run URL or elapsed time. CL-09 records that final result
separately from the earlier focused local checks.

- Guards became mandatory in P5-05.
- Completed 12/12–12/13:
  - P1-02 Stable bindings (contract version 8 stabilizes namespace move bindings, `db12c102`)
  - P1-03 Replaced the 0019 timestamp fill (migration 0046 requires explicit card timestamps)
  - P1-04 Verified contract reproducibility for all versions
  - P2-01 Persistent capture gate: native, Node WASM and Chromium all pass in CI (`4572336c`). This removed the browser runtime verification blocker. The scope was the verification-only persistent capture (prototype); the production connection was P2-04
  - P2-02 Exact capture and restoration (codec for signed 64-bit integers, REAL bits, NUL characters, blobs and more)
  - P2-03 Trigger order: a policy limiting business triggers to `AFTER` (`core/src/actions/trigger-policy.ts`), and checks that changing creation order gives the same result, confirmed in CI on all three environments (`53246f88`)
- Completed 12/13–12/17:
  - P2-04 Production capture and enrollment (details in `docs/actions/action-workspace-enrollment.md`). Native, Node WASM, browser and package CI passed at `0c7edc3b`
    - `enrollEmptyActionWorkspace`: binds and records a workspace, device and epoch on an empty database. Populated databases are refused (handled in P4-02)
    - Migration 0047: an `action_workspace_enrollment` table and persistent `BEFORE` guards on INSERT, UPDATE and DELETE for the 12 shared tables (39 triggers). In an enrolled workspace, writes from anything other than an active recording handler are refused, including from other connections and after reopening. Unenrolled and older databases keep ordinary transactions
    - After enrollment, transaction-bound shared services require a capture-enabled handler (including services that do not write, `3df7f1c4`)
    - Only origin capture is accepted (rebase and authoritative belong to sync reconciliation). There is no automatic enrollment at startup yet
  - P3-01 Stamped boundaries for all writes: in enrolled workspaces, Node services, CLI root actions, layer creation and rename, label and directory operations, and publicly exported shared record writers are captured automatically (`e9150ae5`, `29869d80`, `8e2b924f`)
  - P3-02 Import and repair: JSON import treats shared replacement, image handoff and repair as one record (`c4816daf`). The legacy local replacement helper refuses writes to enrolled workspaces
  - P3-03 Composition migration: callers that used direct SQL now go through the dispatcher. Writing shared rows with SQL outside core handlers and the trusted import path fails a source check
  - P3-04 Filesystem and sync separation: local-only child actions inside generic compositions or syncable handlers are refused. Restoration keeps local taskspace metadata
  - P3-05 Coverage verification: reconciled against the phase 1 inventory (details in `docs/actions/action-stamping-production-routing.md`)
- Completed 12/17–12/18 (phase 4; main commit `ee94a816`; details in `docs/actions/action-workspace-recovery.md`):
  - P4-01 Workspace and epoch authority: schema 48 (`0048_action_workspace_baselines.sql`) persists validated baselines, ordered restoration selections and immutable run contexts
  - P4-02 Initial baselines for populated databases: restartable capture. Application writes are blocked across connections and restarts until validated activation
  - P4-03 Reconstruction, isolated database validation and exact read-back integrated into the production path
  - P4-04 Trusted restore mode (guards stay active; capture, business triggers and timestamp normalization are suppressed). Also provides the boundary for shared-row replacement inside a caller-owned transaction, for sync reconciliation in phase 9
  - P4-05 Derived data: SQLite maintains indexes and foreign keys, and restored shared rows are authoritative. Inventory repair runs only in an explicit action or a requested epoch batch
  - P4-06 Recovery bundles: checkpoint capture for enrolled workspaces (`edc8d153`) and bundle assembly from one consistent read connected to production
  - P4-07 Epoch transitions and trusted migrate mode: schema, data, migration history and progress commit in atomic batches and resume after interruption
  - P4-08 Verified against the compatibility corpus (schema 48 cohort added), populated database upgrades, corrupt images and interrupted activation
  - The following six commits stabilize tests and tune CI
- The required CI for the phase 4 batch later passed together with phase 5 (from `d4e3dcff` onward)
- Main implementation 12/10–12/12:
  - Recovery activation (migrations 0041–0045)
  - Checkpoint preparation, validation, registration and image retention
  - CLI resume, progress check and origin reconciliation for staged activation
  - Recording sessions (record a multi-step host workflow as one atomic unit)
- Completed 12/18–12/19:
  - P5-01 Filesystem coverage audit (`bfd4db99`). An unjournaled CLI marker correction was found and is now recorded
  - P5-02 to P5-04 Asset manifests integrated into production, image references, manifests and staging completion committed together, cleanup races and crashes verified
  - P5-05 Mandatory guards (`d667b06b`). Shipping defaults use production capture, enrollment and stamped routing. `openServiceDb` and `getServiceDb` validate and activate enrollment before returning a writable connection
  - PR-01 Checkpoint review. No opt-in capture dependency remains in the normal write path
- All CI passed from `d4e3dcff` onward (per the task document). The PR title and description are ready in `docs/plans/action-stamping-pr.md`, and the PR has not been opened
- The PR materials do not include this cleanup plan (registry consolidation, compatibility removal and related cleanup). They state that prototype fixtures and low-level unenrolled adapters "retain their explicit roles"

### Timing of the cleanup (decided)

All cleanup (everything in sections 3 and 5) happens before opening the PR (before PR-02). See "9. Pre-PR cleanup plan" for the order and verification.

## 3. Cleanup before merge

Follow the order in section 9.

### 3.1 Registry consolidation

- Merge contract versions V1–V8 (`contracts-v*.ts`, `composition-v*.ts`, `registry-v*.ts`, `service-registry.ts`) into one and restart it as version 1.
- Where the same kind has different meanings, use the latest (V8) meaning.
  - Taskspace lifecycle: shared database operations, not the V1 local-only behavior.
  - Namespace move bindings: the method stabilized in V8.
- Switch production code to the consolidated registry.
  - `db/service-actions.ts`, `db/taskspace-label-action.ts`, `db/taskspace-exact-creation-action.ts`
  - `cli/lib/reference-action.ts`, `cli/lib/inventory-repair-action.ts`, `cli/lib/db-json/action-import-execution.ts`
- Switch the client's `operation-kinds.ts` (currently type-checked against `ActionKindV3`) to the consolidated type.
- Keep `contract_ver` persistence and version-based registry selection for future changes.
- Delete tests that check per-version differences, or replace them with tests for the final behavior.

CL-05 is complete. One contract numbered 1 declares all current shared kinds and
exactly five local-only filesystem kinds. Public factories and types are
unversioned. Namespace moves use destination/name allocation paths for every
missing partition or layer. Original contract numbers and bindings remain
immutable. The consolidated registry refuses unsupported intent versions;
generic catalogs retain future version selection. The
[cleanup evidence](action-stamping-cleanup-tasks.md#consolidate-contracts-and-formats)
and [API migration guide](../actions/core-write-boundaries.md#replace-version-suffixed-action-apis)
record the behavior and verification. CL-06 narrows schema admission to schema 49 and future bundled action schemas.

### 3.2 Removing compatibility for old clients

- The whole taskspace combined rename path:
  - The compatibility `PATCH` in `routes/[namespaceId]/api/taskspaces/[taskspaceId]/+server.ts`
  - `renameTaskspace` with directory movement
  - The legacy combined rename journal and its recovery
  - `db/managed-taskspace-rename-action.ts`
- The V1 local-only taskspace lifecycle handlers
- Small compatibility behaviors such as the read-only fallback (`lib/client-session.ts`)
- HTTP error compatibility mappings (after confirming the current client does not depend on them)
- Note this as a breaking change for `@kozane/client` in the release notes

CL-01 is complete. The first batch removes the read-only page-data fallback and the status 400 overrides for duplicate layer and partition names. The second removes the combined rename endpoint, journal and recovery branches, obsolete rename wrappers and V1 local-only lifecycle declarations. Shared lifecycle handlers now use the consolidated contract 1. Current loaders supply explicit client metadata, and current clients recognize the conflict header and status 409. Standard HTTP status fallback and resource-specific error wording remain supported. Directory movement uses `kozane doctor --fix`. The UI changes labels only. The [cleanup checklist](action-stamping-cleanup-tasks.md) records acceptance evidence and the user-confirmed full CI pass after `6aaf17f5`. Final cleanup verification remains required by CL-09.

### 3.3 Keep migrations 0020–0048 and remove intermediate-schema support (decided not to squash)

Migrations 0020–0048 stay as they are. Squashing was dropped for these reasons.

- Rebuilding 29 migrations by hand risks losing data migrations and handwritten DDL (deferred foreign keys, checks, partial unique indexes and more). That was the biggest risk in the cleanup.
- Retained migration files preserve the schema against which phase 1–5 checks ran. Rerun affected checks after code cleanup and record final CI evidence under CL-09.
- No corpus replacement, retention checker exception or branch history rewrite is needed.
- The cost of keeping them is small. Released migrations are immutable files, and a new database runs bundled migrations in order.

Contract versions are different. Recorded history is replayed with the contract version it was recorded with, so released contract versions must be maintained forever. Registry consolidation (CL-05) therefore stays.

Action enrollment starts at schema 49. Unenrolled databases from main schema 19 and the supported 0.1.0 release candidates still upgrade through the bundled migrations.

- The consolidated `service-registry.ts` admits schema 49. Its `actionSchemaVersions` policy derives supported indices from bundled migrations starting at 49, so future releases retain support for released enrolled schemas.
- Managed startup and workspace maintenance use that same policy for normal enrollment and activated recovery. Pending maintenance rechecks its source epoch before resuming. Development epochs before schema 49 are refused without replacing their stored history or authority.
- Recreate development databases enrolled at removed intermediate epochs. The [enrollment guide](../actions/action-workspace-enrollment.md#normal-application-startup) describes this boundary.
- Keep trusted migrate mode, durable transition progress, isolated preparation, activation and selected restoration. Future schema upgrades need this protocol.
- [Startup checks](../../packages/kozane/src/lib/server/workspace-startup.test.ts) cover populated main schema 19 upgrades and current enrollment. [Released-schema upgrade checks](../../packages/kozane/src/cli/lib/released-schema-upgrade.test.ts) migrate copies of all 12 databases across the four supported 0.1.0 release-candidate cohorts. These are separate from the unchanged corpus compatibility gate.
- The combined rename removed in CL-01 may leave traces in migration 0023. Code refuses obsolete intents, so no migration is added for it.

### 3.4 JSON export format: stop reading unreleased versions

- Keep the current format number (`EXPORT_VERSION = 26` in `cli/lib/db-json/format.ts`). Do not renumber.
- Readers now accept versions 7–9 (main and earlier) and 26. Unreleased versions 10–25 refuse before reading rows or opening the destination.
- `TABLE_ORDER` now groups local tables at supported format 26. `COLUMNS_SINCE` retains only the inventory fields added in format 9.
- Formats 7–9 still split taskspace paths and observations into `taskspace_local` without changing the caller's dump.

### 3.5 Compatibility corpus: keep as is

How the corpus is used (`scripts/compatibility/run-corpus.mjs`, `scripts/restoration-harness/`, `pnpm check:core-package`):

- Each cohort holds SQLite databases produced with the packed public core package and a `manifest.json` with the producer archive (`producer.tgz`), database hashes, migration ID and recorded view outcomes.
- A cohort with the current migration ID is opened read-only in wasm memory. The candidate's view outcomes must match the recorded ones, and no writes may occur. With `--client`, the packed `@kozane/client` is checked the same way.
- A cohort with an earlier migration ID is wrapped as a browser demo recovery copy (the `kozane-demo:session` envelope), and `decodeRecovery` must refuse it as `incompatible`. These cohorts are not upgraded through migrations.
- `pnpm test:restoration-harness` restores the current-ID selections under Chromium and compares the view outcomes.
- `retention.mjs` checks that database bytes and hashes are unchanged and that the index is append-only.
- `planCorpusCompatibility` fails a release check when no cohort has the current migration ID. That is why the branch added one cohort per migration.

Decisions:

- Keep all 35 cohorts, including `core-0.2.0-migration20-wasm` to `core-0.2.0-migration49-wasm`. The schema-49 cohort was appended during CL-04. The append-only policy stays intact, and `scripts/compatibility/retention.mjs` is not changed.
- The intermediate cohorts only repeat the "earlier ID is refused" case. No released demo ever saved recovery copies with those migration IDs, so they add little coverage, but they are harmless.
- Removing intermediate-epoch code (3.3) does not affect the corpus, because the corpus does not check upgrades or epoch transitions.
- Migrations are not squashed, so every future migration still needs one new cohort with its migration ID.

### 3.6 Verification

- The compatibility corpus does not verify upgrades. Verify upgrades with the existing upgrade checks (the P4-08 populated database upgrade checks and the migration tests), from main's schema 19 databases and the supported 0.1.0 rc databases to the current schema (currently 49).
- Confirm that enrollment, restoration and epoch transitions work at schema 49 after the intermediate-schema code is removed.
- Confirm that JSON imports of versions 7–9 and 26 succeed and versions 10–25 are refused with a clear message.
- Run the corpus checks unchanged: current-ID view outcomes with packed core and client, refusal of earlier-ID recovery copies, and Chromium restoration.
- Run the fixed capture gates (native, Node WASM, browser) end to end.

## 4. Making guards mandatory (ending opt-in)

Done in P5-05 (`d667b06b`). All tasks and verification for phases 1–5 have passed.

## 5. Removals after guards are mandatory (done before the PR)

Guards are now mandatory, so remove these before opening the PR, following the plan in section 9.

- Opt-in branches: optional arguments such as `recording?` in the HTTP and CLI wrappers, and paths that do not record. Keep the explicit `@kozane/core/actions` boundary published for portable embeddings that supply their own capture and recovery host (`docs/actions/action-execution-scopes.md`)
- Write entry points that bypass actions. CL-03 removes `composeWrite`, replaces image maintenance uses with explicit local transactions and removes the unused image deletion wrapper. All shared service and record transaction writers are internal. Read-only stacking and local attachment transaction helpers remain public
- Record removal of published exports as an `@kozane/core` breaking change in release notes. Existing exports include `records.cardUpdate.updateCardInTx` through `@kozane/core/database`. List each removed export and document how callers migrate to the supported action boundary while preserving caller-owned transaction needs.
- Test-only prototypes: `test-utils/action-capture.ts`, `action-epochs.ts` and `action-initialization.ts`. The original inventory counted 108 direct and indirect test consumers; CL-02 and CL-04 migrate them to production protocols before removing the helpers
- Merge duplicate implementations:
  - JSON import: the production path became captured in P3-02. The legacy application local replacement helper was removed in the final CL-02 batch. Conversion-only fixture setup remains under `test-utils`
  - Inventory repair: standalone Node runner removed. Keep the enrolled CLI path and public captured action dispatch

The fill behavior of the 0019 trigger `card_stamp_missing_timestamps`, originally listed here, was already replaced with refusal in P1-03 (migration 0046).

## 6. What stays

- The consolidated registry and the contract version mechanism
- Migration of old databases and the compatibility corpus
- Filesystem operation recovery (`taskspace recover`, image upload recovery)
- Legacy handling in the taskspace layout (`cli/lib/taskspace-layout.ts`)

## 7. Open questions

- Directory movement uses the CLI layout journal through `kozane doctor --fix`. The UI changes labels only. This is sufficient for the stamping PR (decided in CL-01).
- Should local-only kinds stay in the consolidated registry? (Decide together with the phase 3 "separate filesystem handlers from syncable handlers" work.)
- Local retention is decided in CL-08. Keep recorded action data without automatic expiry and provide no complete text/history purge or compaction in this release. Edits and deletions can leave earlier content in baselines, inputs, effects, recovery files and backups. Image owner release drops only one protection. See the [retention policy](../actions/action-data-retention.md) and PR operational limits. Cross-device compaction and coordinated purge remain in phase 6. The conflict rules are "no overlap: apply both; overlap: first writer wins; same result: success", with no last-writer-wins exceptions and hub data always authoritative. The overlap definition is also decided (see the appendix).
- Cleanup timing: decided to do all of it before opening the PR (section 9). Track CL-01 to CL-09 in the [cleanup checklist](action-stamping-cleanup-tasks.md).
- Persistent recording was selected on 2026-12-27. Migration 0049 replaces temporary recording objects while preserving the existing migration history. See 8.4.

## 8. Capture trigger design

### 8.0 Setup before migration 0049 (as of 2026-12-19)

Migration 0047 added persistent `BEFORE` guards. Before migration 0049, capture combined two mechanisms.

| Role                | Mechanism                             | Scope                                                                                                         |
| ------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Refusal (guard)     | Persistent triggers (0047, 12 tables) | All connections to an enrolled workspace. Refuses writes from anything other than an active recording handler |
| Recording (capture) | Temporary triggers (8.1)              | Only inside the recording transaction. Collects before and after rows into a temporary store                  |

Code also requires a capture-enabled handler for shared services after enrollment (SQL guards cannot see services that do not write). Since phase 3, Node services and CLI root actions run with capture hooks automatically in enrolled workspaces.

### 8.1 Capture with temporary triggers (the recording part)

Before migration 0049, `createActionHistoryCaptureHooks` in `packages/core/src/actions/history-capture.ts` ran in this order within one transaction.

1. Transaction begins (one transaction owned by the host)
2. Root action starts (`enter`)
   - Read the current shared rows as the baseline (`baselineRows`)
   - Create two temporary tables (execution state and a temporary effect store)
   - Create `TEMP TRIGGER`s (`BEFORE`) for INSERT, UPDATE and DELETE on each of the 12 shared tables (`kozane_action_capture_<table>_<I|U|D>`)
   - Write a recording marker to `action_capture_scope`
3. Handlers run
   - Child action `enter` and `leave` update the marker for the running action
   - On every shared-table write, a trigger appends the full before and after rows in tagged form to the temporary store
   - Writes without a marker and primary key changes are refused
4. Completion (`complete`)
   - Verify there are no gaps in the ordering, among other checks
   - Drop the temporary triggers and tables
   - Publish to durable history (`publishOriginActionHistory` for `origin`, `publishLaterActionHistory` for `rebase` and `authoritative`)
   - Clear the marker in `action_capture_scope`
5. Commit. On failure, rollback removes everything, including the temporary trigger DDL

A hook can be used for only one transaction. Since phase 3, enrolled workspaces use it in production paths such as Node services, CLI root actions, JSON import and image capture.

### 8.2 Why temporary triggers are used

Facts stated in the docs:

- `action-history-storage.md`: schema 40 only adds history tables. It installs no application capture triggers and performs no workspace enrollment or sync.
- `action-stamping-progress.md`: opt-in hooks collect effects only inside the transaction that owns them. Workspace enrollment, persistent guards and default routing were not yet complete.
- `action-capture-prototype.md`: persistent capture (`capture_*` tables and guards) exists only in the prototype on test databases (`test-utils/action-capture.ts`).

Inferences from the above (the docs do not state these as reasons):

1. Persistent triggers refuse every write without a recording marker. That would break write paths not yet migrated, so they could not be installed before enrollment (P2-04) and mandatory guards (P5-05).
2. Temporary triggers are per connection and per transaction and disappear on rollback. They do not affect other connections or unrecorded writes, which suits partial opt-in trials.
3. They leave the schema manifest, migrations and compatibility corpus unchanged. Snapshot and restoration validation refuse temporary schema objects, so they cannot leak in either.
4. Triggers are dropped before publication, so the publication itself is not recorded as an effect.

### 8.3 Costs of temporary triggers

- Every root action creates and drops two temporary tables and 12 tables × 3 temporary triggers (DDL).
- At start, shared rows are read as the baseline (cost grows with data size).
- Schema changes force prepared statements to be rebuilt.

These costs matter when applied to every write all the time, so this approach is not suited to always-on production capture.

### 8.4 Persistent recording replacement

- The refusal (guard) part became persistent in 0047. Trusted modes (`restore`, `migrate`) were implemented in P4-04 and P4-07.
- The user selected persistent recording for CL-04 on 2026-12-27. Migration 0049 installs two transaction buffers, 36 shared-table capture triggers and six buffer guards. Existing baseline, attribution, ordering, schema and publication integrity checks remain.
  - Persistent capture removes the per-action creation and dropping of temporary triggers and tables (the costs in 8.3).
  - The persistent capture gate passed CI on native, Node WASM and Chromium in P2-01.
  - Triggers match the buffer context to `action_capture_scope` and append tagged row images only for the active record handler. Trusted restore and migration modes retain their separate authority checks.
  - Buffer identity and effects remain protected during handlers. Cleanup requires completed canonical publication. Exact buffer receipts also detect publication callback changes. Buffers clear in the same transaction as history publication and remain empty between roots.
- Retain the full `baselineRows` read. Removing it requires independent correctness evidence.
  - Consecutive writes on one kept connection now reuse the rows an earlier write verified. The [operation latency specification](operation-latency-specification.md#verified-state) defines the conditions and the evidence. Every other write keeps the full read.
- How to include them in migrations:
  - Migrations are not squashed, so the persistent guards stay in 0047.
  - Migration 0049 updates current enrollment admission and restore guards without editing migrations 0020 through 0048. Append a schema-49 corpus cohort while preserving existing producer bytes.
- Per-root temporary schema creation and dropping have been removed from `createActionHistoryCaptureHooks`. CL-04 also removes all three prototype helpers after migrating their remaining consumers to canonical history and production workspace recovery.

## 9. Pre-PR cleanup plan

### 9.1 Policy

- Do everything in section 3 (registry consolidation, compatibility removal, intermediate-schema code, unreleased JSON readers) and section 5 (removals after mandatory guards) before opening the PR. Migrations are not squashed (3.3).
- Reason: guards are now mandatory, so after a release, user workspaces get enrolled and contract versions start to be recorded. Contract consolidation is impossible after that, and every recorded version must be maintained forever. It also avoids asking PR reviewers to review code that will be deleted later.
- No records are lost by consolidating (confirmed with the schema 40–48 compatibility corpus).

### 9.2 Order

Remove what will be removed first, then consolidate what remains.

Use the [cleanup checklist](action-stamping-cleanup-tasks.md) to record completion and evidence.

| ID    | Work                                                                                                                                                                                                                                                                                            | Section  |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CL-01 | Remove compatibility for old clients (combined rename `PATCH`, directory movement in `renameTaskspace`, legacy combined rename journal and recovery, `managed-taskspace-rename-action.ts`, V1 local-only taskspace lifecycle, small compatibility behaviors, HTTP error compatibility mappings) | 3.2      |
| CL-02 | Remove opt-in branches from managed hosts (optional arguments such as `recording?`). Keep the explicit boundary for portable embeddings                                                                                                                                                         | 5        |
| CL-03 | Clean up write entry points that bypass actions (`composeWrite`, exported `*InTx` functions) and merge duplicate implementations (legacy local replacement helper, standalone inventory repair runner). Record published core API removals as breaking changes and provide migration guidance   | 5        |
| CL-04 | Remove test-only prototypes (`test-utils/action-capture.ts`, `action-epochs.ts`, `action-initialization.ts`). Migrate all direct and indirect consumers to production protocols; the original inventory counted 108 files                                                                       | 5        |
| CL-05 | Merge contract versions V1–V8 into one, restarting as version 1. Also rename public APIs whose names include a version (such as `createServiceActionRegistryV3` and `composeActionsV3` in `@kozane/core/actions`)                                                                               | 3.1      |
| CL-06 | Keep migrations 0020–0048 (no squash). Remove intermediate-schema support code (schema lists, schema 44/47 epoch handling in startup and maintenance, intermediate epoch upgrade tests)                                                                                                         | 3.3      |
| CL-07 | Stop reading unreleased JSON export formats 10–25 (keep 7–9 and the current 26). Keep the compatibility corpus as is                                                                                                                                                                            | 3.4, 3.5 |
| CL-08 | Decide a minimal retention and purge policy and record it in the operational limits of `docs/plans/action-stamping-pr.md`                                                                                                                                                                       | 7        |
| CL-09 | Verification and record updates (9.3)                                                                                                                                                                                                                                                           | 3.6      |

### 9.3 Verification

The user confirmed all CI tests passed after `e8d15cb5` on 2026-12-29. This
closes CL-09 and includes the Chromium checks blocked by local socket permissions.
No run URL or elapsed time was supplied. The earlier `6aaf17f5` pass took 35m 48s
and covered CL-01 and CL-02. It is a separate historical timing observation.
The following acceptance inventory is complete through the final user-confirmed
CI result and the focused evidence recorded in the cleanup checklist.

- Rerun the full CI (native, both Node versions, Node WASM, browser capture and end-to-end, packages, coverage).
- Redo the P4-08 checks: compatibility corpus, populated database upgrades, restoration constraints, corrupt images and interrupted activation.
- Confirm with the existing upgrade checks (not the corpus) that main's schema 19 databases and supported 0.1.0 rc databases upgrade to the current schema (currently 49), and that enrollment, restoration and epoch transitions work at schema 49 after removing intermediate-schema code.
- Confirm that JSON imports of versions 7–9 and 26 succeed and 10–25 are refused.
- Rerun the current 23 contract, production routing and filesystem audit checks. The earlier 44-case count included contract variants removed during consolidation.
- Run corpus retention and package verification with the unchanged corpus (current-ID view outcomes, refusal of earlier-ID recovery copies, Chromium restoration).
- Update the evidence in `docs/plans/action-stamping-tasks.md`, the validation record and review map in `docs/plans/action-stamping-pr.md`, and migration numbers and version names in the docs.

### 9.4 Risks and notes

- This makes large changes after CI passed through phase 5, so opening the PR will take longer.
- CL-04's original inventory counted 108 direct and indirect consumers. Migrations span CL-02 and CL-04; the final import audit must find no remaining consumers of the removed helpers.
- Local databases enrolled at an intermediate schema with branch builds during development may stop opening after the intermediate-epoch code is removed. Recreate them.
- `@kozane/client` gets a breaking change (CL-01). Removing published core APIs also breaks `@kozane/core` callers (CL-03). Cover both packages in release notes and provide migration guidance for the removed core exports.

## 10. CI time improvements

The user selected a 15-minute target for all required checks. After `6aaf17f5`, the user confirmed that all CI checks passed in 35m 48s. The target remains unmet. Collect per-job, queue and setup timings from several complete passing runs to identify the remaining critical path.

Reported timings from the [earlier failed CI run](https://github.com/kozmof/kozane/actions/runs/50779490755) include a source shard at 49m 59s, WASM at 46m 43s and browser capture at 29m 43s. Some jobs stopped early, so those job durations do not establish a complete passing baseline.

Track the [CI time work](action-stamping-cleanup-tasks.md#ci-time-proposals) separately from CL-01 through CL-09. CI-02 and CI-03 are implemented and covered by the passing checkpoint. The first batch also batches live schema introspection, reuses pure SQL normalization and the frozen canonical expectation, and uses four bounded WASM forks and two browser capture pages per job. The current Node matrix, job count and verification guarantees remain in force. CI-01 and CI-09 remain open for measurement and performance validation.

### 10.1 Investigate source-tests shard 1

- `balanceSourceSuites` sorts suites by duration and assigns them to sixteen execution lanes. It groups those lanes into eight two-worker shards and runs the longest estimated files first. Cached durations and file-size estimates determine the cost. The timing cache starts a new generation after the suite split and scheduling change.
- The coverage runner in `scripts/check-source-coverage.mjs` retains `--maxWorkers=2`. Use half the summed duration as an idealized two-worker estimate.
- A single file runs on one worker from start to finish. Shard 1 can never finish sooner than its longest file.
- The larger of half the summed duration and the longest file is a lower bound on a shard's execution time. Scheduling, setup, coverage and memory pressure can increase it. The bound alone does not establish which shard finishes last.

The recovery-staging suite is split into six files containing the same 84 cases. Shared helpers live in `test-utils/action-history-recovery-staging.ts`. Canonical source data is prepared once per suite and copied for each case, while databases, files, publication and validation remain independent. Compare the per-suite timings in `source-results-*` with each shard's observed elapsed time before splitting another file.

### 10.2 Proposals to measure

1. Measure the six recovery-staging suites and verify all 84 cases pass. Compare added setup costs and the longest file with the previous single-suite result.
2. Measure worker-aware source balancing with the current two-worker budget. Treat the larger of "sum ÷ 2" and "its longest file" as a lower bound. Compare complete CI runs before changing the worker budget further.
3. Run heavy jobs on one Node version for pull requests. One run has 35 jobs (16 source-test shards, 2 each of package-checks, source-plan, wasm and verify, 4 browser-capture, 1 browser-build, 5 browser-tests and browser-e2e). When source-plan finishes, 21 jobs become eligible together, alongside any package and WASM jobs still running. Compare observed queue times with the repository's actual concurrency limit before attributing delay to queueing.
   - Run source-tests with coverage and verify on Node 24 only.
   - On the newest Node, run package-checks and wasm, or run source tests without coverage.
   - Run the full newest-Node matrix on pushes to main or on a schedule.
     The coverage-on-Node-24 option reduces the matrix to about 25 jobs. Running source tests without coverage on the newest Node retains those shard jobs. A reduced PR matrix changes coverage policy, so define pre-merge validation for both Node versions before adopting it.
4. Evaluate a Playwright browser cache or a matching official container image. Nine jobs run `playwright install --with-deps chromium`. Measure their setup times and the savings from each option.
5. Raise workers for the restoration browser tests. They run with `workers: 1` in three jobs. If they are on the critical path, benchmark two workers before trying four. Measure memory use and preserve per-case isolation.
6. Build packages once. package-checks (`pnpm verify --package-checks-only`) and browser-build (`pnpm build:packages`) both build packages. Sharing one build as an artifact removes the duplicate.
7. Fetch full history only where needed. The corpus retention check runs in package-checks and browser-build. browser-capture and browser-tests may not need `fetch-depth: 0`. The effect is small because `.git` is about 20 MB.

Additional shards cannot reduce a single file's execution-time floor. Measure splitting and balancing for multiple workers before increasing shard count.

### 10.3 Verification

- After each change, compare the per-job durations and queue times of several runs with the current runs.
- Keep the guarantees in `docs/testing/verification.md`: every source test file runs exactly once, the global coverage thresholds hold after merging, and the fixed native, Node WASM and browser capture inventories have no skipped or missing tests. Keep the current Node matrix unless its verification policy is explicitly revised.

## Appendix: sync conflict rules (proposal)

### Policy

Use these three rules without last-writer-wins exceptions.

1. No overlap. Apply both.
2. Overlap. The side confirmed first at the hub wins. Refuse the later root and move it to recovery with its reason and content kept.
3. Same result. Treat an already-satisfied requested result as success. Examples include adding to the same stack or changing to the same label. Check this explicitly before declaring an overlap.

### Definitions that avoid exceptions

- Check overlap per field. Different fields on the same card, such as position and text, can both be applied. Preserve hub values outside the requested changes.
- Hub data is always authoritative. An operation that has not seen data on the hub must not destroy it.
- Compare content against the operation's base rather than the global `hub_seq`. A changed value that returned to its before-value counts as no overlap. An already-satisfied requested result also counts as no overlap. When a user resolves a conflict, the hub state at resolution becomes the new base.
- Use recorded `before_image` and `after_image` values to classify requested changes. For multiple effects on the same target within a root, account for execution order and intermediate writes. Do not compare every intermediate image independently against the initial hub state.
  - UPDATE. For each changed conflict-relevant field, accept the current hub value if it equals either the requested after-value (already satisfied) or the before-value (safe to apply). Any other value is an overlap. Do not overwrite unrelated hub fields with the full recorded row.
  - INSERT. An absent row is safe to insert. An existing row with the same key is already satisfied only if its conflict-relevant values match the requested row. Different contents are an overlap. Matching names under different IDs do not permit merging identities.
  - DELETE. An absent row is already satisfied. A present row must match the recorded before-image before it can be deleted. Parent deletion also requires the complete deletion-set check below.
- Effects alone do not describe every intended target. A request to add an existing scope membership or remove an absent one can produce no row effects. The sync submission contract must durably record the before-state and desired result for these intended targets when recording the request, including row presence or absence. Freeze these preconditions with the submitted root. Do not infer them later from hub state or treat missing effects as permission to write.
- Check intended-target preconditions even when the origin execution changed no rows. If the hub still has the desired result, accept that target without writing. If the hub differs from both the recorded before-state and desired result, refuse the root. For an origin no-op, before-state and desired result are equal, so a different hub state is an overlap. For example, adding an existing membership must not recreate it after a hub-confirmed removal. Apply the same rule to fields assigned their existing values.
- Validate the complete candidate mutation footprint against the intended targets and their preconditions for every action, including inserts and updates. Refuse unaccounted-for mutations introduced by changed replay branches. The deletion-set check below also protects descendants and references absent from the original footprint. Recording and checking intended-target preconditions is required sync work in phases 6–9.
- Compare the complete expected and actual deletion sets, including foreign key cascades. The expected set comes from the origin effects. Determine the actual set from the current hub state inside the root's transaction. Any additional row is an overlap, even if every recorded before-image matches. Missing expected rows may be already-satisfied deletions. Validate the before-images of all remaining rows. Apply the same protection to reference changes caused by deletion, such as clearing a card's taskspace link.
- Accept or refuse the whole root atomically. Already-satisfied effects do not make a partially conflicting root successful. Validate remaining effects, dependencies and domain constraints before acceptance. Use a root savepoint for candidate replay and roll back every candidate write on refusal. Keep already-satisfied effects from producing duplicate writes or side effects.
- Scope membership remains authoritative shared data. Manual changes and frame-driven changes both use `scope_rel` and the same membership APIs. There is no stored provenance that separates them. Apply the same conflict checks to both and preserve recorded membership during restoration. Do not rebuild membership from geometry after replay. Excluding automatic membership would first require a separate design for provenance and deterministic reconstruction that preserves manual links and removals.
- Rebuild only values that are deterministically derived from authoritative shared data. P4-05 does not authorize rewriting authoritative membership rows.
- Timestamps use recorded bindings. Values such as `updated_at` reproduce what was recorded when a mutation is applied and are excluded from the desired-result comparison. An already-satisfied operation preserves the hub timestamp without an extra write.
- Do not automatically choose another free slot, merge scopes with the same name or reassign move targets. Refuse instead.

### Costs and mitigations

- Visual values that were last-writer-wins candidates (position, size, `z_index`, layer order, frame and warp positions) also refuse the later side when both change the same target.
- Handle this in the UI, without adding exceptions to the rules. For example, show "Moved on another device" and let the user redo their change in one step.
- Always keep refused text for recovery.

### Matrix

The same-result check applies to every target below before an overlap is declared. Accept the whole root only after all remaining checks pass.

| Target                                                            | Overlap unit                                                        | No overlap                                                                                          | Overlap                                                                                                                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Card text                                                         | The card's text field                                               | Apply both                                                                                          | Refuse the later one. Keep the text for recovery                                                                                              |
| Card position and size                                            | The card's position and size                                        | Apply both                                                                                          | Refuse the later one                                                                                                                          |
| Card `z_index`                                                    | The card's `z_index`                                                | Apply both                                                                                          | Refuse the later one                                                                                                                          |
| Moving a card between partitions or layers                        | The card's parent                                                   | Apply both                                                                                          | Refuse the later one (also refuse if the target is gone)                                                                                      |
| Inventory slot                                                    | Slot                                                                | Apply both                                                                                          | Refuse the later one                                                                                                                          |
| Stack and unstack                                                 | The card's stack                                                    | Apply both                                                                                          | Refuse the later one (adding to the same stack is success)                                                                                    |
| Glue membership                                                   | The card's group                                                    | Apply both                                                                                          | Refuse the later one (adding to the same group is success)                                                                                    |
| Scope membership (`scope_rel`, manual and frame-driven)           | Card and scope pair (one row)                                       | Apply both                                                                                          | Check before and desired values for the same row key. Refuse an incompatible change. An already-present add or already-absent remove succeeds |
| Scope name (unique in the workspace)                              | Name                                                                | Apply both                                                                                          | Refuse the later one                                                                                                                          |
| Partition and layer names                                         | Name within the namespace                                           | Apply both                                                                                          | Refuse the later one                                                                                                                          |
| Default namespace, partition and layer                            | The default setting                                                 | Apply both                                                                                          | Refuse the later one (the same setting is success)                                                                                            |
| Layer order (`position`)                                          | Order within the namespace                                          | Apply both                                                                                          | Refuse the later one                                                                                                                          |
| Scope frame (`scope_area`)                                        | The frame's position and size                                       | Keep both                                                                                           | Refuse the later one                                                                                                                          |
| Warp                                                              | The warp's position                                                 | Create both                                                                                         | Refuse the later one. The number is derived from ID order and is not a conflict target                                                        |
| Taskspace label                                                   | Label                                                               | Apply both                                                                                          | Refuse the later one (the same label is success)                                                                                              |
| Card deletion and edit                                            | Card                                                                | —                                                                                                   | First writer wins (if the deletion came first, refuse the edit; if the edit came first, refuse the deletion)                                  |
| Deleting a parent (namespace, partition, layer) and work under it | Complete expected and actual deletion footprint, including cascades | Apply when all remaining affected rows match the expected footprint                                 | Refuse extra affected rows or incompatible before-images. If the hub confirmed the deletion first, refuse edits under it                      |
| Deleting a scope or taskspace and adding references               | Scope or taskspace                                                  | —                                                                                                   | First writer wins                                                                                                                             |
| Squash and editing the source card                                | Source card                                                         | Apply both                                                                                          | Refuse the later one                                                                                                                          |
| `updated_at`                                                      | Not a target (binding)                                              | Reproduce the recorded value for an applied mutation. Preserve the hub value when already satisfied | Reproduce the recorded value for an applied mutation. Preserve the hub value when already satisfied                                           |

### Overlap decisions

From the "hub data is always authoritative" principle and the overlap definition above:

1. Compare the complete deletion footprint under a parent.
   - Origin effects record the rows removed by the original deletion, including cascades (verified in P2-03). They cannot record descendants or references added later on the hub.
   - Determine every row that candidate replay would remove or change on the hub. Compare its keys and before-images with the expected footprint before accepting the root.
   - For example, if an offline namespace deletion recorded card A but the hub has since added card B under that namespace, refuse the deletion. Matching the namespace and card A alone is insufficient.
   - Refuse any additional affected row or incompatible change to an expected row. Already-absent rows can count as satisfied deletions if the remaining root checks pass.
   - If the hub confirmed the deletion first, refuse later edits whose targets no longer exist.
2. Apply the same rules to manual and frame-driven scope membership.
   - `scope_rel` stores a card and scope pair as one row. Both sources use the same stored representation and membership APIs.
   - Check the requested presence or absence first. Add with add and remove with remove succeed without duplicate writes. Otherwise compare the before-state and refuse an incompatible change.
   - Preserve manual memberships for cards that cross no frame boundary. Do not replace recorded membership with a geometry-derived set.
3. Keep warp numbers as values derived from ID order.
   - Numbers are not stored. They are computed at display time from the order of warp IDs (uuidv7, a binding made when the spoke created the warp) in `core/src/api/warp.ts`.
   - Clients with the same set of IDs get the same numbers. The hub decides the set, so this does not break the "hub is authoritative" principle.
   - A warp created offline can slot in after sync and shift the numbers. CLI operations that take a number convert it to an ID when recording, so replay never deletes a different warp.
   - Only if shifting numbers is unacceptable, consider having the hub assign and store an order key at confirmation (this adds a stored column and a value decided outside bindings).

### Required sync verification

These are acceptance cases for phases 6–9. They do not imply sync is implemented in the stamping PR.

- Delete a parent offline, then add a descendant on the hub without changing the parent row. Refuse the deletion and preserve the new descendant. Cover cascaded grandchildren and new references that deletion would clear.
- Verify unchanged deletion footprints succeed, modified descendants cause refusal, and already-absent expected rows can succeed when the rest of the root is valid.
- Preserve a manual scope membership outside all frames and an explicit removal inside a frame across replay and restoration. Apply the same conflict and same-result checks to frame-driven membership requests.
- Record an add for an existing scope membership, then remove the membership on the hub before replay. Refuse the add without recreating the row. Cover the inverse sequence of an origin no-op removal followed by a hub add, and an assignment of an unchanged field followed by a hub edit. Verify unchanged desired results succeed without writes. Include a conflicting origin no-op target alongside a safe mutation and require rollback of the whole root.
- Change a label from A to B on two devices. The second request succeeds without rewriting B or its timestamp. Verify identical same-key inserts and already-completed deletes also succeed, while different contents under the same key are refused.
- Verify disjoint field edits preserve both changes. Cover several writes to one field within a root so intermediate before-images do not cause false conflicts.
- Combine an already-satisfied effect, a safe mutation and a conflicting effect in one root. Refuse the entire root, leave hub rows unchanged and preserve the root for recovery. Also verify that a root containing only satisfied and safe effects succeeds atomically without duplicate side effects.
