# Future npm Release Checklist

This repository is GitHub-first for now. Do not publish to npm until the route kit has been dogfooded in at least one real Next app and the API is stable enough to support.

Status (2026-12-06): the dogfooding precondition is met (Pixelbrew's landing page runs `createOgRoute` and `createSocialMetadata` from tag `v0.1.0-dogfood.20260630`), and the npm name `og-route-kit` is unclaimed.

## Publish Only When These Are True

- A real app uses `createOgRoute` and `createSocialMetadata` without package-local assumptions.
- The README quickstart matches the dogfooded route exactly.
- The example app builds from a clean clone.
- A clean consumer project can install the package from GitHub by commit or tag.
- `pnpm run ci` passes.
- `pnpm pack --dry-run` includes only expected package files.
- The npm package name is available or controlled by the maintainer.
- The maintainer is ready to support semver, changelogs, compatibility issues, and security updates.

## Publishing `0.1.0`

1. The first public version is `0.1.0` (`package.json` and `CHANGELOG.md` already say so).
2. [`release.yml`](../.github/workflows/release.yml) publishes on a `v*` tag push with npm provenance. It fails before publishing if the tag does not match the `package.json` version.
3. Add an `NPM_TOKEN` secret (an npm automation token with publish rights) in the GitHub repository settings.
4. From a clean `main`, run `git tag v0.1.0 && git push origin v0.1.0`. To publish manually instead, run `pnpm run ci && npm publish --provenance=false` from a clean checkout after `npm login`.
5. After the package is live, remove the install-from-GitHub note near the top of the README.

Keep using `pnpm pack --dry-run` as a package-shape check.
