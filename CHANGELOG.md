# Changelog

What changed in each release of [`artery-workers`](https://www.npmjs.com/package/artery-workers),
newest first. Artery is pre-alpha: until 1.0, any 0.x release may change the API. The same notes
are on the site's [Releases](https://artery.matthew-51c.workers.dev/releases) page.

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
