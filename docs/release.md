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

## Publishing

The first public version is `0.1.0` (`package.json` and `CHANGELOG.md` already say so). There are two ways to publish a version; both end with the same package on npm.

### Local publish

1. `npm login` as a maintainer with publish rights to `og-route-kit`.
2. From a clean checkout of `main`, run `pnpm run ci && npm publish --provenance=false`. Provenance only works from CI, so local publishes turn it off.
3. Push the matching tag: `git tag v<version> && git push origin v<version>`. The workflow below runs, sees the version is already published, and skips.

### Tag-driven workflow

1. Add an `NPM_TOKEN` secret (an npm automation token with publish rights) in the GitHub repository settings.
2. From a clean `main`, run `git tag v<version> && git push origin v<version>`.

[`release.yml`](../.github/workflows/release.yml) runs on every `v*` tag push. It fails before publishing if the tag does not match the `package.json` version, runs `pnpm run ci`, then publishes with npm provenance. If that version already exists on npm, it prints a notice and skips publishing, so a tag push after a local publish succeeds. If the registry check itself fails (anything other than "not found"), the workflow fails instead of guessing.

Keep using `pnpm pack --dry-run` as a package-shape check.
