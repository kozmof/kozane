---
"@kozane/core": patch
"kozane": patch
---

Add `withActionRecordingTransaction` to record sequential roots under savepoints
and one outer commit with trusted host preflight. Add a session-bound captured
inventory repair runner that retains canonical history and images in that same
transaction.
