---
"@kozane/core": minor
---

Add `prepareActionHistoryCapture` to verify history before the first captured write. Add
`keepCommitted`, `rememberCommitted` and `recallCommitted` so that a host can keep verified state
across its own confirmed local writes and remember other committed contents. They need an adapter
that offers a `PersistentWriter`.
