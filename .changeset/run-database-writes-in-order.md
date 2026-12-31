---
"kozane": patch
---

Run overlapping database writes one at a time in request order. Previously, a second write
stopped the server for five seconds and then failed. Keep one connection for writes and one for
read transactions, so each operation no longer opens a connection and parses the schema again.
Refuse a write started inside another write immediately.
