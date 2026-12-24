# Blog benchmark results: Artery vs TypeScript

Measured on Cloudflare Workers, twice on 2026-12-23: first with Artery as it was at commit
3a433f2 (artery-workers 0.1.0 plus later commits), then again after a round of performance
work on the gaps the first run found (commits 671fb2e to 5ae8d5d). The same blog both times,
in Artery (Blood compiled to WebAssembly) and as an ordinary TypeScript Worker (Hono, `marked`,
zod), unchanged between the runs. Both runs used the same method, and both apps were deployed
afresh for each, so the TypeScript numbers show how much the platform itself moved between the
two windows. [README.md](README.md) says how to run it again. Raw data:
[results/2026-12-23/](results/2026-12-23/) (first run) and
[results/2026-12-23-after/](results/2026-12-23-after/) (second run).

The comment fan-out was then measured a third time, on its own: the old build, the new build and
TypeScript side by side, each with many Durable Objects ([results/2026-12-23-do/](results/2026-12-23-do/)).
The two runs gave each app one object, and one object says as much about the machine it landed
on as about the code ("The fan-out" below).

## Summary

CPU time per request, median, as Cloudflare reports it:

| Route | Artery, first run | Artery, second run | TypeScript, first run | TypeScript, second run | Artery ÷ TS, second run |
|---|--:|--:|--:|--:|--:|
| `GET /hello` (fixed cost) | 0.25 ms | **0.175 ms** | 0.14 ms | 0.123 ms | 1.42× (was 1.82×) |
| `GET /` (50 posts from D1, list page) | 1.05 ms | **0.82 ms** | 0.70 ms | 0.66 ms | 1.23× (was 1.50×) |
| `GET /post/:slug` (~20 KB of Markdown) | 1.15 ms | **1.03 ms** | 3.06 ms | 2.65 ms | 0.39× (was 0.38×) |
| `POST /api/posts` (JSON, validation, D1 insert) | 0.78 ms | **0.72 ms** | 0.65 ms | 0.63 ms | 1.14× (was 1.20×) |
| Comment to 100 WebSockets (in the Durable Object) | 2.52 ms | **1.64 ms** | 1.43 ms | 1.43 ms | 1.15× (was 1.76×) |

The fan-out row is from the side-by-side measurement: the first run's build, the second run's
and TypeScript in the same window, the median of 16 objects each. The two runs themselves, with
one object per app, read 2.42 and 3.24 ms for Artery and 1.38 and 1.54 for TypeScript.

| | Artery, first run | Artery, second run | TypeScript (both runs) |
|---|--:|--:|--:|
| Upload, gzipped (`sizes.mjs`) | 260,705 B | 252,858 B | 131,817 B |
| Startup CPU of a fresh isolate (median of 10) | 16.0 ms | 17.8 ms | 42.6 ms, then 46.7 ms |

- **The fixed cost per request roughly halved.** Artery's extra CPU over TypeScript on
  `/hello` went from 0.11 ms to 0.05 ms at the median. TypeScript itself was 12% cheaper in
  this window, so not all of Artery's 30% drop is Artery's; measured against TypeScript in the
  same window, the gap is less than half what it was.
- **The D1 list page closed most of its gap.** `GET /` went from 0.35 ms over TypeScript to
  0.15 ms. The insert route moved less, 0.13 ms over to 0.09.
- **Markdown stayed where it was.** `/post/:slug` is still well under half TypeScript's CPU
  (0.39×), with a p99 of 2.9 ms against 11.4.
- **The fan-out got cheaper, though the second run read as worse.** That run's one Artery
  object cost 3.24 ms per comment against 2.42 in the first. It was the machine: roughly one
  object in six costs about twice what its neighbours do, for as long as it lives, in every
  build, TypeScript included. Side by side over 16 objects each, a comment to 100 sockets costs
  the new build 1.64 ms at the median object, the old build 2.52 and TypeScript 1.43. Per
  socket the new build now costs what TypeScript does; what's left is about 0.2 ms per message.
- **Bundles are 3% smaller gzipped**, not more: the Markdown library is most of the module, and
  `wasm-opt` takes only 5% off it. Startup didn't change beyond noise.
- **Parity held:** both deployments answered all 60 checks with the same bytes
  ([parity.txt](results/2026-12-23-after/parity.txt)). No request failed in either run.

## What changed in Artery between the runs

The first run's "What Artery could improve" list (below), point by point:

- **Broadcast in one call.** `room.broadcast(text)` is now one import that loops over
  `ctx.getWebSockets()` in JavaScript, where it used to list the sockets (deserializing each
  one's attachment) and then make a separate call per socket. New variants:
  `room.broadcast_except(socket, text)` and `room.broadcast_tagged(tag, text)`, for sockets a
  route accepted with `artery.websocket_tagged(room, tags)`.
- **Setting up an object once.** An optional `init(obj)` operation runs once each time an object
  starts, inside `blockConcurrencyWhile`. The bench app's `CREATE TABLE IF NOT EXISTS` moved
  there from every message.
- **Leaner D1 results.** `rows(sql, params) -> artery.Rows` sends the column names once and
  every cell's text in one `encodeInto`, and reads cells in place; `@derive(artery.FromRow)`
  maps rows onto the app's structs. The bench app's index, post and comment history use it.
  Encoding the index page's 50 rows went from 62 to 26 µs locally.
- **Less per-request overhead.** A route that doesn't wait is decoded once and run in a single
  call into the module (the route probe and the run used to be two calls with two decodes),
  and the shim's `fetch` returns the `Response` without a promise. Response headers are built
  as a plain object rather than pairs: in `workerd`, each header pair cost ~3 µs more. Literal
  routes match without splitting the path, and template escaping goes through a lookup table.
- **Size.** Release builds run `wasm-opt -O2` when it's installed and minify the shim:
  the module went from 733 KB (as Blood built it, with the new code) to 690 KB, and the shim
  from 39 KB to 24 KB (8 KB gzipped).

One more change came after the second run and is in the side-by-side fan-out's new build: the
instance the shim warms up at load is now kept for the first request. A Worker refuses the
`Response` with a body that the warm-up built, so the instance was dropped, in both runs' builds,
and the first request of every isolate (and the first event of every Durable Object) made
another.

## Second run in detail

Same method as the first run (below): 1,200 requests per app per route, interleaved, 10
warm-up requests each first; 1,200 comments to 100 sockets, then 1,200 to one. Windows
22:43 to 22:57 UTC. Every table is in [tables.md](results/2026-12-23-after/tables.md).

| Route | App | p50 | p90 | p99 | p99.9 |
|---|---|--:|--:|--:|--:|
| `GET /hello` | Artery | 0.17 ms | 0.25 ms | 0.46 ms | 0.73 ms |
| `GET /hello` | TypeScript | 0.12 ms | 0.16 ms | 0.34 ms | 0.62 ms |
| `GET /` | Artery | 0.82 ms | 1.27 ms | 2.64 ms | 10.58 ms |
| `GET /` | TypeScript | 0.66 ms | 1.04 ms | 2.48 ms | 7.01 ms |
| `GET /post/:slug` | Artery | 1.03 ms | 1.55 ms | 2.88 ms | 3.75 ms |
| `GET /post/:slug` | TypeScript | 2.65 ms | 4.19 ms | 11.38 ms | 24.32 ms |
| `POST /api/posts` | Artery | 0.72 ms | 0.97 ms | 2.64 ms | 5.14 ms |
| `POST /api/posts` | TypeScript | 0.63 ms | 0.83 ms | 2.34 ms | 4.20 ms |

Tails improved most where the first run was worst: `/hello`'s p99.9 went from 7.87 ms to
0.73 (TypeScript: 2.54 to 0.62), and `/post`'s p99 from 3.47 to 2.88. `GET /`'s p99.9 is
higher (10.6 ms against 5.9), from a handful of requests.

Comments (Workers Logs, CPU in whole milliseconds per message; one object per app, and
Artery's was on a slow machine, see "The fan-out"):

| | Messages | mean | p50 | p90 | p99 | p99.9 |
|---|--:|--:|--:|--:|--:|--:|
| Artery, 100 sockets | 1,200 | 3.24 ms | 3 ms | 4 ms | 11 ms | 43 ms |
| TypeScript, 100 sockets | 1,200 | 1.54 ms | 1 ms | 2 ms | 5 ms | 32 ms |
| Artery, 1 socket | 1,200 | 0.12 ms | 0 ms | 0 ms | 2 ms | 5 ms |
| TypeScript, 1 socket | 1,200 | 0.004 ms | 0 ms | 0 ms | 0 ms | 2 ms |

Cold start (medians of the 10 probes, ranges in [coldstart.json](results/2026-12-23-after/coldstart.json)):

| | Artery, first → second run | TypeScript, first → second run |
|---|--:|--:|
| Startup time `cf deploy` reports | 15 → 14 ms | 41.5 → 37 ms |
| Startup CPU, per analytics | 16.0 → 17.8 ms | 42.6 → 46.7 ms |
| First `/hello`: request CPU | 1.12 → 0.93 ms | 2.25 → 2.24 ms |
| First `/post/:slug`: request CPU | 12.6 → 14.3 ms | 34.0 → 33.5 ms |

TypeScript's round 1 probe is left out of its medians: analytics show its version serving two
requests and no startup, so it wasn't a fresh isolate.

Size (`sizes.mjs`, [sizes.json](results/2026-12-23-after/sizes.json)):

| | First run (raw / gzip -9) | Second run (raw / gzip -9) |
|---|--:|--:|
| Artery `app.wasm` | 727,545 / 249,362 B | 690,274 / 244,134 B |
| Artery `shim.mjs` + `worker.js` | 39,787 / 11,343 B | 24,340 / 8,724 B |
| **Artery total** | **767,332 / 260,705 B** | **714,614 / 252,858 B** |
| TypeScript bundle | 568,957 / 131,817 B | the same |

Memory per request (p50): Artery's `/hello` isolate used 3.4 MB (was 4.4) with 1.2 MB of wasm
memory (was 2.4); `/post` used 9.2 MB (was 6.2) with 2.6 MB of wasm memory (was 1.4), against
TypeScript's 14.0 MB.

### Where `/hello`'s remaining overhead goes

Profiled locally (`workerd` with 18 realistic request headers, V8's sampling profiler) after
the changes, a `/hello` costs about 190 µs of process CPU for Artery against 170 for
TypeScript. The isolate's share of Artery's request splits roughly into: building the
`Response` and V8's native glue (URL, method and header getters), which TypeScript pays as
well; about a fifth in the shim's JavaScript (writing method, URL and request handle into the
module's memory, reading back status, headers and body, building the response object); and
about an eighth in the module itself (decoding the request, matching the route, running the
handler, encoding the response). The one JS-to-wasm call and the copies in and out are what
Hono doesn't do; Hono's routing and context objects are what Artery doesn't. Routes that wait on
a binding also run under JSPI, ~20 µs a request on `workerd`.

### The fan-out

The second run's fan-out number (3.24 ms per comment, up from 2.42) was not the code. A Durable
Object lives on one machine, and some machines cost about twice the CPU of others for the same
work. Each run gave each app a single object, so each number was one draw. Measured side by
side over many objects (`fanout.mjs`: every build gets several comment threads, each its own
object with 100 sockets, and comments go round all of them in turn), the new build is the
cheaper one:

| Build | Objects | Median object | The others | Slow objects |
|---|--:|--:|--:|--:|
| Artery, first run's build (3a433f2) | 16 | 2.52 ms | 2.25 to 2.77 ms | 4.21, 4.80 ms |
| Artery, new build | 16 | **1.64 ms** | 1.33 to 1.98 ms | 3.49 ms |
| TypeScript | 16 | 1.43 ms | 1.23 to 1.61 ms | 3.01, 3.12 ms |

Mean CPU per comment over each object's 100 comments, from Workers Logs events (whole
milliseconds, rounded down); 2026-12-24, 00:49 to 00:57 UTC. Three earlier windows the same
evening, with fewer objects, had the same shape (slow objects in bold):

| Window (UTC) | Artery, first run's build | Artery, new build | TypeScript |
|---|---|---|---|
| 23:36 to 23:44, 3 objects each | 2.38, 2.40, 2.62 | 1.50, 1.51, **3.15** | 1.26, 1.34, 1.37 |
| 23:53 to 23:59, 6 objects each | 2.29 to 2.71 | 1.50 to 1.77, **3.99** | 1.18 to 1.69 |
| 00:35 to 00:43, 16 objects each | 2.32 to 2.80, **5.33** | (not in this window) | 1.23 to 1.65, **2.38**, **2.72**, **3.17** |

What says the slow objects are their machines and not the code:

- **Every build has them**, the TypeScript Worker included, and they cost each build about the
  same factor (1.6× to 2.3×).
- **A slow object is slow from its first connection** and stays so for the whole window. Its
  connection events averaged 0.2 to 0.8 ms of CPU against 0.05 to 0.1 on other objects.
- **In one object, both ways of handling a comment slow down together.** A build that handled
  comments in the module during some minutes and in plain JavaScript (the TypeScript handler's
  own code) during others cost 1.88 and 1.55 ms on its eleven ordinary objects, and 3.22 and
  2.59 ms on its five slow ones ([same-object.json](results/2026-12-23-do/same-object.json)).
- **Taking things out of the new build changed nothing.** Builds without `wasm-opt` and
  minifying, without `init` (creating the table on every message, as before), without
  `blockConcurrencyWhile`, without JSPI on object calls, and with the sends made after the call
  into the module had returned, all had slow objects at the same rate. Counters logged from the
  shim showed a slow object doing nothing extra: one `init` per start, one instance reused for
  every event, no restarts within the window.
- **Most slow objects ran in one data center** (objects landed in ORD or IAD, and nearly all
  the slow ones were in ORD), though most objects in ORD were ordinary.

Cloudflare has a finer number than the whole-millisecond events: each object's CPU per minute
in microseconds, with the messages it sent (GraphQL `durableObjectsPeriodicGroups`). By that
measure a comment costs half to three quarters of a millisecond more than the events' mean, as
rounding down would have it, and the builds compare the same way. Medians over each build's objects:

| | Artery, first run's build | Artery, new build | TypeScript |
|---|--:|--:|--:|
| Comment to 100 sockets (23:36 window, 3 objects) | 2.88 ms | 2.12 ms | 1.94 ms |
| Comment to 100 sockets (23:53 window, 6 objects) | 2.91 ms | 2.28 ms | 2.03 ms |
| Comment to 100 sockets (00:49 window, 16 objects) | 3.16 ms | 2.37 ms | 2.17 ms |
| Comment to 1 socket (8 objects) | 0.50 ms | 0.43 ms | 0.25 ms |

By this measure the new build costs 1.09× TypeScript in the last window, where the first run's
build costs 1.46×. Taking the first and last rows, a socket costs the new build about 17 µs,
the same as TypeScript (the first run's build: 24 µs), and a message costs it a fixed 0.18 ms
more than TypeScript: entering the module, decoding the comment, the insert and encoding the
answer.
That agrees with the local measurements, which the second run's number had seemed to
contradict: in-process (`local-cpu.mjs`), a comment's own JavaScript and wasm work went from
~430 µs to ~92 µs between the builds, and under `workerd` the whole process spent the same
per comment for either build and for TypeScript.

For the two runs above this means: the first run's 2.42 ms was an ordinary object of that
build, the second run's 3.24 ms was the new build on a slow machine, and TypeScript's 1.38 and
1.54 were both ordinary. The one-socket windows (0.04 and 0.12 ms for Artery) are events that
nearly all round down to zero, so their means count only the occasional slow event.

# First run (Artery at 3a433f2)

## Summary (first run)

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
