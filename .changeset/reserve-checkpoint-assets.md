---
"kozane": patch
---

Add a Node workflow that saves a canonical checkpoint image manifest and commits
its image reservation before returning. Preserve prior owners and pending
protection after refusal, while keeping byte verification and owner release explicit.
