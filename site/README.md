# artery-site

Artery's own site, written in Artery: <https://artery.matthew-51c.workers.dev/>, the Worker
`artery` (name in `cloudflare.config.ts`; no bindings).

```sh
npm install
npx artery test      # the site's tests, and the samples'
npx artery dev       # http://localhost:8787, rebuilt when app/ changes
npx artery deploy    # build and cf deploy (sign in once with npx cf auth login)
```

- `app/site.blood`: the layout every page goes through, the code highlighter, and the routes
  (`site.App`: `/`, `/start`, `/guide`, `/guide/{topic}`, `/reference`, `/releases`, and a 404
  page for anything else).
- `app/home.blood`, `app/start.blood`, `app/guide.blood`, `app/reference.blood`,
  `app/releases.blood`: the pages, as templates. The reference is data (`site.reference_sections`):
  keep it in step with `artery/` when the API changes. Releases follow `../CHANGELOG.md`.
- `samples/`: the code the pages show, as a Blood package of its own that `artery test` compiles
  and runs. `app/snippets.blood` holds the pieces the pages show; a test checks each is still
  verbatim in its sample file, so after changing a sample, copy the changed lines there.

Keep the content for people using Artery: what it is, how to start, how it works. Artery and
Blood are pre-alpha.
