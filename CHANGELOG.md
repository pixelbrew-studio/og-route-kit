# Changelog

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
