---
"@kozane/core": minor
---

Register the four trusted action-history checkpoint descriptors atomically.
Validate identity, selection and nested source bindings before insertion,
preserve matching existing metadata and complete partial matching chains.

Verify exact catalog receipts after each insertion and preserve canonical rows,
migration history, schema and sequences before commit. Refuse trigger changes,
conflicting contents and failed commits without leaving new registrations.
Payload retention, image protection and recovery activation remain separate.
