---
"kozane": patch
---

Route HTTP namespace creation through a prepared version 3 action. Bind the namespace, default partition and default layer IDs in one transaction with capture publication. Preserve duplicate names, default selection, name validation, complete replies and exact retained shared rows and local metadata. Roll back partial creation after failures without activating production capture.
