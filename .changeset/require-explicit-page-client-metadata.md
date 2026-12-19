---
"kozane": minor
---

Remove legacy page client selection from the `readonly` flag and synthesized
capabilities. Page integrations must supply `staticClientData` for embedded exports
or `clientCapabilities` for HTTP clients. Current loaders already supply these
fields, including live read-only pages.

Return HTTP 409 for duplicate layer and partition names during creation and
rename. These errors retain the `conflict` domain header and their existing
messages. Integrations that inspect HTTP statuses must handle 409 for these
operations instead of the former 400 overrides.
