---
"@kozane/core": minor
"kozane": patch
---

Start action schema support at schema 49. Refuse enrollment and activated recovery
from unreleased development epochs before schema 49 while preserving their stored
history and authority. Recreate development databases enrolled at those epochs.

Keep all migrations unchanged. Unenrolled main schema 19 and supported 0.1.0
release-candidate databases still upgrade to the current schema. Future releases
retain the epoch transition protocol for upgrades from supported enrolled schemas.
The public `actionSchemaVersions` list identifies the schemas accepted by the
built-in service registry.
