---
"attempt-limiter": patch
---

Fix Redis counters never expiring when attempts start without the permission to run `PEXPIRE`.
