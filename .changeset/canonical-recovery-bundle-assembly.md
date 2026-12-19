---
"@kozane/core": minor
"kozane": patch
---

Expose immutable parsing for all eight recovery bundle sources. Add a Node
workflow that validates and saves registered canonical payloads, publishes their
complete bundle index and reopens the result before success. Preserve file
prefixes, interruption evidence and image protection for explicit retries.
