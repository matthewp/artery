# Changelog

What changed in each release of [`artery-workers`](https://www.npmjs.com/package/artery-workers),
newest first. Artery is pre-alpha: until 1.0, any 0.x release may change the API. The same notes
are on the site's [Releases](https://artery.matthew-51c.workers.dev/releases) page.

## 0.2.0 (2026-12-25)

Faster requests, typed database rows, a start-up hook for Durable Objects and cheaper
broadcasts. Nothing in the 0.1 API was removed or renamed.

**Upgrading:** `npm install artery-workers@latest` (a `^0.1.0` range won't pick up 0.2), then
`npx artery test` and `npx artery build` (or `deploy`). Apps must be built again: the module and
the shim have to come from the same version.

- **Rows.** D1 services and Durable Objects can declare `rows(sql, params) -> artery.Rows`
  (`room.rows(..)` inside an object): the column names once, then the values, read in place with
  `rows.text(i, col)`, `.int`, `.real`, `.is_null`, `.value` and `.row(i)`. `@derive(artery.FromRow)`
  maps rows onto a struct by field name, with `rows.all()` and `rows.first()`; a missing column,
  an unexpected null or the wrong type fails with an `artery.BindingError` naming the field.
  `query` and `sql` still answer `Vec<artery.Row>`. In tests, `artery.Rows.from(rows)`.
- **`init` for Durable Objects.** An optional reserved operation, `fn init(obj: artery.Durable)
  fails { artery.BindingError }`, runs once each time an object starts, before any call, alarm
  or WebSocket event, with nothing else let in until it's done. The place for
  `CREATE TABLE IF NOT EXISTS`.
- **Broadcasting** is one call however many sockets are open, and has two variants:
  `room.broadcast_except(socket, text)` and `room.broadcast_tagged(tag, text)`, for sockets a
  route accepted with the new `artery.websocket_tagged(room, tags)`. As an operation:
  `artery.Sockets.broadcast(room, text, artery.Broadcast { tag, except }) -> u64`. In tests,
  `artery.SocketsControl.open_tagged(obj, tags)`.
- **Smaller builds.** `artery build` and `artery deploy` minify the JavaScript shim, and run
  binaryen's `wasm-opt -O2` when it's installed (`npm install -D binaryen`, or on `PATH`;
  `ARTERY_WASM_OPT` names another, or `0` turns it off). Without it the build is as before.
  `--debug` and `artery dev` skip both.
- **Less work per request.** A route that doesn't wait on a binding is answered in a single call
  into the module, without a promise; response headers, D1 and SQL results cross more cheaply;
  template escaping and literal route patterns are faster.
- **A faster first request.** The instance a Worker warms up when it loads now serves the first
  request (and the first event of each Durable Object) instead of being thrown away, and apps
  with a catch-all route are warmed up too.

## 0.1.0 (2026-12-23)

The first release.

- Routes as a service: `@derive(artery.Routes)`, with `@artery.get`, `post`, `put`, `patch` and
  `delete`, typed path parameters, and 404, 405 and HEAD handled.
- Parameters from the query string, form bodies (urlencoded and multipart), headers, cookies and
  JSON bodies with `@artery.from(..)`, refused with a 400 when missing or malformed.
- HTML templates checked when the program compiles, escaped for where each value goes, plus the
  `artery.Html` builder.
- KV namespaces, R2 buckets and D1 databases as services, one per binding, with in-memory
  versions for tests; R2 objects served with ETags and ranges.
- Durable Objects as services, with typed stubs, SQLite-backed storage, alarms and hibernatable
  WebSockets.
- Variables, outgoing fetch, request headers and `request.cf` values.
- The `artery` command: `new`, `test`, `build`, `dev` and `deploy`, checking bindings against
  `cloudflare.config.ts`.
