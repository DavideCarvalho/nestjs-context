# Benchmark results: context hot paths (2026-12)

Current major (2.x), no breaking change. Base is `6554d59` (`main`), branch is `perf/2026-12`.

```sh
pnpm install --frozen-lockfile && pnpm build   # in both checkouts
node bench/bench-context.mjs --base <base checkout> --branch . --rounds 7
```

Node 24.22.2, Linux, a shared 8-core machine. Seven rounds, each a fresh process per side in
alternating order. Times are **CPU nanoseconds per call** (`process.cpuUsage`), median [min-max].
The last column counts calls to `crypto.randomFillSync`. Base measured against itself moved by up to
8%, so a smaller delta means "no change".

| Case | base, CPU ns/call | branch, CPU ns/call | CPU delta | random fills per 1000 calls |
| --- | ---: | ---: | ---: | ---: |
| middleware, no traceparent | 1320 [1233-1714] | 158 [141-189] | -88% | 1000 -> 3.9 |
| middleware, with traceparent | 236 [215-287] | 252 [231-304] | 7% | 0 -> 0 |
| tenantId() | 8 [8-9] | 9 [8-11] | 11% | 0 -> 0 |
| tenant(), flat | 22 [20-24] | 22 [20-23] | 2% | 0 -> 0 |
| tenantFilter(), flat | 32 [30-40] | 29 [26-38] | -12% | 0 -> 0 |
| tenantFilter(), plain tenantId | 36 [32-41] | 29 [27-34] | -18% | 0 -> 0 |
| tenantFilter({kinds}), nested | 67 [62-72] | 54 [51-63] | -20% | 0 -> 0 |
| requireTenant(), nested | 67 [61-82] | 61 [56-69] | -9% | 0 -> 0 |
| tenants(), flat | 29 [27-45] | 29 [28-31] | -1% | 0 -> 0 |
| setTenant(), nested | 71 [67-104] | 43 [42-47] | -39% | 0 -> 0 |
| serialize(), nested | 43 [41-47] | 44 [41-48] | 3% | 0 -> 0 |
| deserialize(), nested | 359 [327-452] | 213 [199-236] | -41% | 0 -> 0 |
| deserialize(), plain tenantId | 155 [148-190] | 156 [147-183] | 0% | 0 -> 0 |
| toBaggage(), default keys | 187 [177-261] | 106 [101-133] | -43% | 0 -> 0 |
| toBaggage(), custom keys | 210 [196-298] | 117 [110-124] | -44% | 0 -> 0 |
| fromBaggage() | 1931 [1770-2076] | 745 [697-793] | -61% | 1000 -> 3.9 |

## What changed

- **Random ids come from a pool.** Each trace id used to be one 16-byte `randomFillSync` call, which was
  about 1.2 of the 1.3 microseconds the middleware takes for a request with no `traceparent`. One call
  now fills 4096 bytes and ids are cut from it, each byte used once, as `crypto.randomUUID` does.
- **`deserialize`** normalized the carried tenant twice; it now does it once.
- **`setTenant`** no longer allocates a key list per level it validates.
- **`tenantFilter` / `requireTenant`** scan the stored tenants and copy only the match.
- **`toBaggage`** writes the header directly. Key maps with colliding, digit-leading or `__proto__`
  keys keep the generic encoder, so their output is the same.

## What did not improve

- The middleware with an incoming `traceparent`, `tenantId()`, `tenant()`, `tenants()`, `serialize()` and
  `deserialize()` of a plain `tenantId`: all within noise. What is left there is AsyncLocalStorage itself
  and the copies that stop callers from rewriting the active store.
- These are nanoseconds of CPU per call. An app will not see them in request latency; the largest one is
  about 1.2 microseconds per request without a `traceparent`.

## No next-major branch

The one breaking idea is to return the stored tenant without copying it. Measured as a floor, it takes
`tenantFilter()` from 24 to 9 ns per call. That is 15 ns in front of a database query, in exchange for
callers being able to rewrite the active tenant by accident, so it is not worth a major.
