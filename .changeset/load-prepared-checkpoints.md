---
"kozane": patch
---

Add an unregistered checkpoint payload loader to verify complete prepared files
before catalog registration. Refuse incomplete prefixes and temporary evidence
while preserving files and independently committed registration.
