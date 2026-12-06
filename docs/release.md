# npm Release Checklist

`og-route-kit` is published on npm. The checklist below is what to confirm before each release.

Status (2026-12-06): `0.1.0` is on npm. Pixelbrew's landing page dogfoods `createOgRoute` and `createSocialMetadata` (from tag `v0.1.0-dogfood.20260630`).

## Before Each Release

- A real app uses `createOgRoute` and `createSocialMetadata` without package-local assumptions.
- The README quickstart matches the dogfooded route exactly.
- The example app builds from a clean clone.
- A clean consumer project can install the package from GitHub by commit or tag.
- `pnpm run ci` passes.
- `pnpm pack --dry-run` includes only expected package files.
- The npm package name is available or controlled by the maintainer.
- The maintainer is ready to support semver, changelogs, compatibility issues, and security updates.

## Publishing

Releases are published only by [`release.yml`](../.github/workflows/release.yml), using npm trusted publishing over OIDC. No `NPM_TOKEN` secret, or any other npm credential, is stored in the repository or needed in CI.

To release:

1. Bump the version in `package.json` and `CHANGELOG.md` on `main`.
2. From a clean `main`, run `git tag v<version> && git push origin v<version>`.

The workflow runs on every `v*` tag push. It installs npm 11 (trusted publishing needs npm 11.5.1 or newer, and Node 22 ships npm 10.x), fails if the tag does not match the `package.json` version, runs `pnpm run ci`, then runs `npm publish --provenance --access public`. npm authenticates the job through GitHub's OIDC token (`id-token: write`) and the trusted publisher configured for this repository and workflow. If that version already exists on npm, the workflow prints a notice and skips publishing. If the registry check itself fails (anything other than "not found"), the workflow fails instead of guessing.

There is no token fallback. If OIDC authentication fails, the publish step fails and the release does not happen; fix the trusted publisher settings and re-run the job rather than adding a token.

### Trusted publisher settings

On the package settings page on npmjs.com, the trusted publisher connection must point at repository `pixelbrew-studio/og-route-kit`, workflow filename `release.yml`, with "Allow npm publish" enabled. Renaming the workflow file or moving the repository breaks the connection until it is updated there.

### First publish of a new package name

A trusted publisher can only be attached to a package that already exists on npm, so a brand-new package name cannot be published by this workflow first. A maintainer with 2FA must publish the first version by hand (a staged publish, then approval with 2FA), then add the trusted publisher on the package settings page. Every later version goes through the tag-driven workflow. `og-route-kit` itself is already on npm, so this applies only to new package names.

Keep using `pnpm pack --dry-run` as a package-shape check.
