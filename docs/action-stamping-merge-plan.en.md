# action-stamping-and-sync: pre-merge cleanup plan

Target branch: `action-stamping-and-sync` (as of 2026-12-19 15:00 JST; latest commit `82d74d9a` on 2026-12-19; 320 commits ahead of main)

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

## 1. Assumptions

- The branch is unmerged and unreleased. All published npm versions (`kozane` 0.24.0, `@kozane/core` 0.2.0, `@kozane/client` 0.3.0) were published from main before the branch point.
- No recorded action history exists anywhere. Main has no registry. In the compatibility corpus databases for schemas 40–48, the history, enrollment and baseline tables are all empty (only the default `action_context` row exists; rechecked on 2026-12-19).
- Old clients are not supported. Browser tabs left open from before an upgrade are out of scope, and no reload prompt will be added.
- Migration of old databases (main's schema 19 and the 0.1.0 rc series) remains supported as data compatibility.

## 2. Current progress

The task document was split into three files in `ad6d50c8`.

- `docs/action-stamping-tasks.md`: working checklist for phases 1–5 (stable IDs P1-01 to P5-05 and PR-01 to PR-03)
- `docs/action-stamping-progress.md`: snapshot of the implementation history so far
- `docs/action-sync-tasks.md`: phases 6–9 (41 items, not started)

The [pre-PR cleanup checklist](action-stamping-cleanup-tasks.md) tracks CL-01 to CL-09 before PR-02.

The flow is "complete phases 1–5 → PR → sync". A task closes when its production path and acceptance checks are in place (passing a prototype alone does not close it).

| Group | Done | Open | Open tasks |
|---|---|---|---|
| Phase 1 | 4 (P1-01 to P1-04) | 0 | — |
| Phase 2 | 4 (P2-01 to P2-04) | 0 | — |
| Phase 3 | 5 (P3-01 to P3-05) | 0 | — |
| Phase 4 | 8 (P4-01 to P4-08) | 0 | — |
| Phase 5 | 5 (P5-01 to P5-05) | 0 | — |
| PR | 1 (PR-01) | 2 | PR-02 open the PR, PR-03 review and CI follow-up |

Total: 27 done, 2 open (PR-02, PR-03).

- Guards became mandatory in P5-05.
- Completed 12/12–12/13:
  - P1-02 Stable bindings (contract version 8 stabilizes namespace move bindings, `db12c102`)
  - P1-03 Replaced the 0019 timestamp fill (migration 0046 requires explicit card timestamps)
  - P1-04 Verified contract reproducibility for all versions
  - P2-01 Persistent capture gate: native, Node WASM and Chromium all pass in CI (`4572336c`). This removed the browser runtime verification blocker. The scope was the verification-only persistent capture (prototype); the production connection was P2-04
  - P2-02 Exact capture and restoration (codec for signed 64-bit integers, REAL bits, NUL characters, blobs and more)
  - P2-03 Trigger order: a policy limiting business triggers to `AFTER` (`core/src/actions/trigger-policy.ts`), and checks that changing creation order gives the same result, confirmed in CI on all three environments (`53246f88`)
- Completed 12/13–12/17:
  - P2-04 Production capture and enrollment (details in `docs/action-workspace-enrollment.md`). Native, Node WASM, browser and package CI passed at `0c7edc3b`
    - `enrollEmptyActionWorkspace`: binds and records a workspace, device and epoch on an empty database. Populated databases are refused (handled in P4-02)
    - Migration 0047: an `action_workspace_enrollment` table and persistent `BEFORE` guards on INSERT, UPDATE and DELETE for the 12 shared tables (39 triggers). In an enrolled workspace, writes from anything other than an active recording handler are refused, including from other connections and after reopening. Unenrolled and older databases keep ordinary transactions
    - After enrollment, transaction-bound shared services require a capture-enabled handler (including services that do not write, `3df7f1c4`)
    - Only origin capture is accepted (rebase and authoritative belong to sync reconciliation). There is no automatic enrollment at startup yet
  - P3-01 Stamped boundaries for all writes: in enrolled workspaces, Node services, CLI root actions, layer creation and rename, label and directory operations, and publicly exported shared record writers are captured automatically (`e9150ae5`, `29869d80`, `8e2b924f`)
  - P3-02 Import and repair: JSON import treats shared replacement, image handoff and repair as one record (`c4816daf`). The legacy local replacement helper refuses writes to enrolled workspaces
  - P3-03 Composition migration: callers that used direct SQL now go through the dispatcher. Writing shared rows with SQL outside core handlers and the trusted import path fails a source check
  - P3-04 Filesystem and sync separation: local-only child actions inside generic compositions or syncable handlers are refused. Restoration keeps local taskspace metadata
  - P3-05 Coverage verification: reconciled against the phase 1 inventory (details in `docs/action-stamping-production-routing.md`)
- Completed 12/17–12/18 (phase 4; main commit `ee94a816`; details in `docs/action-workspace-recovery.md`):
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
- All CI passed from `d4e3dcff` onward (per the task document). The PR title and description are ready in `docs/action-stamping-pr.md`, and the PR has not been opened
- The PR materials do not include this cleanup plan (registry consolidation, migration squash, compatibility removal). They state that prototype fixtures and low-level unenrolled adapters "retain their explicit roles"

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
  - `cli/lib/reference-action.ts`, `cli/lib/action-repair.ts`, `cli/lib/db-json/action-import-execution.ts`
- Switch the client's `operation-kinds.ts` (currently type-checked against `ActionKindV3`) to the consolidated type.
- Keep `contract_ver` persistence and version-based registry selection for future changes.
- Delete tests that check per-version differences, or replace them with tests for the final behavior.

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

CL-01 is complete. The first batch removes the read-only page-data fallback and the status 400 overrides for duplicate layer and partition names. The second removes the combined rename endpoint, journal and recovery branches, obsolete rename wrappers and V1 local-only lifecycle declarations. Shared lifecycle handlers remain in versions 2–8 until consolidation. Current loaders supply explicit client metadata, and current clients recognize the conflict header and status 409. Standard HTTP status fallback and resource-specific error wording remain supported. Directory movement uses `kozane doctor --fix`. The UI changes labels only. The [cleanup checklist](action-stamping-cleanup-tasks.md) records acceptance evidence and the incomplete full native gate. Full CI remains required by CL-09.

### 3.3 Squash migrations 0020–0048 into 0020

- Generate the DDL from the 0019 snapshot and add the required data migrations and handwritten DDL. The TypeScript schema definitions do not express every guarantee in the migration SQL.
  - 0020: data migration that moves taskspace paths and observations into `taskspace_local` (needed by existing main databases)
  - 0022–0024, 0037–0042, 0044, 0045: triggers, INSERT and UPDATE
  - 0046: change `card_stamp_missing_timestamps` from "fill" to "refuse" (inactive in `restore` and `migrate` modes). Keep the trigger name
  - 0047: the enrollment table and persistent `BEFORE` guards on the 12 shared tables (39 triggers, including INSERT and UPDATE)
  - 0048: five tables for baselines, epoch transitions, boundaries, restoration selections and run contexts, plus 104 triggers (including SQL that writes data)
  - Do not include the combined rename operation kind removed in 3.2
- Preserve handwritten table constraints, defaults, indexes and foreign-key semantics as well as triggers.
  - 0040 declares history foreign keys as `DEFERRABLE INITIALLY DEFERRED`. Preserve that behavior when regenerating table DDL.
  - 0048 adds enrollment and transition checks, the partial unique index `action_workspace_one_transition`, and foreign keys and effect-set uniqueness on restoration selections. These guarantees are absent from the corresponding TypeScript table definitions.
- Compare the resulting live schema with schema 48 built from a fixed pre-cleanup revision. Allow only explicitly reviewed cleanup differences, including schema renumbering and removal of the combined rename kind. Verify checks, uniqueness, foreign keys and deferred constraint behavior during capture and restoration. The regenerated schema manifest must not be the sole comparison baseline.
- Regenerate drizzle's `meta/_journal.json` and snapshots, `core/src/generated/migrations.ts` and the schema manifest.
- Fix references to schema numbers.
  - Supported schema lists in the registries (`[19, …, 48]`, `[39, …, 48]`)
  - History `schema_ver` (48 → 20)
- Update migration number references in the docs (such as "Migration 0027 …").
- Local databases created with branch builds during development will be refused by migration history validation, so recreate them.

### 3.4 Consolidating the JSON export format

- Main uses format version 9 and the branch uses 26. Merge the unreleased versions 10–26 into a single version 10.
- Keep reading dumps from versions 7–9 (main and earlier).

### 3.5 Rebuilding the compatibility corpus

- Delete the 30 cohorts from `core-0.2.0-migration20-wasm` to `core-0.2.0-migration48-wasm` (including `migration25-wasm-basic`).
- Create one new cohort with the squashed 0020.
- Keep the four 0.1.0 rc cohorts.
- The README policy is "never generate replacement fixtures (append only)". Document this as an exception limited to unreleased cohorts.
- Update `scripts/compatibility/retention.mjs` in the same change as the corpus replacement. Package verification invokes this checker, which currently requires every historical index to remain an unchanged prefix. A README exception alone cannot pass that check.
- Bind the checker exception to the exact 30 historical cohort records in a fixed pre-cleanup index revision. Permit only their removal. Keep all other historical records unchanged and in order, and retain validation of every remaining fixture. Do not exempt cohorts by a general schema range or unreleased status.
- Verify the permitted replacement passes. Verify removal, alteration or reordering of protected records still fails. Confirm the exception cannot be reused to alter the replacement cohort or future cohorts.

### 3.6 Verification

- Confirm that upgrades to the squashed 0020 succeed from main's schema 19 databases and the 0.1.0 rc cohorts.
- Run the fixed capture gates (native, Node WASM, browser) end to end.

## 4. Making guards mandatory (ending opt-in)

Done in P5-05 (`d667b06b`). All tasks and verification for phases 1–5 have passed.

## 5. Removals after guards are mandatory (done before the PR)

Guards are now mandatory, so remove these before opening the PR, following the plan in section 9.

- Opt-in branches: optional arguments such as `recording?` in the HTTP and CLI wrappers, and paths that do not record. Keep the explicit `@kozane/core/actions` boundary published for portable embeddings that supply their own capture and recovery host (`docs/action-execution-scopes.md`)
- Write entry points that bypass actions: `composeWrite` (defined in `core/src/database.ts`; used in three places in production code in `lib/server/image-assets.ts`) and the exported `*InTx` functions
- Record removal of published exports as an `@kozane/core` breaking change in release notes. Existing exports include `records.cardUpdate.updateCardInTx` through `@kozane/core/database`. List each removed export and document how callers migrate to the supported action boundary while preserving caller-owned transaction needs.
- Test-only prototypes: `test-utils/action-capture.ts`, `action-epochs.ts` and `action-initialization.ts` (after moving the 108 test files that use them to the production implementation)
- Merge duplicate implementations:
  - JSON import: the production path became captured in P3-02. Remove the remaining legacy local replacement helper (it already refuses writes to enrolled workspaces)
  - Inventory repair: merge the production CLI path and the standalone repair runner into the captured one

The fill behavior of the 0019 trigger `card_stamp_missing_timestamps`, originally listed here, was already replaced with refusal in P1-03 (migration 0046).

## 6. What stays

- The consolidated registry and the contract version mechanism
- Migration of old databases and the compatibility corpus
- Filesystem operation recovery (`taskspace recover`, image upload recovery)
- Legacy handling in the taskspace layout (`cli/lib/taskspace-layout.ts`)

## 7. Open questions

- Directory movement uses the CLI layout journal through `kozane doctor --fix`. The UI changes labels only. This is sufficient for the stamping PR (decided in CL-01).
- Should local-only kinds stay in the consolidated registry? (Decide together with the phase 3 "separate filesystem handlers from syncable handlers" work.)
- Sync policy (phase 6, `docs/action-sync-tasks.md`): retention and purge of deletions and text were meant to be decided before guards became mandatory, but guards became mandatory without a decision. Decide a minimal policy before opening the PR and record it in the PR's operational limits (CL-08). The conflict rules are "no overlap: apply both; overlap: first writer wins; same result: success", with no last-writer-wins exceptions and hub data always authoritative. The overlap definition is also decided (see the appendix).
- Cleanup timing: decided to do all of it before opening the PR (section 9). Track CL-01 to CL-09 in the [cleanup checklist](action-stamping-cleanup-tasks.md).
- Should recording also move to persistent triggers, removing the temporary triggers? (See 8.4.) The persistent guards came in with 0047, so including them in the squashed 0020 is decided.

## 8. Capture trigger design

### 8.0 Current setup (as of 2026-12-19)

Migration 0047 added persistent `BEFORE` guards. The current setup combines two mechanisms.

| Role | Mechanism | Scope |
|---|---|---|
| Refusal (guard) | Persistent triggers (0047, 12 tables) | All connections to an enrolled workspace. Refuses writes from anything other than an active recording handler |
| Recording (capture) | Temporary triggers (8.1) | Only inside the recording transaction. Collects before and after rows into a temporary store |

Code also requires a capture-enabled handler for shared services after enrollment (SQL guards cannot see services that do not write). Since phase 3, Node services and CLI root actions run with capture hooks automatically in enrolled workspaces.

### 8.1 Capture with temporary triggers (the recording part)

Implemented by `createActionHistoryCaptureHooks` in `packages/core/src/actions/history-capture.ts`. Within one transaction it runs in this order.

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

### 8.4 Replacement plan (proposal)

- The refusal (guard) part became persistent in 0047. Trusted modes (`restore`, `migrate`) were implemented in P4-04 and P4-07.
- The remaining question is whether recording (capture) should also use persistent triggers, removing the temporary triggers.
  - Persistent capture removes the per-action creation and dropping of temporary triggers and tables (the costs in 8.3).
  - The persistent capture gate passed CI on native, Node WASM and Chromium in P2-01.
  - With persistent capture, triggers read the recording marker (such as `action_capture_scope`) to decide where to write effects.
- Check whether the full read in `baselineRows` can be removed with persistent capture (for example, whether the `before_image` captured by triggers is enough).
- How to include them in migrations:
  - The persistent guards exist as 0047, so include them in the squashed 0020.
  - If recording also becomes persistent and the decision is made before merge, include it in 0020. If later, add it in a separate migration.
- After replacement, add the temporary object part of `createActionHistoryCaptureHooks` and the test-only prototype (`test-utils/action-capture.ts`) to the removal list (see section 5).

## 9. Pre-PR cleanup plan

### 9.1 Policy

- Do everything in section 3 (registry consolidation, compatibility removal, squashing migrations, the JSON format and the compatibility corpus) and section 5 (removals after mandatory guards) before opening the PR.
- Reason: guards are now mandatory, so after a release, user workspaces get enrolled and contract versions and migration numbers start to be recorded. Consolidation is impossible after that. It also avoids asking PR reviewers to review intermediate steps that will be deleted later.
- No records are lost by consolidating (confirmed with the schema 40–48 compatibility corpus).

### 9.2 Order

Remove what will be removed first, then consolidate what remains.

Use the [cleanup checklist](action-stamping-cleanup-tasks.md) to record completion and evidence.

| ID | Work | Section |
|---|---|---|
| CL-01 | Remove compatibility for old clients (combined rename `PATCH`, directory movement in `renameTaskspace`, legacy combined rename journal and recovery, `managed-taskspace-rename-action.ts`, V1 local-only taskspace lifecycle, small compatibility behaviors, HTTP error compatibility mappings) | 3.2 |
| CL-02 | Remove opt-in branches from managed hosts (optional arguments such as `recording?`). Keep the explicit boundary for portable embeddings | 5 |
| CL-03 | Clean up write entry points that bypass actions (`composeWrite`, exported `*InTx` functions) and merge duplicate implementations (legacy local replacement helper, standalone inventory repair runner). Record published core API removals as breaking changes and provide migration guidance | 5 |
| CL-04 | Remove test-only prototypes (`test-utils/action-capture.ts`, `action-epochs.ts`, `action-initialization.ts`). Move the 108 test files that use them to the production implementation | 5 |
| CL-05 | Merge contract versions V1–V8 into one, restarting as version 1. Also rename public APIs whose names include a version (such as `createServiceActionRegistryV3` and `composeActionsV3` in `@kozane/core/actions`) | 3.1 |
| CL-06 | Squash migrations 0020–0048 into 0020. Preserve data migrations and all handwritten DDL, then compare against the fixed pre-cleanup schema | 3.3 |
| CL-07 | Merge JSON export formats 10–26 into 10 and rebuild the compatibility corpus. Replace the 30 unreleased cohorts, document the exception and enforce its exact historical scope in the retention checker | 3.4, 3.5 |
| CL-08 | Decide a minimal retention and purge policy and record it in the operational limits of `docs/action-stamping-pr.md` | 7 |
| CL-09 | Verification and record updates (9.3) | 3.6 |

### 9.3 Verification

The user will run full CI after cleanup implementation and focused local checks
are complete. Record the final CI evidence under CL-09 before closing that task.

- Rerun the full CI (native, both Node versions, Node WASM, browser capture and end-to-end, packages, coverage).
- Redo the P4-08 checks: compatibility corpus, populated database upgrades, restoration constraints, corrupt images and interrupted activation.
- Confirm that upgrades to the squashed 0020 succeed from main's schema 19 databases and the 0.1.0 rc cohorts (missing a data migration is the biggest risk).
- Verify schema preservation against the fixed pre-cleanup revision under 3.3, including constraint enforcement and deferred foreign-key behavior. Review every allowed schema difference before accepting the regenerated manifest.
- Rerun the 44 contract, production routing and filesystem audit checks.
- Run corpus retention and package verification with the replacement corpus. Require coverage of both the permitted historical exception and refusal of changes to protected records.
- Update the evidence in `docs/action-stamping-tasks.md`, the validation record and review map in `docs/action-stamping-pr.md`, and migration numbers and version names in the docs.

### 9.4 Risks and notes

- This makes large changes after CI passed through phase 5, so opening the PR will take longer.
- CL-04 (removing prototypes) involves moving 108 test files and is the largest piece of work.
- It creates an exception to the compatibility corpus "append only" policy. Document it in the README and enforce it in the retention checker as a one-time exception for the exact historical records listed in 3.5.
- Local databases created with branch builds during development will no longer work after the squash.
- `@kozane/client` gets a breaking change (CL-01). Removing published core APIs also breaks `@kozane/core` callers (CL-03). Cover both packages in release notes and provide migration guidance for the removed core exports.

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

| Target | Overlap unit | No overlap | Overlap |
|---|---|---|---|
| Card text | The card's text field | Apply both | Refuse the later one. Keep the text for recovery |
| Card position and size | The card's position and size | Apply both | Refuse the later one |
| Card `z_index` | The card's `z_index` | Apply both | Refuse the later one |
| Moving a card between partitions or layers | The card's parent | Apply both | Refuse the later one (also refuse if the target is gone) |
| Inventory slot | Slot | Apply both | Refuse the later one |
| Stack and unstack | The card's stack | Apply both | Refuse the later one (adding to the same stack is success) |
| Glue membership | The card's group | Apply both | Refuse the later one (adding to the same group is success) |
| Scope membership (`scope_rel`, manual and frame-driven) | Card and scope pair (one row) | Apply both | Check before and desired values for the same row key. Refuse an incompatible change. An already-present add or already-absent remove succeeds |
| Scope name (unique in the workspace) | Name | Apply both | Refuse the later one |
| Partition and layer names | Name within the namespace | Apply both | Refuse the later one |
| Default namespace, partition and layer | The default setting | Apply both | Refuse the later one (the same setting is success) |
| Layer order (`position`) | Order within the namespace | Apply both | Refuse the later one |
| Scope frame (`scope_area`) | The frame's position and size | Keep both | Refuse the later one |
| Warp | The warp's position | Create both | Refuse the later one. The number is derived from ID order and is not a conflict target |
| Taskspace label | Label | Apply both | Refuse the later one (the same label is success) |
| Card deletion and edit | Card | — | First writer wins (if the deletion came first, refuse the edit; if the edit came first, refuse the deletion) |
| Deleting a parent (namespace, partition, layer) and work under it | Complete expected and actual deletion footprint, including cascades | Apply when all remaining affected rows match the expected footprint | Refuse extra affected rows or incompatible before-images. If the hub confirmed the deletion first, refuse edits under it |
| Deleting a scope or taskspace and adding references | Scope or taskspace | — | First writer wins |
| Squash and editing the source card | Source card | Apply both | Refuse the later one |
| `updated_at` | Not a target (binding) | Reproduce the recorded value for an applied mutation. Preserve the hub value when already satisfied | Reproduce the recorded value for an applied mutation. Preserve the hub value when already satisfied |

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
