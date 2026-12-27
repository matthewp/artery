# Releasing

Artery is published to npm as [`artery-workers`](https://www.npmjs.com/package/artery-workers)
by `.github/workflows/publish.yml` whenever a `v*` tag is pushed. It uses npm
[trusted publishing](https://docs.npmjs.com/trusted-publishers): GitHub Actions proves who it
is with OIDC, so there's no npm token in the repo, and npm adds a provenance statement on its
own. The workflow runs the same checks as CI, checks the tag is `v` + package.json's version,
skips the publish if that version is already on npm, and otherwise runs `npm publish`.

## Once: the first publish

npm only lets you add a trusted publisher to a package that already exists, so the first
version goes up by hand.

1. From a clean checkout of `main` at the commit to release (package.json says `0.1.0`):

   ```sh
   npm login                      # as matthewp
   npm pack --dry-run             # check the file list
   npm publish --access public    # asks for your 2FA code
   ```

2. Tag it, so the tags match npm:

   ```sh
   git tag v0.1.0 && git push origin v0.1.0
   ```

   The workflow runs the checks, sees 0.1.0 is already on npm, and skips the publish.

## Once: the trusted publisher

Add it when the next release is ready to tag: a new trusted publisher expires if it isn't
used for a publish within 2 days. On npmjs.com, package `artery-workers` → Settings → Trusted
publishing → GitHub Actions:

| Field | Value |
| --- | --- |
| Organization or user | `matthewp` |
| Repository | `artery` |
| Workflow filename | `publish.yml` |
| Environment name | (leave empty) |
| Allowed actions | tick **npm publish** |

Or from the command line (npm 11.15 or newer):

```sh
npm trust github artery-workers --file publish.yml --repo matthewp/artery --allow-publish
```

Trusted publishers created since 2026-09-03 allow only `npm stage publish` unless you also
allow `npm publish`. The workflow runs `npm publish`, so it must be allowed. (To approve each
release on npmjs.com instead, leave it unticked and change the workflow's last step to
`npm stage publish`.)

Once a release has gone out through the workflow, you can also turn off token publishing:
package Settings → Publishing access → "Require two-factor authentication and disallow
tokens". Trusted publishing keeps working.

## Every release after that

1. Bump the version (this also changes what `artery new` puts in new apps' package.json):

   ```sh
   npm version 0.1.1 --no-git-tag-version
   ```

2. Write the release notes, user-facing, in both places: a new section at the top of
   `CHANGELOG.md`, and the same at the top of the site's Releases page
   (`site/app/releases.blood`, with an assertion in `site/app/site_tests.blood` if you like).
   If the API changed, update the site's Reference (`site/app/reference.blood`) too.
3. Commit, push `main`, and wait for CI to pass.
4. Tag and push the tag:

   ```sh
   git tag v0.1.1
   git push origin v0.1.1
   ```

5. Watch it: `gh run watch` (or the Actions tab). When it's done, `npm view artery-workers`
   shows the new version, with provenance on its npm page.
6. The site redeploys itself: the push to `main` in step 3 started a Cloudflare Workers Build
   (see `site/README.md`), so the Releases page shows the new version once it finishes. Only if
   that build failed and can't be rerun, deploy by hand: `cd site && npm install && npm run deploy`.

If the publish step fails with a 404 or "not authorized", check the trusted publisher's
fields match exactly (user `matthewp`, repo `artery`, `publish.yml`, no environment) and that
`npm publish` is an allowed action. package.json's `repository.url` must stay
`git+https://github.com/matthewp/artery.git`.
