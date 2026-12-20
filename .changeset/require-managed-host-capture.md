---
"kozane": patch
---

Require capture for writes through the managed workspace host. Refuse writes when
enrollment is missing and reject caller-supplied recording overrides. Managed JSON
imports require the workspace host and preserve destination-local rows instead of
falling back to legacy replacement. Normal CLI and server startup establish
enrollment before returning writable connections.
