---
"@kozane/core": patch
---

Read back recovery catalog registrations and recheck their required source bindings after insertion. Refuse suppressed, deleted or changed receipts and source metadata, rolling back dependent writes while preserving earlier registrations and matching retries.
