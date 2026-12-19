---
"@kozane/core": patch
---

Retain and validate each action group's registry version and methods before input preparation. Keep checked schema support, eligibility and handlers stable through recording, replay and descendant dispatch when a registry wrapper changes. Preserve method receivers and reject malformed registries before writes or binding-provider ownership.
