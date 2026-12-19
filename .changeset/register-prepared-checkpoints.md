---
"kozane": patch
---

Add a host workflow that verifies prepared checkpoint files and registers their
four descriptors in the final writer transaction. Revalidate matching retries
and preserve existing catalog state after conflicts, changed files or failed commits.
