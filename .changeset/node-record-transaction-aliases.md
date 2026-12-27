---
"kozane": patch
---

Keep Node record wrappers aligned with the public core package. Shared writes use captured actions or caller-owned recording sessions. Transaction-only shared record writers are internal.

Recognize the Node card upload adapters in the runtime graph check and verify that they delegate validation to the same public core error class before SQL access.

Verify distinct transaction handles while preserving the original database receiver for bound methods.
