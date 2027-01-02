---
"kozane": patch
---

Remove the unused uncaptured image deletion wrapper from the server implementation.
Shared card and namespace deletion continue through captured actions. Reference
capture and deletion queue publication stay inside the owning transaction, and
cleanup runs after commit while respecting live references, upload pins and
retained manifests.
