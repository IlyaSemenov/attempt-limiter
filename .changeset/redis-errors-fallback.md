---
"attempt-limiter": minor
---

Make `withFallback` use the fallback store on any Redis error, including a permanent one, such as `NOPERM`.
