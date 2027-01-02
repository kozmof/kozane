---
"kozane": patch
---

Record CLI card deletion through a version 3 action with resolved IDs and preserve reference order, service refusals, scope cascades and glue cleanup. Keep image cleanup in owned host callbacks around the shared write, queue requests before publication and remove unprotected image bytes after commit. Shared replay leaves local image bookkeeping and files unchanged.
