# Changelog

What changed in each release of [`artery-workers`](https://www.npmjs.com/package/artery-workers),
newest first. Artery is pre-alpha: until 1.0, any 0.x release may change the API. The same notes
are on the site's [Releases](https://artery.blood.gives/releases) page.

## Unreleased

- **New apps shrink their module wherever they build.** Apps from `artery new` have `binaryen` in
  their devDependencies, so `artery build` and `artery deploy` run `wasm-opt` on any machine,
  including CI, with nothing else to install. In an existing app, `npm install -D binaryen` does
  the same.

## 0.4.0 (2026-12-27)

Apps build with Vite and the Cloudflare Vite plugin, not Wrangler. Nothing in the Blood API changed.

**Upgrading:** `npm install artery-workers@latest` (a `^0.3.0` range won't pick up 0.4), then, in
the app:

```sh
npm uninstall wrangler
npm install -D vite @cloudflare/vite-plugin@2 cf@latest
```

Run `npx artery dev` or `npx artery deploy` once: it writes `vite.config.ts` if the app doesn't
have one (commit it). Move any static files into `public/`. A `wrangler.config.ts` and a
`.wrangler/` folder can be deleted. Then `npx artery test` and build or deploy again: the module
and the shim have to come from the same version.

- **Apps build with Vite, not Wrangler.** `cf` now builds and serves an Artery app with Vite and
  the [Cloudflare Vite plugin](https://developers.cloudflare.com/workers/vite-plugin/), so the
  only config is `cloudflare.config.ts`, plus a `vite.config.ts` that never needs changing (Vite
  looks for one in the project, and it puts Artery's plugin next to Cloudflare's, from the new
  `artery-workers/vite` export). New apps from `artery new` come with it.
- **Static files go in `public/`** and are served before the app, with `public/_headers` for
  their headers; no other setting is needed.
- The Worker's JavaScript is minified by the Vite build, so `artery build` leaves
  `build/shim.mjs` as it is.
- Without the Vite plugin in `package.json`, `artery dev` and `artery deploy` stop and say what to
  install, and they point out a leftover `wrangler.config.ts`.

## 0.3.0 (2026-12-25)

More for Durable Object storage: transactions, results read a page at a time, and erasing an
object. Thanks to Rafał Krzyważnia ([@ribelo](https://github.com/ribelo)) for all three.

**Upgrading:** `npm install artery-workers@latest` (a `^0.2.0` range won't pick up 0.3), then
`npx artery test` and `npx artery build` (or `deploy`). Apps must be built again: the module and
the shim have to come from the same version. One rename may be needed: an object operation can
no longer be named `is_atomic` (see the last item below).

- **Atomic operations** ([#3](https://github.com/matthewp/artery/pull/3)). `@artery.atomic` on an
  operation makes the whole call one SQLite transaction: what it writes (SQL and keys) is kept if
  it answers, and undone if it fails or traps. A SQL error it catches undoes only that statement.

  ```blood
  @artery.atomic
  fn transfer(book: artery.Durable, from: str, to: str, amount: i64) fails { artery.BindingError };
  ```

  `book.rollback()` undoes everything the operation writes, and the call still answers (a dry
  run). An atomic operation can't wait on anything: KV, D1, R2, fetch, alarms, `delete_all` and
  calls to other objects fail the call, undone. `init` can be atomic too. Also new:
  `book.database_size()`, the database's size in bytes.
- **SQL cursors** ([#4](https://github.com/matthewp/artery/pull/4)). For results too big to read
  at once, `sql_open(query, params) -> artery.SqlCursor` runs the statement, and each
  `sql_next(cursor, max_rows, max_bytes) -> artery.SqlPage` steps it only as far as the page
  needs. A page has `rows`, an `artery.Rows` like `rows()` and D1 results give (so
  `page.rows.all()` fills `@derive(artery.FromRow)` structs), `done`, and `truncated_bytes` /
  `next_row_bytes` for a row that didn't fit (the next call starts with it). `sql_close(cursor) -> artery.SqlStats` answers rows read and
  written; a cursor left open is closed when the call ends. `artery.row_size(row)` is how
  `max_bytes` counts.

  ```blood
  let c = book.sql_open("SELECT name, balance FROM accounts", [])?
  while true {
      let page = book.sql_next(c, 500, 65536)?
      let accounts: Vec<Account> = page.rows.all()?
      ..
      if page.done { break }
  }
  let _ = book.sql_close(c)?
  ```
- **`delete_all()`** ([#5](https://github.com/matthewp/artery/pull/5)) erases everything an
  object stores: its SQL tables, keys and alarm. Not allowed in an atomic operation. The object's
  `init` runs again before its next event.
- **In tests**, `artery.Storage.Memory` has no transactions: an atomic operation runs like any
  other. `artery.StorageControl.rolled_back(obj)` says whether it called `rollback()`,
  `.open_cursors(obj)` counts cursors left open, and `.set_database_size(obj, bytes)` sets what
  `database_size` answers. Cursors page through the rows set with `.answer_sql`.
- `artery.Rows` compare with `==`: equal when they have the same columns and values.
- An object operation can no longer be named `is_atomic`: the derive now writes
  `Room.is_atomic`, and the compiler says so.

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
