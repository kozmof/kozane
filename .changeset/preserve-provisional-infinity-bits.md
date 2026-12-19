---
"@kozane/core": patch
---

Preserve positive and negative infinity distinctly in provisional SQL row images so recovery staging detects changes to protected local observations. Final row decoding and recovery payload validation continue to reject non-finite REAL values.
