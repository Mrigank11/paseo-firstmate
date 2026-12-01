# Deck code quality: real source for browser code, plus fast lint and format

Source: the approved plan canvas (deck-code-quality-plan). All six steps ship in one PR, one commit per step. No behaviour change.

## Goal

The deck's browser code (about 90 KB of JS and CSS) is written as text inside server files, so no editor, typechecker or linter sees it. Write it as real files, build them into the strings the page inlines, and add oxlint and oxfmt.

## Constraints

- The page stays one file with inline script and style (Lavish shows it in a sandboxed frame with no origin).
- Paseo compiles the plugin with esbuild 0.25 and no custom loaders, so the plugin keeps shipping plain `.ts`. Generated strings are committed.
- Tests write temp files only under `os.tmpdir()`.
- `expected.html` is regenerated only for formatting or whitespace changes (esbuild re-prints the scripts), and the PR says so.

## Steps

1. **oxlint.** `.oxlintrc.json`, fix today's warnings or allow them with a reason, `pretest` runs it.
2. **oxfmt.** `.oxfmtrc.json` and one mechanical reformat commit (skippable in review).
3. **Build step.** `scripts/build-assets.mjs` (esbuild) writes `server/generated/assets.ts`. Sources live in `browser/`: `style.css`, small scripts. A test rebuilds and fails if the committed file is stale. A browser tsconfig typechecks `browser/`.
4. **Card drawer.** `shared/card.ts` becomes a typed module: the server imports it, the build bundles the same code for the page. The `new Function` evaluation and the `__PLACEHOLDER__` replacement go away.
5. **Page and navigator scripts.** `browser/page.ts`, `browser/nav.ts`. Runtime values (project, feed address) arrive as a JSON block, not spliced into code.
6. **idiomorph from npm** (bundled into the page script) instead of the vendored string, and type-aware oxlint (oxlint-tsgolint).

## Verification

Full test suite (no new failures beyond the 11 known on main), `npm run typecheck`, lint, the stale-asset test, then an isolated demo on `~/.paseo-fm-v2` checked in Firefox at window width minus 360.
