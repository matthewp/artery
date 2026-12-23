# Blog benchmark results: Artery vs TypeScript

Measured on Cloudflare Workers on 2026-12-23. The same blog twice: in Artery (Blood compiled to
WebAssembly) and as an ordinary TypeScript Worker (Hono, `marked`, zod). [README.md](README.md)
says how to run it again; the raw data is in [results/2026-12-23/](results/2026-12-23/).

## Summary

CPU time per request, median, as Cloudflare reports it:

| Route | Artery | TypeScript | Artery ÷ TS |
|---|--:|--:|--:|
| `GET /hello` (fixed cost) | 0.25 ms | 0.14 ms | 1.82× |
| `GET /` (50 posts from D1, list page) | 1.05 ms | 0.70 ms | 1.50× |
| `GET /post/:slug` (~20 KB of Markdown) | 1.15 ms | 3.06 ms | **0.38×** |
| `POST /api/posts` (JSON, validation, D1 insert) | 0.78 ms | 0.65 ms | 1.20× |
| Comment to 100 WebSockets (in the Durable Object, mean) | 2.42 ms | 1.38 ms | 1.75× |

- **Artery costs more where a request is mostly glue.** Every request pays about 0.1 ms more
  to enter WebAssembly and come back, and every binding call (D1 rows in, a statement out,
  each socket send) pays again to cross between JavaScript and the module.
- **Artery costs much less where a request is mostly computation.** Rendering 20 KB of
  Markdown took 2.7× less CPU at the median and 3.2× less at p99 than `marked`, enough to
  outweigh the crossings. That route compares two Markdown libraries as well as two
  languages.
- **The tails are mixed.** On `POST /api/posts` and `/post/:slug` Artery's p99 is lower than
  TypeScript's, and on `GET /` its p99.9 is; on `/hello` its p99.9 is 3× TypeScript's.
- **Artery starts faster but ships more bytes.** A fresh isolate took 16 ms of startup CPU
  against 43 ms (medians of 10 deploys each), and a first `/post` request 13 ms against 34.
  Its upload is twice the size gzipped (254 KiB against 129 KiB), most of it the Markdown
  library.

## What was measured

| Route | What it does |
|---|---|
| `GET /hello` | `Hello, world!` as text: the fixed cost of a request |
| `GET /` | the 50 latest posts from D1 (title, author, date, summary) as an HTML list |
| `GET /post/:slug` | one post from D1, its ~20 KB of Markdown rendered into the page |
| `POST /api/posts` | a JSON body (title, author, summary, Markdown) checked and inserted into D1 as a draft; answers JSON |
| comments | a comment sent on one WebSocket: the post's Durable Object stores it in SQLite and sends it to all 100 sockets on the post |

The two apps are built the way each is usually written:

| | Artery | TypeScript |
|---|---|---|
| Routing | `@derive(artery.Routes)` | Hono 5.0.5 |
| Templates | `@derive(artery.Template)` | Hono's `html` helper |
| Markdown | Blood's `md` package (from Blood 0.0.19), GFM options | `marked` 18.4.4 |
| JSON body | `@artery.from(json)` into a `@derive(std.Json)` struct, checks by hand | zod 4.6.7 through `@hono/zod-validator` 0.9.2 |
| D1 | `@derive(artery.D1)` service | `env.DB.prepare(..).bind(..)` |
| Durable Object | `@derive(artery.DurableObject)`, hibernation API through Artery's shim | `DurableObject` class, hibernation API |
| Toolchain | Blood 0.0.19, Artery at `main` (artery-workers 0.1.0 plus later commits), `artery deploy` | cf 1.4.0 (Wrangler 4.177.0 bundling), esbuild minify, `cf deploy --prebuilt` |

Both answer every route with the same bytes given the same data. `parity.mjs` checks status,
content type (ignoring case and spaces: Hono writes `charset=UTF-8`) and body for `/hello`,
`/`, all 50 posts on the index page, a missing post, six `POST /api/posts` cases (a new draft,
a duplicate slug, four invalid bodies) and a comment thread over two WebSockets (history, a
comment fanned out, two refused comments). It passed 60 of 60 against both local dev servers
and against both deployments, before and after the measurements
([parity.txt](results/2026-12-23/parity.txt)). Malformed JSON is not compared: each framework
words that 400 its own way.

The seed (`seed/seed.mjs`, deterministic) is 60 posts of 19.6 to 20.7 KB of Markdown each:
headings, paragraphs with emphasis, strong text, inline code and links, bulleted and numbered
lists, fenced code blocks in five languages and blockquotes. Both renderers produce the same
HTML for all of it. Titles and summaries include `& < > " '` so the templates' escaping is
exercised. Each app has its own D1 database (same location hint, `enam`, no read replicas)
seeded from the same migration file.

## Method

- **Setup.** Both Workers on the same account, `*.workers.dev` URLs, compatibility date
  2026-12-22, default placement (no Smart Placement), observability on. Load came from one
  machine on a home connection; every measured request landed in the same Cloudflare data
  center.
- **Load.** Each route ran as its own time window of 1,200 requests per app, after 10 warm-up
  requests per app outside the window. Inside a window the apps took turns: each step sent one
  request to each app at the same moment, two steps were in flight at once (so 4 requests at
  a time in all), and which app went first alternated. HTTP windows were 31 to 67 seconds, and
  the whole run took 10 minutes. No request failed.
- **Comments.** 100 WebSockets per app connected to one post's thread (outside the window),
  then one socket sent 1,200 comments per app, each once all 100 sockets had received the one
  before, alternating apps (247 seconds). A second window did the same with one socket.
- **CPU.** HTTP routes: Cloudflare's Workers analytics (GraphQL `workersInvocationsAdaptive`,
  `cpuTimeP50`..`cpuTimeP999` for each window, microsecond resolution). These are adaptive
  samples: the invocation counts the dataset reports (1,161 to 1,218 per window) are its
  estimates of the 1,200 sent. Comments: Workers Logs, one event per WebSocket message
  invocation in the Durable Object (`cpuTimeMs`, in whole milliseconds), all 1,200 per app.
  The GraphQL Durable Object datasets (`durableObjectsInvocationsAdaptiveGroups`,
  `durableObjectsPeriodicGroups`) had no rows for either app's objects, even 15 minutes on.
- **Not measured as primary:** client latency. It's reported below as a secondary number,
  from one machine.

## CPU time per route

Each ratio is Artery ÷ TypeScript: below 1 means Artery used less CPU.

### `GET /hello`

| | Invocations | p50 | p90 | p99 | p99.9 |
|---|--:|--:|--:|--:|--:|
| Artery | 1,200 | 0.25 ms | 0.40 ms | 0.72 ms | 7.87 ms |
| TypeScript | 1,200 | 0.14 ms | 0.24 ms | 0.50 ms | 2.54 ms |
| Artery ÷ TS | | 1.82× | 1.65× | 1.46× | 3.10× |

### `GET /` (50 posts from D1)

| | Invocations | p50 | p90 | p99 | p99.9 |
|---|--:|--:|--:|--:|--:|
| Artery | 1,199 | 1.05 ms | 1.78 ms | 3.86 ms | 5.86 ms |
| TypeScript | 1,202 | 0.70 ms | 1.22 ms | 2.84 ms | 8.50 ms |
| Artery ÷ TS | | 1.50× | 1.46× | 1.36× | 0.69× |

### `GET /post/:slug` (~20 KB of Markdown)

| | Invocations | p50 | p90 | p99 | p99.9 |
|---|--:|--:|--:|--:|--:|
| Artery | 1,214 | 1.15 ms | 1.83 ms | 3.47 ms | 6.62 ms |
| TypeScript | 1,218 | 3.06 ms | 4.65 ms | 11.25 ms | 22.59 ms |
| Artery ÷ TS | | 0.38× | 0.39× | 0.31× | 0.29× |

### `POST /api/posts` (JSON body, validation, D1 insert)

| | Invocations | p50 | p90 | p99 | p99.9 |
|---|--:|--:|--:|--:|--:|
| Artery | 1,190 | 0.78 ms | 1.09 ms | 3.51 ms | 7.04 ms |
| TypeScript | 1,161 | 0.65 ms | 0.96 ms | 5.22 ms | 8.45 ms |
| Artery ÷ TS | | 1.20× | 1.13× | 0.67× | 0.83× |

### Comments: one message fanned out to 100 WebSockets (CPU in the Durable Object)

Workers Logs reports a Durable Object's CPU in whole milliseconds, so the percentiles here are
coarse; the mean over all 1,200 messages is the finer number.

| | Messages | mean | p50 | p90 | p99 | p99.9 |
|---|--:|--:|--:|--:|--:|--:|
| Artery | 1,200 | 2.42 ms | 2 ms | 3 ms | 5 ms | 21 ms |
| TypeScript | 1,200 | 1.38 ms | 1 ms | 2 ms | 5 ms | 17 ms |
| Artery ÷ TS | | 1.75× | | | | |

How the messages spread, by whole milliseconds of CPU:

| CPU | 1 ms | 2 ms | 3 ms | 4 ms | 5 ms | 6+ ms |
|---|--:|--:|--:|--:|--:|--:|
| Artery | 16 | 865 | 226 | 53 | 29 | 11 |
| TypeScript | 909 | 252 | 8 | 18 | 7 | 6 |

With one socket on the thread instead of 100, 98% of Artery's messages and 99.7% of
TypeScript's read 0 ms (means 0.04 and 0.004 ms), so what each message costs before the
fan-out is well under a millisecond in both, too little for whole-millisecond events to tell
apart. The gap at 100 sockets is per socket: roughly 24 µs a socket for Artery and 14 µs
for TypeScript, taking the means at face value.

As a check on what Cloudflare counts: under `cf dev` the whole `workerd` process (the
runtime's own WebSocket writes included) spent the same for both apps, about 0.44 ms per
message with one socket and 7.8 to 8.0 ms with 100, or ~75 µs per socket
([local-fanout.json](results/2026-12-23/local-fanout.json), `local-fanout.mjs`). Most of the
cost of sending a frame is the runtime's, outside the isolate's CPU time, and the same for both.

## Cold start

`coldstart.mjs` redeployed both apps 10 times (a new version each time), waited 30 seconds,
then sent one request to each: `/hello` in odd rounds, the first post in even ones. Analytics
show each probe as the only request its version served, each with startup CPU, so every one
was a fresh isolate. One TypeScript probe (round 1) was served from a different data center
from the rest.

| | Artery | TypeScript |
|---|--:|--:|
| Startup time `cf deploy` reports | 15 ms (9–24) | 41.5 ms (32–68) |
| Startup CPU, per analytics | 16.0 ms (14.7–21.2) | 42.6 ms (40.0–77.5) |
| First `/hello`: request CPU | 1.12 ms (0.72–1.77) | 2.25 ms (1.80–9.61) |
| First `/hello`: startup + request CPU | 16.8 ms | 45.3 ms |
| First `/post/:slug`: request CPU | 12.6 ms (11.2–15.3) | 34.0 ms (29.4–42.9) |
| First `/post/:slug`: startup + request CPU | 28.7 ms | 85.0 ms |
| First `/hello`, client time from the load machine | 169 ms | 176 ms |
| First `/post/:slug`, client time | 235 ms | 286 ms |

Medians, with the range over the 5 or 10 probes. Every probe is in
[coldstart.json](results/2026-12-23/coldstart.json); a warm `/hello` is 0.25 ms and 0.14 ms.

Artery's startup is instantiating the module and the shim's warm-up: one request through the
module at load, so that the first real one finds its code compiled. TypeScript's is
evaluating the bundle, mostly its libraries: on Node, outside Workers, evaluating zod's
minified bundle alone takes about 33 ms of CPU and `marked`'s about 19 ms. The first
requests in both pay for compiling code on first use, which is why the first `/post` costs
ten times a warm one in each.

## Size

| | Raw | gzip -9 | Cloudflare upload (raw / gzip) |
|---|--:|--:|--:|
| Artery: `app.wasm` | 727,545 B | 249,362 B | |
| Artery: shim and entry (`shim.mjs`, `worker.js`) | 39,787 B | 11,343 B | |
| **Artery total** | **767,332 B** | **260,705 B** | 747.84 KiB / 254.01 KiB |
| TypeScript, minified bundle | 568,957 B | 131,817 B | 555.62 KiB / 129.24 KiB |
| TypeScript, Wrangler's default (not minified) | 937,771 B | | 915.80 KiB / 158.81 KiB |

From `sizes.mjs` ([sizes.json](results/2026-12-23/sizes.json)) and `cf deploy`'s output. What's
in them:

- Artery's wasm is 514 KB of `md` (the same app built without Markdown is 213,545 B) and
  214 KB of everything else: the app, Artery's router, templates, D1 and Durable Object
  code, JSON, and Blood's runtime. The shim (39 KB, not minified) is the same for every app.
- The TypeScript bundle is 454 KB of zod (its full `zod` import, with every locale), 66 KB of
  `marked`, 23 KB of Hono and 4 KB of the app (esbuild's metafile, minified bytes).
  With `zod/mini`, or hand-written checks, it would be a fraction of the size.

## Memory and wall time

Cloudflare analytics, median per request. "Memory" is the isolate's memory use as reported
(`memoryUsageBytes`); "wasm memory" is the WebAssembly module's linear memory, part of it.

| Route | App | memory p50 | wasm memory p50 | wall p50 | wall p99 |
|---|---|--:|--:|--:|--:|
| `GET /hello` | Artery | 4.4 MB | 2.4 MB | 0.45 ms | 1.86 ms |
| `GET /hello` | TypeScript | 4.7 MB | | 0.33 ms | 1.74 ms |
| `GET /` | Artery | 7.5 MB | 2.5 MB | 43.3 ms | 82.9 ms |
| `GET /` | TypeScript | 8.3 MB | | 52.1 ms | 102.9 ms |
| `GET /post/:slug` | Artery | 6.2 MB | 1.4 MB | 41.1 ms | 81.9 ms |
| `GET /post/:slug` | TypeScript | 13.1 MB | | 55.7 ms | 90.8 ms |
| `POST /api/posts` | Artery | 6.7 MB | 2.6 MB | 52.6 ms | 81.4 ms |
| `POST /api/posts` | TypeScript | 5.2 MB | | 64.9 ms | 145.0 ms |

Wall time on the D1 routes is mostly the round trip to D1. Each app has its own database,
created with the same location hint, but the two may not sit in the same place, so the wall
times say little about the frameworks. Artery's lower ones are most likely that.

## Client latency (secondary)

From the one load machine; time to first byte for HTTP routes, and for comments the time from
sending one to the last of the 100 sockets receiving it.

| Route | App | p50 | p90 | p99 |
|---|---|--:|--:|--:|
| `GET /hello` | Artery | 41.0 ms | 54.8 ms | 128.4 ms |
| `GET /hello` | TypeScript | 42.0 ms | 56.1 ms | 160.2 ms |
| `GET /` | Artery | 91.2 ms | 109.8 ms | 154.9 ms |
| `GET /` | TypeScript | 93.3 ms | 110.5 ms | 177.6 ms |
| `GET /post/:slug` | Artery | 80.5 ms | 98.1 ms | 146.0 ms |
| `GET /post/:slug` | TypeScript | 100.5 ms | 117.6 ms | 180.1 ms |
| `POST /api/posts` | Artery | 94.4 ms | 109.4 ms | 181.4 ms |
| `POST /api/posts` | TypeScript | 103.1 ms | 120.6 ms | 252.6 ms |
| Comments | Artery | 91.1 ms | 112.6 ms | 373.6 ms |
| Comments | TypeScript | 87.5 ms | 109.3 ms | 349.4 ms |

## Where each wins, and why

**Fixed cost per request: TypeScript.** Artery adds about 0.11 ms to every request (0.25 ms
against 0.14 for `/hello`). The shim takes a pooled instance of the module, writes the method
and URL into its memory, asks the module which route matches and whether it reads the body,
runs the route, then reads the status, headers and body back out and builds a `Response`.
That cost is the same on every route, so it matters most where the rest of the request is
small.

**Binding-heavy routes: TypeScript, by less than it looks.** `GET /` costs Artery 0.35 ms
more at the median. D1 hands both apps the same rows in JavaScript; the TypeScript app gives
them straight to its template, while Artery's shim encodes them (50 rows of 5 columns, about
12 KB of text) into its binary format and copies them into the module, which decodes them into
`artery.Row` values (each with its own copy of the column names) and copies each column out
by name. The 15 KB page then comes back out the same way. A route that waits on a binding
also runs under JSPI, which costs some 20 µs even before it does anything. `POST /api/posts`
is closer, 0.13 ms (1.20×): the body is copied in, the content type is asked for across the
boundary, `std.Json` decodes it, and the insert's parameters cross back out; on the other
side zod and Hono's validator do their own work. Past the median the difference shrinks or
reverses: Artery's p99 on the insert was 3.5 ms against 5.2.

**Computation: Artery, by a lot.** Rendering a 20 KB post took 1.15 ms against 3.06 at the
median and 3.47 against 11.25 at p99, and the TypeScript isolate used twice the memory
(13.1 MB against 6.2). Blood's `md` is a linear-pass parser compiled ahead of time to
WebAssembly; `marked` is a JavaScript parser built on regular expressions. The crossings cost
the same here as on `/hello`, but they are a small part of a request that does real work. This
compares two Markdown libraries as well as two languages: a faster JavaScript renderer would
narrow the gap, and a slower Blood one would widen the other way.

**Fan-out from a Durable Object: TypeScript.** A comment sent to 100 sockets cost 2.42 ms
against 1.38 (means of whole-millisecond events), and the one-socket window suggests the
difference is in the per-socket part. Artery's `broadcast` lists the object's sockets and
then sends to each: listing goes through every socket and deserializes its attachment to find
its id, and each send is a separate call into JavaScript that decodes the object's identity
and the socket's id and looks the socket up again by tag. The TypeScript object loops over
`getWebSockets()` once, sending the same string. Each Artery call also runs on a pooled
instance under JSPI and, since objects keep nothing between calls, checks its table with
`CREATE TABLE IF NOT EXISTS` every time, where the TypeScript class does that once in its
constructor.

**Startup: Artery.** Fresh isolates started in 16 ms of CPU against 43, and first requests
were cheaper too. The TypeScript bundle is mostly libraries that must be evaluated before the
first request; zod alone is 80% of it.

**Size: TypeScript.** Artery uploads about twice as much (254 KiB gzipped against 129), and
514 KB of its 728 KB of wasm is the Markdown library. Both are far below Workers' limits, and
the bigger upload didn't make Artery slower to start.

## Caveats

- One region, one client machine, one day, and four requests in flight at most: this is
  per-request cost at low load, not throughput or behaviour under contention.
- Cloudflare's numbers are what it chooses to report: adaptive samples for the HTTP routes,
  whole milliseconds for the Durable Object. The local fan-out split is from `workerd` on one
  machine under `cf dev`, not production.
- `/post/:slug` compares `md` with `marked` as much as Blood with JavaScript. Both are
  complete Markdown implementations (`md` is CommonMark 0.31.2 plus GFM; `marked` is GFM), and
  the content was kept to what both render the same.
- The TypeScript app is one reasonable way to write it, not the fastest possible: zod costs
  size and startup, Hono adds a little per request. The Artery app is likewise written the
  usual Artery way, not tuned.
- Validation lengths count UTF-16 code units in TypeScript and bytes in Blood; the load only
  sends ASCII.
- Artery is pre-1.0, on a pre-alpha language. These numbers describe it as of this commit.

## What Artery could improve

- **Broadcast in one call.** A shim import that sends one string to all of an object's open
  sockets would replace 101 crossings with one, and skip deserializing every attachment (the
  socket id is already its tag). That is likely most of the fan-out gap.
- **A way to set up an object once.** Objects keep no state between calls by design, so the
  app checks its schema on every message. A per-object `init` hook (run once per instance, or
  once per schema version kept in storage) would remove a SQL statement from every call.
- **Cheaper D1 results.** Rows could be decoded straight into the app's structs (a derive
  from the query's columns) instead of generic `artery.Row` values that copy the column names
  for every row and look columns up by name, and the shim could encode `raw()` results with
  less work per value.
- **Less per-request overhead.** Every request pays ~0.1 ms to enter the module and come
  back. Combining the route probe with the run, and fewer copies of the request and response
  on the way in and out, would cut into it.
- **Size.** `artery build` doesn't run the wasm through a size optimizer such as
  `wasm-opt`, or minify the shim (39 KB, 11 KB gzipped).

Nothing the app needed was missing: D1, Durable Objects with SQLite storage, WebSockets with
the hibernation API, JSON bodies and HTML templates all worked as documented, and no Artery
bug turned up.
