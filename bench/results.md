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
| middleware, no traceparent | 1343 [1226-1736] | 154 [143-171] | -89% | 1000 -> 3.9 |
| middleware, with traceparent | 254 [201-335] | 240 [204-252] | -5% | 0 -> 0 |
| tenantId() | 8 [8-11] | 8 [8-9] | -4% | 0 -> 0 |
| tenant(), flat | 22 [20-27] | 23 [20-27] | 2% | 0 -> 0 |
| tenantFilter(), flat | 35 [31-43] | 28 [27-33] | -19% | 0 -> 0 |
| tenantFilter(), plain tenantId | 38 [34-42] | 30 [28-34] | -21% | 0 -> 0 |
| tenantFilter({kinds}), nested | 69 [64-85] | 56 [52-74] | -19% | 0 -> 0 |
| requireTenant(), nested | 71 [64-87] | 62 [58-70] | -13% | 0 -> 0 |
| tenants(), flat | 34 [29-41] | 30 [28-35] | -13% | 0 -> 0 |
| setTenant(), nested | 78 [68-103] | 47 [43-56] | -39% | 0 -> 0 |
| serialize(), nested | 43 [41-48] | 45 [42-72] | 4% | 0 -> 0 |
| deserialize(), nested | 364 [332-420] | 210 [206-270] | -42% | 0 -> 0 |
| deserialize(), plain tenantId | 162 [150-178] | 158 [151-190] | -3% | 0 -> 0 |
| toBaggage(), default keys | 182 [168-259] | 102 [98-203] | -44% | 0 -> 0 |
| toBaggage(), custom keys | 205 [201-215] | 114 [105-147] | -45% | 0 -> 0 |
| fromBaggage() | 1888 [1795-2073] | 753 [686-991] | -60% | 1000 -> 3.9 |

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
