---
"kozane": patch
---

Add a resumable host workflow that restores staged canonical history, installs
bookkeeping, blocks direct writes and activates canonical capture. Preserve
committed phases and acknowledge matching active destinations without repeating
initial-snapshot checks or overwriting later captured work.
