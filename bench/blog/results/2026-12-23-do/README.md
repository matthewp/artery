# The fan-out, build against build (2026-12-23/24)

A comment sent to every WebSocket on a thread's Durable Object, measured on Cloudflare with
`fanout.mjs` and read back with `fanout-cpu.mjs` ([../../README.md](../../README.md)). What it
shows is in [RESULTS.md](../../RESULTS.md), "The fan-out".

Each window gave every build several threads, so several objects, and sent comments round all
of them in turn. Times are UTC.

| Window | Time | Sockets | Objects per build | Comments per object | Builds |
|---|---|--:|--:|--:|---|
| `bisect` | 23:36 to 23:44 | 100 | 3 | 300 | `old`, `new`, `plain`, `noinit`, `ts` |
| `one` | 23:47 to 23:52 | 1 | 8 | 100 | `old`, `new`, `plain`, `noinit`, `ts` |
| `diag` | 23:53 to 23:59 | 100 | 6 | 150 | `old`, `new`, `diag`, `ts` |
| `variants` | 00:08 to 00:12 | 100 | 10 | 60 | `diag`, `noblock`, `nojspi`, `defer` |
| `modes` | 00:20 to 00:29 | 100 | 16 | 300 | `modes` |
| `modes2` | 00:34 to 00:43 | 100 | 16 | 100 | `modes`, `old`, `ts` |
| `final` | 00:49 to 00:57 | 100 | 16 | 100 | `new`, `old`, `ts` |

The builds:

- `old`: Artery at 3a433f2, the first run's build.
- `new`: Artery at 4bce6a4, the second run's build. In `final`, the same with the warm-up
  instance kept for the first request.
- `ts`: the TypeScript app.
- `plain`: `new` without `wasm-opt` and without minifying the shim.
- `noinit`: `new` with the object's `init` removed and `CREATE TABLE IF NOT EXISTS` run on
  every message, as `old` does.
- `diag`: `new` with counters logged from the shim (instances made, `init` runs, pool size,
  memory, sockets).
- `noblock`: `diag` with `init` run without `blockConcurrencyWhile`.
- `nojspi`: `diag` with calls into the object made without JSPI.
- `defer`: `diag` with the broadcast's sends made after the call into the module returned.
- `modes`: `new` with the comment handler chosen by the minute (UTC minute mod 4): the module,
  plain JavaScript (the TypeScript app's handler), the module with deferred sends, and plain
  JavaScript plus an empty call into the module. In `modes2` the four are the module, plain
  JavaScript, plain JavaScript plus an empty call, and the same with the call made without JSPI.

Files:

- `fanout.json`: each window's times, builds and threads.
- `fanout-cpu.json`: per window and build, every object's mean CPU per comment from Workers
  Logs events (whole milliseconds, rounded down) with its histogram, and, where Cloudflare had
  them, its CPU per comment from per-minute sums in microseconds and its data center.
- `fanout-events-<window>.csv`: the events themselves (build, object, time, CPU ms, wall ms).
- `same-object.json`: for `modes` and `modes2`, each object's mean per handler.
- `fanout-final.csv`: this machine's round-trip time per comment in `final`.
