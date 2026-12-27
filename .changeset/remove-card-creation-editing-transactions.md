---
"@kozane/core": minor
"kozane": patch
---

Remove `cards.createInTx` and `cards.updateInTx` from `@kozane/core/services` and
their application wrappers. This is a breaking core API change for the 0.x package.
All published service `*InTx` exports are now removed.

Record `cards.create` and `cards.update` through `composeActionsV8` with fresh
bindings and trusted capture. Use `withActionRecordingTransaction` and
`session.record` for roots and local bookkeeping under a caller-owned commit.
The migration guide is `docs/core-write-boundaries.md`.

Keep the ten DB-level card methods and ten card input types public. Managed
creation and editing retain upload completion in the same transaction as shared
writes and history. Portable hosts supply trusted local completion through their
captured boundary. Raw card setup is test-only and refuses managed bindings,
enrollment, canonical history and recovery authority.

Record-level transaction exports remain for later CL-03 cleanup.
