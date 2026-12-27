# Blog benchmark: Artery vs TypeScript

The same small app twice: a multi-user blog with live comments, once in Artery (Blood compiled
to WebAssembly, `artery/`) and once as an ordinary TypeScript Worker (`ts/`). Both are deployed
to Cloudflare and loaded alike, and Cloudflare's own analytics say how much CPU each request
took. The results and what they mean are in [RESULTS.md](RESULTS.md); raw data is under
`results/<date>/`.

## The app

Posts are Markdown in D1. Each post's comment thread is a Durable Object (SQLite-backed) that
the post's readers connect to over WebSockets (the hibernation API).

| Route | What it does | What it measures |
|---|---|---|
| `GET /hello` | `Hello, world!` as text | the fixed cost of a request |
| `GET /` | reads the 50 latest posts from D1, renders a list page | typical server rendering |
| `GET /post/:slug` | reads one post, renders its ~20 KB of Markdown | compute |
| `POST /api/posts` | parses and checks a JSON body, inserts a draft into D1, answers JSON | glue: body, validation, a binding |
| `GET /post/:slug/live` | a WebSocket to the post's comment thread | (setup for the next row) |
| comments | a comment sent on one socket is stored and sent to all 100 sockets | CPU per message in the Durable Object |

| | Artery (`artery/`) | TypeScript (`ts/`) |
|---|---|---|
| Routing | `@derive(artery.Routes)` | Hono |
| Templates | `@derive(artery.Template)` | Hono's `html` helper |
| Markdown | Blood's `md` package (CommonMark 0.31.2, GFM options) | `marked` |
| JSON body | `@artery.from(json)` into a `@derive(std.Json)` struct | zod via `@hono/zod-validator` |
| Durable Object | `@derive(artery.DurableObject)`, Artery's shim | `DurableObject` class |
| Build | `artery deploy` (Blood to wasm, then `cf deploy`) | `cf deploy` (Vite and the Cloudflare plugin, minified) |

Both apps answer every route with the same bytes, given the same data. `parity.mjs` checks this.
The seeded Markdown sticks to what both renderers write the same way: headings, paragraphs,
emphasis, inline code, links, tight lists, fenced code and blockquotes (two lists of a kind in
a row are avoided: `marked` writes a loose list's items as `<li><p>`, CommonMark as `<li>\n<p>`).

## Running it

Needs Node 24, Blood 0.0.19 and Clang 16+ (for the Artery build), and `cf` signed in to the
Cloudflare account to use. Install each app's packages first: `npm install` in `artery/` and
in `ts/`.

### Seed data

```sh
node seed/seed.mjs        # writes seed/migrations/0001_seed.sql: the schema and 60 posts
```

The generator is deterministic, so the file is the same every time.

### Locally

```sh
./local.sh                # both apps under cf dev, freshly seeded: artery :8852, ts :8851
node parity.mjs http://localhost:8852 http://localhost:8851
kill -- $(cat /tmp/blog-dev.pids)
```

### On Cloudflare

Make a D1 database for each app (same location), seed both, deploy:

```sh
cf d1 create --name blog-bench-artery --primary-location-hint enam   # note each uuid
cf d1 create --name blog-bench-ts --primary-location-hint enam
(cd artery && cf d1 migrations apply <artery db uuid> --dir ../seed/migrations)
(cd ts && cf d1 migrations apply <ts db uuid> --dir ../seed/migrations)
(cd artery && BLOG_D1_ID=<artery db uuid> npx artery deploy)
(cd ts && BLOG_D1_ID=<ts db uuid> npm run deploy)
node parity.mjs https://blog-bench-artery.<subdomain>.workers.dev https://blog-bench-ts.<subdomain>.workers.dev
```

Both Workers use the same compatibility date (2026-12-22), default placement (no Smart
Placement), observability on, and the Durable Object class through `ctx.exports` (no binding).

### Load and CPU

```sh
node load.mjs <artery url> <ts url> --n 1200 --out results/<date>
node load.mjs <artery url> <ts url> --n 1200 --routes comments --clients 1 --out results/<date>
# wait a few minutes for analytics, then:
CLOUDFLARE_ACCOUNT_ID=<account id> node cpu.mjs results/<date>
BLOG_D1_ID_ARTERY=<uuid> BLOG_D1_ID_TS=<uuid> node coldstart.mjs <artery url> <ts url> --out results/<date>
CLOUDFLARE_ACCOUNT_ID=<account id> node coldstart.mjs --read --out results/<date>   # minutes later
node sizes.mjs results/<date>          # upload sizes, raw and gzipped, from the last builds
node report.mjs results/<date>         # the tables in RESULTS.md
```

`load.mjs` runs each route as its own time window (10 warm-up requests per app first, outside
the window). Within a window the apps take turns: each step sends one request to each app at
once, with two steps in flight, and which app goes first alternates. The comments window
connects 100 WebSockets to each app's thread, then sends 1,200 comments per app from one
socket, each after all 100 sockets got the one before (`--clients 1` makes a window called
`comments-1` with one socket instead). `--routes hello,index` runs only some.
It writes `windows.json` and `client.csv` (this machine's time to first byte and total time
per request; secondary, from one location).

`cpu.mjs` asks Cloudflare for each window. HTTP routes come from GraphQL analytics,
`workersInvocationsAdaptive` (CPU, wall time, memory, GC and startup CPU quantiles, in
microseconds). The comment windows come from Workers Logs (the observability telemetry query
API): one event per WebSocket message the Durable Object handled, with its CPU in whole
milliseconds. (GraphQL's Durable Object datasets had no rows for these objects when the runs
were read; they fill in later, see `fanout-cpu.mjs` below.) It takes
`CLOUDFLARE_API_TOKEN` (Account Analytics and Workers Observability read), or else cf's OAuth
token (run any `cf` command first to refresh it). It writes `cpu.json`.

`coldstart.mjs` measures first requests: it redeploys both apps (10 rounds by default), waits
30 seconds, sends one request to each, and later (`--read`) finds that request in analytics
by its version: startup CPU, request CPU, wall time. It writes `coldstart.json`.

### The fan-out, build against build

One Durable Object runs on one machine, and machines differ: in these runs roughly one object
in six cost twice the CPU of its neighbours for the whole window, in every build, TypeScript
included. So one object per app (what `load.mjs` measures) can't tell a change in a build from
the luck of where its object landed. `fanout.mjs` measures only the fan-out, for any number of
builds side by side, each with several comment threads (objects):

```sh
# each build deployed under its own name (BLOG_NAME; BLOG_D1_NAME and BLOG_D1_ID for the database)
(cd artery && BLOG_NAME=fanout-new BLOG_D1_NAME=<db> BLOG_D1_ID=<uuid> npx artery deploy)
node fanout.mjs old=<url> new=<url> ts=<url> --threads 16 --n 100 --out results/<date>-do
node fanout.mjs old=<url> new=<url> ts=<url> --threads 8 --n 100 --clients 1 --label one --out results/<date>-do
# later (the per-minute sums of a new Worker can take half an hour; run it again then):
CLOUDFLARE_ACCOUNT_ID=<account id> node fanout-cpu.mjs results/<date>-do
```

Every thread gets `--clients` sockets (100 by default); comments then go round all the threads
of all the builds in turn, each sent once every socket on its thread has the one before, so
only one comment is in flight at a time. `fanout-cpu.mjs` reports each object on its own, from
Workers Logs (whole milliseconds, rounded down, per message) and from GraphQL's
`durableObjectsPeriodicGroups` (each object's CPU in microseconds and messages sent, per
minute, and its data center). Compare builds by the median over their objects, and look at the
whole list: a build whose objects are all slow is slow, one with a few slow objects met slow
machines.

`local-cpu.mjs` (after `npx artery build` in `artery/`) runs the Artery build's shim and module in
Node, with D1 on `node:sqlite` and a stand-in comment thread of 100 sockets, and prints CPU per
request for each route and the instance pool's memory (`--prof` writes a CPU profile). It's a
quick check on a change to Artery, not a substitute for Cloudflare's numbers.

`local-fanout.mjs` (with `./local.sh` running) measures the whole local `workerd` process's
CPU per comment with 1 and with 100 sockets, a check on what Cloudflare's numbers leave out.

### Cleaning up

```sh
cf workers delete blog-bench-artery --force     # also removes its Durable Object namespace
cf workers delete blog-bench-ts --force
cf d1 delete <artery db uuid> --force
cf d1 delete <ts db uuid> --force
```
