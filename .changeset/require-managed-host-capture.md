---
"kozane": patch
---

Require capture for writes through the managed workspace host. Refuse writes when
enrollment is missing and reject caller-supplied recording overrides. Managed JSON
imports require the workspace host and preserve destination-local rows instead of
falling back to legacy replacement. Normal CLI and server startup establish
enrollment before returning writable connections.

Remove the optional recording argument from taskspace label helpers. Label writes
require a bound action host, including on low-level unbound adapters. Portable
integrations supply trusted capture through `@kozane/core/actions`.
