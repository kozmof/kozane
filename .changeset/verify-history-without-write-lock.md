---
"@kozane/core": minor
"kozane": patch
---

Verify history after a server start without holding the write lock. `prepareActionHistoryCapture` now
takes a database handle instead of a write transaction. Add `readForWriter`.
