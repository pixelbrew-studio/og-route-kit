# og-route-kit

[![CI](https://github.com/pixelbrew-studio/og-route-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/pixelbrew-studio/og-route-kit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/og-route-kit.svg)](https://www.npmjs.com/package/og-route-kit)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/pixelbrew-studio/og-route-kit/blob/main/LICENSE)

Typed `next/og` image routes from your own TSX cards, with query-param defaults, metadata helpers, and a CLI to check and export. For Next.js App Router projects. Not a hosted renderer, visual editor, or template marketplace.

![A 1200x630 Open Graph card reading "Ship better social cards.", rendered by og-route-kit's own route](https://raw.githubusercontent.com/pixelbrew-studio/og-route-kit/main/demo/cards/product-card.png)

```bash
npm i og-route-kit
```

`next` (>= 14) and `react` (>= 18.2) are peer dependencies: `npm i next react`. Node.js 20 or newer.

```tsx
// app/api/og/route.tsx
import { createOgRoute } from "og-route-kit/next";
import { ProductOgCard } from "@/og/ProductOgCard";

export const GET = createOgRoute({
  defaults: { title: "Ship better social cards.", description: "Code-rendered Open Graph images." },
  fields: { title: { max: 140, required: true } },
  render: ProductOgCard,
});
```

```ts
// app/pricing/page.tsx (`social` comes from createSocialMetadata, see Usage)
export const metadata = social.website({
  title: "Pricing", description: "Simple usage-based pricing.", path: "/pricing",
  image: { title: "Usage-based pricing." },
});
```

[Demo](https://pixelbrew-studio.github.io/og-route-kit/) · [Usage](#usage) · [API](#api) · [CLI](#cli) · [Changelog](https://github.com/pixelbrew-studio/og-route-kit/blob/main/CHANGELOG.md)

## What you get over calling `next/og` directly

| You get | How |
| --- | --- |
| Typed query params | Per-field `defaults`, `required`, and `max`. Your card receives a typed props object. A missing required param returns `400` with `Cache-Control: no-store`. |
| Deterministic text cleanup | Whitespace is collapsed and trimmed, and long values are truncated at `max`. Fields without a `max` are still capped at 512 characters. |
| Cache headers | `public, max-age=0, s-maxage=86400, stale-while-revalidate=604800` plus `X-Content-Type-Options: nosniff` by default. Override with `headers`. |
| Metadata helper | `createSocialMetadata` emits Open Graph and Twitter metadata from the same inputs, with the same image list for both and an optional static PNG fallback. |
| CLI | `check`, `export`, and `preview` against a running route, and `audit` for a whole site's `og:image`. |
| Example cards | Product, article, and changelog cards, plus a runnable Next example app. |
| What it does not do | No hosted renderer, no visual editor, and no CSS beyond what Satori (the renderer behind `next/og`) supports. |

## Usage

### Install

```bash
npm i og-route-kit next react
```

`og-route-kit` expects Node.js 20 or newer. It supports Next.js 14 and newer, so its engine is intentionally not tightened to the Next.js 16 floor. The included Next.js 16 example requires Node.js 20.9.0 or newer.

To install straight from GitHub, pin a commit or tag for reproducible builds. GitHub installs run the package `prepare` script and build `dist` from source during installation:

```bash
npm i github:pixelbrew-studio/og-route-kit#v0.2.2
```

### Route

Create an App Router route:

```tsx
// app/api/og/route.tsx
import { createOgRoute } from "og-route-kit/next";

import { ProductOgCard } from "@/og/ProductOgCard";

export const runtime = "edge";

export const GET = createOgRoute({
  size: "og",
  defaults: {
    eyebrow: "Acme",
    title: "Ship better social cards.",
    description: "Code-rendered Open Graph images for product pages.",
  },
  fields: {
    eyebrow: { max: 80 },
    title: { max: 140, required: true },
    description: { max: 180 },
  },
  render: ProductOgCard,
});
```

The card is a plain component that returns Satori-compatible JSX. The example app has [three complete cards](https://github.com/pixelbrew-studio/og-route-kit/tree/main/examples/next-app/og).

### Metadata

Build metadata once and reuse it:

```ts
// lib/social.ts
import { createSocialMetadata } from "og-route-kit/next";

export const social = createSocialMetadata({
  siteUrl: "https://acme.com",
  siteName: "Acme",
  twitter: "@acme",
  imageRoute: "/api/og",
  defaultImage: "/og-image.png",
  includeDefaultImageFallback: true,
});
```

```ts
// app/pricing/page.tsx
import type { Metadata } from "next";

import { social } from "@/lib/social";

export const metadata: Metadata = social.website({
  title: "Pricing",
  description: "Simple usage-based pricing.",
  path: "/pricing",
  image: {
    eyebrow: "Pricing",
    title: "Usage-based pricing.",
    description: "Start small. Scale when needed.",
  },
});
```

`defaultImage` is used when a page does not pass `image` params. It is not, by itself, a backup for a dynamic route that fails after a page has emitted `/api/og?...`. Set `includeDefaultImageFallback: true` to emit both images when page-specific image params are present: the generated route image first, then `defaultImage` second. Twitter metadata stays a string URL list in the same order.

### Static fallback

Keep a committed PNG in `public/` and list it as the static fallback. Export it from your own route:

```bash
npx og-route-kit export \
  --url "http://localhost:3000/api/og?title=Pixelbrew&description=Landing+page" \
  --out public/og/default.png
```

Then point `defaultImage` at it, for example `defaultImage: "/og/default.png"`.

## Audit any site

Is sharing broken on your site, and where? `audit` reads every page in a sitemap, fetches the `og:image` each one points at, and checks the bytes: reachable, a real PNG or JPEG (not an HTML error page served as an image), 1200x630 or a larger image of the same shape, under 300 KB. It exits `1` on errors, so CI can use it.

```bash
npx og-route-kit audit --sitemap https://example.com/sitemap.xml --limit 20
```

```txt
https://example.com/pricing
  error  image-format    image is served as text/html and the body looks like HTML, not an image

12 pages · 1 error · 5 warnings
```

Every check, the platform limits behind them, JSON output, and a GitHub Actions recipe: [docs/audit.md](https://github.com/pixelbrew-studio/og-route-kit/blob/main/docs/audit.md).

## CLI

Check a running route:

```bash
npx og-route-kit check \
  --url "http://localhost:3000/api/og?title=Hello"
```

Export a static fallback PNG from a running route:

```bash
npx og-route-kit export \
  --url "http://localhost:3000/api/og?title=Hello" \
  --out public/og-image.png
```

Print preview URLs:

```bash
npx og-route-kit preview --origin http://localhost:3000 --route /api/og
```

`check` and `export` reject non-2xx responses, non-PNG content types, bodies that are not a PNG (bad signature, missing IHDR chunk or no image data), responses over `--max-bytes` (default `8000000`), and requests that exceed `--timeout` (default `30000` milliseconds).

## API

### `createOgRoute`

Creates a Next App Router `GET` handler that normalizes search params and returns an `ImageResponse`.

```ts
import { createOgRoute } from "og-route-kit/next";
```

Missing required query fields return `400` with `Cache-Control: no-store`. Successful image responses default to `Cache-Control: public, max-age=0, s-maxage=86400, stale-while-revalidate=604800` (exported as `DEFAULT_CACHE_CONTROL`); pass `headers` to override that cache policy for your route.

### `createSocialMetadata`

Builds Open Graph and Twitter metadata for website and article pages.

```ts
import { createSocialMetadata } from "og-route-kit/next";
```

Metadata inputs (`title`, `description`, `path`, `image`) are treated as trusted page configuration. A `path` or image value that is a full `http(s)` URL is used verbatim, so do not pass raw end-user input into these fields, or `canonical` and `og:url` could point off-origin.

`defaultImage` is a default for pages that omit `image`; it does not automatically back up failed dynamic image routes. To list a committed PNG after the dynamic route image, set `includeDefaultImageFallback: true` and keep `defaultImage` pointed at the static asset.

### `normalizeOgParams`

Framework-independent field normalization:

- missing, empty, and whitespace-only values use a field fallback or default
- whitespace collapses by default
- strings trim before validation
- `max` truncates deterministically; fields without a `max` are still capped at `DEFAULT_OG_PARAM_MAX` (512) so untrusted query input cannot reach the renderer unbounded
- required fields fail clearly when no usable value exists

```ts
import { normalizeOgParams } from "og-route-kit/core";
```

### `buildOgImageUrl`

Builds an encoded route URL while preserving existing query params and hash fragments.

```ts
import { buildOgImageUrl } from "og-route-kit/core";
```

### Example cards

`ProductCard`, `ArticleCard`, and `ChangelogCard` are exported from `og-route-kit/examples/cards` for trying the route factory without writing a card first.

## Example App

Build the package and run the example route from a clone of this repository:

```bash
pnpm install
pnpm build
pnpm --filter og-route-kit-next-app-example exec next dev -p 3000
```

Open `http://localhost:3000/api/og?title=Hello&description=World`. The route should return a `1200 x 630` PNG.

The cards shown in this README and on the [demo page](https://pixelbrew-studio.github.io/og-route-kit/) in [`demo/cards`](https://github.com/pixelbrew-studio/og-route-kit/tree/main/demo/cards) are real output of the example routes, exported with `og-route-kit export`.

## Development

```bash
pnpm install
pnpm run ci
```

Useful targeted commands:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm example:build
pnpm pack:check
```

For a full local route check, run:

```bash
pnpm verify:local
```

That starts the example app, checks the OG route, exports a test PNG to `.context/og-image-test.png`, and stops the server.

## Contributing

Read [CONTRIBUTING.md](https://github.com/pixelbrew-studio/og-route-kit/blob/main/CONTRIBUTING.md). Keep changes focused on the Next-first route kit workflow.

## Release

Releases are published from a version tag by [`release.yml`](https://github.com/pixelbrew-studio/og-route-kit/blob/main/.github/workflows/release.yml). The checklist lives in [docs/release.md](https://github.com/pixelbrew-studio/og-route-kit/blob/main/docs/release.md).
