# Publishing this bundle to the dsh plugin market

Not packaged into the npm tarball (it is outside `files`); it lives here as the
repo's own release notes.

## What the market actually requires

From `dshmarket`'s README (the market app, not the catalog):

- The market **only installs sources listed in the curated
  [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
  registry** — anything else is rejected.
- To be listed, open a PR **in that registry repo** with one entry. The site and
  the market pick it up automatically, usually within a day. Do not PR plugin
  entries against the market app repo.
- Installs prefer **repo-verified npm packages**, then author-supplied GitHub
  Release tarballs, then a full-repo GitHub source download — so publish to npm
  and keep `repository` in `package.json` pointing at the public repo.
- dsh 0.2.1+ additionally accepts a custom **Index source** (a format-1
  `index.json`) under *Plugins → Discover → Index sources*, which works without
  waiting for curation.

## Preflight

```bash
node test/check.mjs        # policy branches + live Host status + prompt parser + client mapping + manifest + patch + locales + icon
npm pack --dry-run         # tarball contents must stay at the 9 runtime files, including client.js
npm view dsh-plugin-codegraph-index version   # 404 = the name is still free
```

The bundle declares no dependencies and no build step, so a published tarball is
exactly what has been running locally.

## 1. Create and push the repo

```bash
cd <this package directory>
git init -b main
git add .
git commit -m "feat: prefer a workspace's CodeGraph index for code lookup"
git remote add origin git@github.com:Viper3Bytes/dsh-codegraph-plugs.git
git push -u origin main
```

`package.json` already carries
`repository: git+https://github.com/Viper3Bytes/dsh-codegraph-plugs.git`, which
npm shows as the repo link and the market uses to verify the package.

## 2. Publish to npm

```bash
npm login          # or: npm config set //registry.npmjs.org/:_authToken=<token>
npm publish        # publishConfig already sets access: public
```

Bump `version` before every later publish: npm never overwrites a version.

## 3. Point the profile at the published package

The local profile used to depend on this directory by a `link:` path; it now
tracks the registry copy. To move a profile over the same way, remove and
reinstall the bundle from the Plugins page (or
`dsh plugin --profile <name> add dsh-plugin-codegraph-index`) so it stops
depending on a path that exists on one machine.

## 4. PR one entry into the curated registry

In `awesome-dsh-plugin/awesome-dsh-plugin`, add one entry to the list, matching
the shape of the entries already there (name link, one-line description, npm
link). Draft:

```markdown
- **[dsh-plugin-codegraph-index](https://github.com/Viper3Bytes/dsh-codegraph-plugs)** — Prefers a workspace's CodeGraph index for code lookup (`codegraph_explore` plus the per-symbol tools), falls back to read/grep/glob when the directory has no index, and shows the CodeGraph MCP status in the session's composer dock. — `npm i dsh-plugin-codegraph-index`
```

## Optional: a self-hosted index source

Publish `index.json` (format 1) next to the repo or on any static host, then
others add the URL under *Plugins → Discover → Index sources*. This bypasses
curation entirely; the cost is one file to keep in sync with each release.
