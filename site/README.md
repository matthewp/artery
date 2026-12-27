# artery-site

Artery's own site, written in Artery: <https://artery.blood.gives/>, the Worker
`artery` (name in `cloudflare.config.ts`; no bindings).

```sh
npm install
npx artery test      # the site's tests, and the samples'
npx artery dev       # http://localhost:8787, rebuilt when app/ changes
```

## Deploying

The site deploys itself: every push to `main` starts a Cloudflare Workers Build of the Worker
`artery` (root directory `site`), which runs `npm run build:ci` and then `npx cf deploy`.
`tools/ci-build.sh` is that build command: on a machine with nothing but Node, it runs
`npm install` (the build sets `SKIP_DEPENDENCY_INSTALL`, since Cloudflare's own install would be
`npm ci` against the repo's top-level lockfile), installs Blood and, when there's no Clang 16+
with `wasm-ld`, a wasi-sdk Clang, at the versions pinned in `../tools/toolchain.env` (CI's
`setup-blood` action reads the same file), then runs `artery build`, which goes through
`wasm-opt` from the `binaryen` devDependency.

Builds and their logs: the Worker's Deployments page in the Cloudflare dashboard, or
`npx cf builds list --worker a172baa8ac6b4a07a7cc8e4dd45861c7` (the Worker's tag; its name
returns nothing) and `npx cf builds logs <build uuid>`.

By hand, only if a build can't run: `npm run deploy` (`artery deploy`: build, then `cf deploy`;
sign in once with `npx cf auth login`). Install `binaryen` first (`npm install`) so the module
is optimised.

- `app/site.blood`: the layout every page goes through, the code highlighter, and the routes
  (`site.App`: `/`, `/start`, `/guide`, `/guide/{topic}`, `/reference`, `/releases`, and a 404
  page for anything else).
- `app/home.blood`, `app/start.blood`, `app/guide.blood`, `app/reference.blood`,
  `app/releases.blood`: the pages, as templates. The reference is data (`site.reference_sections`):
  keep it in step with `artery/` when the API changes. Releases follow `../CHANGELOG.md`.
- `samples/`: the code the pages show, as a Blood package of its own that `artery test` compiles
  and runs. `app/snippets.blood` holds the pieces the pages show; a test checks each is still
  verbatim in its sample file, so after changing a sample, copy the changed lines there.
- `public/`: static files, served before the app (cf's Vite build picks them up):
  `og.png`, the share card behind every page's `og:image`, and `_headers` for its caching.
  It's rendered from `og/og.html` with the homepage's heart; after changing either, run
  `npm install --no-save playwright-core && node og/render.mjs` (set `CHROMIUM` to use a
  Chromium you have) and commit the new `og.png`.

Keep the content for people using Artery: what it is, how to start, how it works. Artery and
Blood are pre-alpha.
