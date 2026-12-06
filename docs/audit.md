# Auditing og:image across a site

`og-route-kit audit` answers one question: is link sharing broken on my site, and where?

Most `og:image` checkers only lint the HTML tag. This one reads the tag, then fetches the image it points at and checks the bytes. It runs over a whole sitemap in one command and exits non-zero when something is broken, so CI can use it.

It checks `og:image` and the few tags around it. It is not a general SEO crawler, and it never follows page links: it audits exactly the URLs you give it.

```bash
npx og-route-kit audit --sitemap https://example.com/sitemap.xml
```

```
Auditing 3 pages (concurrency 4)
https://example.com/pricing
  error  image-not-png            image is served as text/html and the body looks like HTML, not an image
  warn   twitter-image-missing    twitter:card is summary_large_image but there is no twitter:image

https://example.com/blog/launch
  warn   image-heavy              image is 412 KB; WhatsApp drops the preview image above ~300 KB

1 page with no findings

3 pages · 1 error · 2 warnings

What to fix first
  1. error  image-not-png on 1 page: serve a real PNG with content-type image/png, not an HTML error page
  2. warn   image-heavy on 1 page: compress the image below 300 KB so WhatsApp keeps the preview
  3. warn   twitter-image-missing on 1 page: add twitter:image, or point it at the og:image
```

## Usage

Give it exactly one source of pages:

| Flag | Pages audited |
| --- | --- |
| `--sitemap <url\|path>` | Every `<loc>` in a sitemap. Sitemap indexes are followed two levels deep. Relative `<loc>` entries resolve against the sitemap URL. A `.gz` sitemap is unzipped. |
| `--urls <file\|->` | One page URL per line from a file, or from stdin with `-`. Blank lines and lines starting with `#` are ignored. |
| `--url <page-url>` | One page. |

Options:

| Flag | Default | Meaning |
| --- | --- | --- |
| `--concurrency <n>` | `4` | Requests in flight. Hard cap `8`; larger values are lowered with a note. |
| `--timeout <ms>` | `30000` | Per-request timeout. |
| `--max-bytes <n>` | `8000000` | Largest image body to read. Larger images are `image-too-large`. |
| `--limit <n>` | none | Stop after `n` pages, in sitemap order. |
| `--only <ids>` | all checks | Comma-separated check ids. Only those findings are reported, and image fetches are skipped when no selected check needs them. |
| `--json [path]` | off | Write the report as JSON to `path`, or to stdout for `-` or a bare `--json`. The table then goes to stderr. |
| `--fail-on <level>` | `error` | `error`, `warn` or `never`. |
| `--quiet` | off | Print the summary and the fix-first list, not the per-page table. |

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Clean, or nothing at or above `--fail-on`. |
| `1` | At least one finding at or above `--fail-on`. |
| `2` | Usage error, or the page list could not be read (bad flag, sitemap fetch failed, no URLs). |

## How it fetches

- One `GET` per page and one per distinct image. An image shared by many pages is fetched once.
- A plain `User-Agent`: `og-route-kit-audit (+https://github.com/pixelbrew-studio/og-route-kit)`.
- One retry after a short pause on a 5xx response or a network error. Timeouts and 4xx responses are not retried.
- The sitemap decides what is audited. Sitemap entries on a different origin than the sitemap are skipped. Page links are never followed.
- The image is read as a stream. Only its first bytes are kept, so large images do not sit in memory.
- Only the first `og:image` on a page is audited. Pages that list a fallback image second (see `includeDefaultImageFallback`) are judged on the first one, which is the one most crawlers use.
- The whole HTML document is read, not just `<head>`, because Next.js can stream metadata into `<body>` for user agents it does not recognise as crawlers.

The audit does not log in. Do not point it at a site, preview deployment or route that needs credentials: it will see the login wall, as a crawler would.

## Checks

Each check has a stable id, used by `--only` and in the JSON report.

### Page

#### `page-unreachable` (error)

The page did not return a 2xx response, or the request failed or timed out. Nothing else is checked for that page.

Crawlers skip pages that error for them, and a page that only works for browsers has no preview. Fix the page, or remove it from the sitemap.

```bash
curl -sI https://example.com/pricing | head -1
```

### Image tag

#### `image-missing` (error)

There is no `og:image`, or its content is empty. Shared links show no picture, or whatever the platform guesses.

```ts
// Next.js App Router
export const metadata = social.website({ title, description, path: "/pricing", image: { title } });
```

#### `image-relative` (error)

`og:image` is not an absolute URL, such as `/og.png`. Crawlers do not resolve relative URLs against the page. The audit still fetches the image resolved against the page, so you see the other problems in the same run.

In Next.js, set `metadataBase`. `createSocialMetadata` does this from `siteUrl`:

```ts
export const social = createSocialMetadata({ siteUrl: "https://example.com", /* … */ });
```

#### `image-no-alt` (warn)

There is no `og:image:alt`. Several platforms show it as the image description, and screen readers use it. `createSocialMetadata` emits it from `imageAlt`, falling back to the page title.

### Image file

These run on the bytes the image URL returns, not on the tag.

#### `image-unreachable` (error)

The image URL returned a non-2xx response, or the request failed or timed out. Common causes: a preview-only URL, a route that errors for some params, a CDN or bot filter that blocks unknown user agents, or a missing file.

```bash
npx og-route-kit check --url "https://example.com/api/og?title=Hello"
```

#### `image-not-png` (error)

The `content-type` is not an image, or the body does not start with the PNG signature. Both are checked because neither is enough: error pages are often served with `200` and `content-type: image/png`.

This is the failure mode a tag linter cannot see: the page looks fine and the shared card is empty.

```bash
npx og-route-kit check --url "https://example.com/api/og?title=Hello"
```

JPEG, GIF and WebP images are reported here too, with what the body looks like, because the size checks read PNG headers. If you serve those on purpose, this check will fire on every page that does.

#### `image-too-large` (error)

The image is over `--max-bytes` (default 8 MB) or over 5 MB. X rejects images over 5 MB. Facebook's limit is 8 MB. The audit uses the lower bound.

If the body is longer than `--max-bytes`, reading stops there and the size shown is a lower bound.

#### `image-heavy` (warn)

The image is over 300 KB. WhatsApp truncates link previews with larger images, so the picture is dropped. It is not reported together with `image-too-large`.

Simpler cards compress better: fewer gradients, shadows and photos. Re-export and look at the size:

```bash
npx og-route-kit export --url "https://example.com/api/og?title=Hello" --out /tmp/og.png && ls -l /tmp/og.png
```

#### `image-size` (warn or error)

The PNG is not 1200x630, which is the 1.91:1 shape Facebook, LinkedIn, Slack and X crop for.

It is a warning for an image that is off-size but usable, such as 1200x675. It is an error when the image is under 600x315, or when the aspect ratio is outside 1.6 to 2.1, because previews will be cropped badly or shown small.

```tsx
export const GET = createOgRoute({ size: "og", /* … */ }); // 1200x630
```

### Text and URL tags

#### `title-missing` / `title-long` (warn)

No `og:title`, or more than 70 characters. Long titles are cut off in previews. The audit counts characters, not bytes.

#### `description-missing` / `description-long` (warn)

No `og:description`, or more than 200 characters.

#### `url-mismatch` (warn)

`og:url` is set but is not the page's URL. A trailing slash, a `#fragment` and the final URL after redirects are ignored. A wrong `og:url` makes platforms merge likes and shares onto another page, or scrape the wrong one.

```ts
social.website({ /* … */ path: "/pricing" }); // sets og:url and the canonical link from siteUrl + path
```

### Twitter / X

#### `twitter-card-missing` (warn)

No `twitter:card`. X cannot tell which card layout you want. `createSocialMetadata` sets `summary_large_image`.

#### `twitter-image-missing` (warn)

`twitter:card` is `summary_large_image` but there is no `twitter:image`. X may fall back to `og:image`; setting it explicitly removes the guess.

### Across pages

#### `image-duplicate` (warn)

The same image URL is the `og:image` of more than one page. It is reported once per group, on the first page in the audit order, and lists the other pages.

A shared default image is sometimes intended. If every page shows the same card, shared links are indistinguishable in a feed.

```ts
social.website({ /* … */ image: { title: "Pricing", description: "Usage-based." } }); // a route image per page
```

## JSON report

`--json` writes this shape. `schemaVersion` changes when the shape does.

```json
{
  "tool": "og-route-kit",
  "schemaVersion": 1,
  "generatedAt": "2026-12-06T16:00:00.000Z",
  "source": { "kind": "sitemap", "value": "https://example.com/sitemap.xml" },
  "failOn": "error",
  "summary": { "pages": 12, "pagesWithFindings": 4, "errors": 3, "warnings": 5 },
  "fixFirst": [{ "id": "image-missing", "level": "error", "pages": 3, "fix": "add an og:image meta tag with an absolute URL" }],
  "pages": [
    {
      "url": "https://example.com/pricing",
      "status": 200,
      "image": { "url": "https://example.com/og.png", "status": 200, "contentType": "image/png", "bytes": 91234, "width": 1200, "height": 630 },
      "findings": [{ "id": "image-heavy", "level": "warn", "message": "image is 412 KB; …" }]
    }
  ]
}
```

- `image` is `null` when the page has no `og:image`, or when no selected check needed the image. `width` and `height` are `null` when the body is not a PNG.
- `image-duplicate` findings also carry `pages`, the other pages that share the image.
- `fixFirst` is every finding grouped by id and level, errors first, then by pages affected.
- Nothing but JSON is written to stdout with `--json`. The table, notes and progress go to stderr, without colour.

## CI

Audit a deployed site on a schedule and after each deployment: see [`examples/github-action.yml`](../examples/github-action.yml). It is a documented example to copy, not a published GitHub Action.

The same command works in any CI:

```bash
npx og-route-kit audit --sitemap "$SITE_URL/sitemap.xml" --limit 100 --fail-on error --json og-audit.json
```

- Use `--fail-on error` to gate on broken sharing, and `--fail-on warn` once the site is clean and you want it to stay that way.
- Use `--limit` on large sites so a run stays short and polite. Pages are taken in sitemap order.
- Audit the production URL. Preview deployments behind authentication return a login page to the audit.
