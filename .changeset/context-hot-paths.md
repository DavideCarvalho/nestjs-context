---
'@dudousxd/nestjs-context': patch
---

Cheaper hot paths, with no behavior change. A request that arrives without a `traceparent` no longer makes one call into the OS random generator for its trace id: ids are cut from a pool of random bytes. `tenantFilter`, `requireTenant`, `setTenant`, `Context.deserialize` and the baggage helpers copy and validate the tenant fewer times.
