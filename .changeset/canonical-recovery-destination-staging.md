---
"kozane": patch
---

Add a Node workflow that stages canonical bundles in complete or shared-only
destinations, installs protected images, retains all artifacts and verifies the
completed destination. Preserve durable progress and later edits on retry, and
revalidate completed artifacts without requiring the source workspace.
