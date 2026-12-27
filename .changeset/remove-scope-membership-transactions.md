---
"@kozane/core": minor
"kozane": patch
---

Remove `addScopeRelInTx`, `addScopeRelsInTx`, `addScopeMembersInTx` and
`removeScopeMembersFromNamespaceInTx` from `records.scopeRel` in
`@kozane/core/database` and their application aliases. This is a breaking
core API change for the 0.x package.

Record `scopes.addMembers` and `scopes.removeMembers` through a captured
composition. For creation, pass `scopeId` to `cards.create` or
`cards.createBatch`. Use `withActionRecordingTransaction` and
`session.record` for a caller-owned commit with local bookkeeping. See
`docs/core-write-boundaries.md` for envelopes and migration guidance.

Keep all six DB-level membership methods, four readers and both result types
public. The private handlers keep batching, duplicate suppression, namespace
validation and existing guards. Other record transaction exports remain open
under CL-03.
