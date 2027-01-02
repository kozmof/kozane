---
"@kozane/core": minor
---

Remove `composeWrite` from `@kozane/core/database`. This is a breaking API change
for the 0.x package. The alias opened a transaction without recording history.

Use `composeActionsV8` with `createServiceActionRegistryV8`, registered readers,
fresh bindings and trusted capture hooks for atomic shared writes. Managed CLI
and HTTP callers continue through their captured host adapters.

Use `withActionRecordingTransaction` when a host needs caller-owned transaction
work. Await `session.record` for each root with fresh bindings and capture hooks.
Use `session.db` only for trusted preflight and local bookkeeping outside active
roots. An uncaught error or failed outer commit rolls back both roots and
bookkeeping. Use `withTx` for local metadata and adapter infrastructure rather
than as a replacement for captured shared writes. Read-only work uses `withReadTx`.

The migration guide is `docs/actions/core-write-boundaries.md`. Image maintenance retains
its existing locks, pin and retention checks and post-commit cleanup behavior.
