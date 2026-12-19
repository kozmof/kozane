---
"kozane": minor
"@kozane/client": minor
"@kozane/core": minor
---

Remove the compatibility `PATCH /[namespaceId]/api/taskspaces/[taskspaceId]`
endpoint that combined shared label changes with directory movement. Integrations
must use `PATCH /[namespaceId]/api/taskspaces/[taskspaceId]/label` with `{ name }`.
Current clients already use this endpoint. Label changes preserve local paths,
observations and files.

Use `kozane doctor` to inspect taskspace directories outside the configured layout
and `kozane doctor --fix` to move directories Kozane owns. Layout journaling and
recovery remain local-only. Managed deletion, file operations and their recovery
remain supported. Remove the combined rename journal and recovery implementation.
Obsolete combined rename intents are refused without changing their evidence or
files.

Keep layout planning and execution independent of local observation decoding.
Large integers, REAL values, text and blobs in observation fields survive layout
moves and interrupted confirmation recovery unchanged.

Remove the unreleased version 1 local-only taskspace lifecycle kinds and host
recovery registrations. Use the shared database lifecycle handlers in contracts
2–8 until registry consolidation. Client operation classification now uses the
version 3 kind type, which includes shared taskspace lifecycle operations.
