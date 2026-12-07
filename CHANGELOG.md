# Changelog

## 0.2.2

### Fixed

- `audit --url` can be repeated, and every URL given is audited. Before, only the last one was.
- `audit --only <checks>` no longer hides an unreachable page. A fetch error, a non-2xx status or a timeout is always reported as `page-unreachable` and exits 1, whichever checks are selected.
- `check` and `export` now reject PNG bodies that have a valid signature but no valid IHDR chunk or no IDAT chunk, such as a body that is only the 8-byte signature or a header with no image data. CRCs and the compressed image data are not verified.

### Changed

- `audit --json` replaces every query value in the report with `REDACTED` and keeps the keys, so a signed image URL no longer writes its credentials into the report or into a workflow artifact. This applies to page URLs, image URLs, finding messages and `source.value`. The table on the terminal is unchanged.

## 0.2.1

### Fixed

- `--help` and `-h` on `export`, `check`, `preview` and `audit` now print that subcommand's usage and exit 0 instead of failing with a usage error. `og-route-kit --help` and a bare `og-route-kit` are unchanged, and real usage errors still exit 2 ([#33](https://github.com/pixelbrew-studio/og-route-kit/issues/33)).
- `audit` no longer reports `image-missing` on a page whose card is declared as `og:image:url` or `og:image:secure_url`. The Open Graph protocol defines both as the card URL; the plain `og:image` still wins when both are present, and identical URLs are not reported as duplicates. `twitter:image:src` is accepted as `twitter:image` for the same reason.

## 0.2.0

New: `og-route-kit audit`, a whole-site check for the sharing tags and images people never look at until a link previews wrong.

```bash
npx og-route-kit audit --sitemap https://example.com/sitemap.xml
npx og-route-kit audit --url https://example.com/blog/post --json report.json
```

It crawls a sitemap (indexes followed two levels deep, `.gz` unzipped), a list of URLs, or a single page, then reports what is broken on each page and what is broken across pages. No new runtime dependencies, no browser: it fetches HTML and image headers only.

### Checks

- **Page**: `page-unreachable`, `title-missing`, `description-missing`.
- **Image tag**: `image-missing` (no `og:image`), `image-format` (PNG and JPEG pass; WebP, GIF and AVIF warn; anything else is an error).
- **Image file**: `image-unreachable`, `image-size` — reads PNG, JPEG (SOF past EXIF/ICC) and WebP (VP8, VP8L, VP8X) headers and flags images narrower than 1200 px or outside 2% of the 1.9047 ratio a 1200x630 card needs, `image-too-large` (over 5 MB, X's limit).
- **Text and URL tags**: absolute `og:url`, `og:title` and `og:description` presence, and relative or empty values.
- **Twitter / X**: `twitter-card-missing`, and `twitter-image-missing` only when no usable `og:image` exists, so a page with a good card is not flagged twice.
- **Across pages**: `image-duplicate` — several pages sharing one card means the card says nothing about any of them.

### Options

`--sitemap`, `--urls` (file or `-` for stdin), `--url` (repeatable), `--limit` (even sampling across the whole list, deterministic run to run), `--only` (a subset of checks, skipping image fetches nobody asked for), `--concurrency` (default 4, capped at 8), `--timeout`, `--max-bytes`, `--json [path]` (report on stdout, table on stderr), `--fail-on error|warn|never`, `--quiet`.

Exit codes: `0` nothing at or above `--fail-on`, `1` findings, `2` usage error or the page list could not be read.

### Docs

- [`docs/audit.md`](https://github.com/pixelbrew-studio/og-route-kit/blob/main/docs/audit.md): every check with an example finding, the sampling rule, the JSON report shape, and a GitHub Action that runs the audit on a schedule.
- The README's "Audit any site" section opens with the two commands above.

## 0.1.0

First public release. A narrow toolkit for typed Open Graph image routes in Next.js App Router projects.

### Route factory (`og-route-kit/next`)

- `createOgRoute` returns an App Router `GET` handler that normalizes query params, renders your TSX card with `next/og`, and returns an `ImageResponse`.
- Missing required params return `400` with `Cache-Control: no-store`.
- Image responses default to `DEFAULT_CACHE_CONTROL` (`public, max-age=0, s-maxage=86400, stale-while-revalidate=604800`) and `X-Content-Type-Options: nosniff`; pass `headers` to override.

### Param normalization (`og-route-kit/core`)

- `normalizeOgParams` applies defaults and fallbacks, required fields, whitespace collapsing, trimming, and deterministic `max` truncation.
- Fields without a `max` are capped at `DEFAULT_OG_PARAM_MAX` (512) so untrusted query input cannot reach the renderer unbounded.
- `normalizeText` and `OgParamError` are exported for custom handling.

### Metadata helper (`og-route-kit/next`)

- `createSocialMetadata` builds Open Graph and Twitter metadata for website and article pages, with matching image lists for both.
- Optional `includeDefaultImageFallback` lists a committed static image after the generated route image.

### Core helpers (`og-route-kit/core`)

- `buildOgImageUrl` builds an encoded route URL while preserving existing query params and hash fragments.
- `OG_IMAGE_SIZES` and `resolveOgImageSize` provide size presets (`og` 1200x630, `twitter` 1200x675, `square` 1200x1200) and custom sizes.

### CLI

- `og-route-kit check` verifies a running route returns a valid PNG.
- `og-route-kit export` writes the rendered PNG to disk, for example as a static fallback in `public/`.
- `og-route-kit preview` prints preview URLs for a route.
- `check` and `export` reject non-2xx responses, non-PNG content types, corrupt PNG bodies, responses over `--max-bytes` (default `8000000`), and requests over `--timeout` (default `30000` ms).

### Example cards (`og-route-kit/examples/cards`)

- Product, article, and changelog cards that render through `createOgRoute`, plus a Next App Router example app that serves them.

### Requirements

- Node.js 20 or newer.
- Peer dependencies: `next` >= 14.0.0 and `react` >= 18.2.0.
