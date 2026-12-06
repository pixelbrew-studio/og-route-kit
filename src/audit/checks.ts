import { checkImage } from "./check-image.js";
import type { CheckId, Finding, Level, PageProbe } from "./types.js";

export const MAX_TITLE_LENGTH = 70;
export const MAX_DESCRIPTION_LENGTH = 200;

export interface CheckInfo {
  id: CheckId;
  /** Default level. `image-size` is a warning that becomes an error for badly shaped images. */
  level: Level;
  summary: string;
  fix: string;
}

export const CHECKS: readonly CheckInfo[] = [
  { id: "page-unreachable", level: "error", summary: "page is not 2xx, or the fetch failed", fix: "make the page return 200 to a plain GET, or drop it from the sitemap" },
  { id: "image-missing", level: "error", summary: "no og:image", fix: "add an og:image meta tag with an absolute URL" },
  { id: "image-relative", level: "error", summary: "og:image is a relative URL", fix: "make og:image absolute, for example by setting metadataBase in Next.js" },
  { id: "image-unreachable", level: "error", summary: "og:image is not 2xx, or the fetch failed", fix: "make the og:image URL return 200 publicly, without auth or bot blocking" },
  { id: "image-format", level: "error", summary: "og:image is not PNG or JPEG (warn for WebP, GIF, AVIF)", fix: "serve a real PNG or JPEG with a matching content-type, not an HTML error page, SVG or WebP" },
  { id: "image-too-large", level: "error", summary: "og:image is over --max-bytes or 5 MB", fix: "shrink the image below 5 MB, ideally below 300 KB" },
  { id: "image-heavy", level: "warn", summary: "og:image is over 300 KB", fix: "compress the image below 300 KB so WhatsApp keeps the preview" },
  { id: "image-size", level: "warn", summary: "og:image is under 1200 wide or not the 1.91:1 shape", fix: "render the image at 1200x630, or a 2x/3x of it" },
  { id: "image-no-alt", level: "warn", summary: "no og:image:alt", fix: "add og:image:alt describing the image" },
  { id: "title-missing", level: "warn", summary: "no og:title", fix: "add an og:title meta tag" },
  { id: "title-long", level: "warn", summary: `og:title is over ${MAX_TITLE_LENGTH} characters`, fix: `shorten og:title to ${MAX_TITLE_LENGTH} characters or fewer` },
  { id: "description-missing", level: "warn", summary: "no og:description", fix: "add an og:description meta tag" },
  { id: "description-long", level: "warn", summary: `og:description is over ${MAX_DESCRIPTION_LENGTH} characters`, fix: `shorten og:description to ${MAX_DESCRIPTION_LENGTH} characters or fewer` },
  { id: "url-mismatch", level: "warn", summary: "og:url differs from the page URL", fix: "set og:url to the page's own canonical URL" },
  { id: "twitter-card-missing", level: "warn", summary: "no twitter:card", fix: 'add twitter:card, usually "summary_large_image"' },
  { id: "twitter-image-missing", level: "warn", summary: "summary_large_image with no twitter:image and no usable og:image", fix: "add twitter:image, or fix the og:image that X falls back to" },
  { id: "image-duplicate", level: "warn", summary: "the same og:image is used by several pages", fix: "give each page its own image, or accept a shared default on purpose" },
];

export const IMAGE_PROBE_CHECKS: readonly CheckId[] = [
  "image-unreachable",
  "image-format",
  "image-too-large",
  "image-heavy",
  "image-size",
  "twitter-image-missing",
];

export function fixFor(id: CheckId): string {
  return CHECKS.find((check) => check.id === id)?.fix ?? "";
}

/** Every per-page check. A function of the probe only, so it runs without a network. */
export function checkPage(page: PageProbe, maxBytes: number): Finding[] {
  if (page.status === null) {
    return [{ id: "page-unreachable", level: "error", message: `page request failed: ${page.error ?? "unknown error"}` }];
  }

  if (page.status < 200 || page.status > 299) {
    return [{ id: "page-unreachable", level: "error", message: `page returned HTTP ${page.status}` }];
  }

  const findings: Finding[] = [];
  const meta = page.meta;

  if (!meta) {
    return findings;
  }

  const rawImage = meta.get("og:image");
  let usableOgImage = false;

  if (!rawImage) {
    findings.push({ id: "image-missing", level: "error", message: "no og:image meta tag" });
  } else {
    if (isRelativeUrl(rawImage)) {
      findings.push({ id: "image-relative", level: "error", message: `og:image is relative (${rawImage}); crawlers need an absolute URL` });
    }

    const imageFindings = page.image ? checkImage(page.image, maxBytes) : [];
    findings.push(...imageFindings);
    usableOgImage = !isRelativeUrl(rawImage) && !imageFindings.some((finding) => finding.level === "error");

    if (!meta.get("og:image:alt")) {
      findings.push({ id: "image-no-alt", level: "warn", message: "no og:image:alt" });
    }
  }

  const title = meta.get("og:title");

  if (!title) {
    findings.push({ id: "title-missing", level: "warn", message: "no og:title meta tag" });
  } else if (characterCount(title) > MAX_TITLE_LENGTH) {
    findings.push({ id: "title-long", level: "warn", message: `og:title is ${characterCount(title)} characters (max ${MAX_TITLE_LENGTH})` });
  }

  const description = meta.get("og:description");

  if (!description) {
    findings.push({ id: "description-missing", level: "warn", message: "no og:description meta tag" });
  } else if (characterCount(description) > MAX_DESCRIPTION_LENGTH) {
    findings.push({
      id: "description-long",
      level: "warn",
      message: `og:description is ${characterCount(description)} characters (max ${MAX_DESCRIPTION_LENGTH})`,
    });
  }

  const ogUrl = meta.get("og:url");

  if (ogUrl && !sameUrl(ogUrl, [page.url, page.finalUrl], page.finalUrl)) {
    findings.push({ id: "url-mismatch", level: "warn", message: `og:url is ${ogUrl}, but the page is ${page.url}` });
  }

  const card = meta.get("twitter:card");

  if (!card) {
    findings.push({ id: "twitter-card-missing", level: "warn", message: "no twitter:card meta tag" });
  } else if (card.toLowerCase() === "summary_large_image" && !meta.get("twitter:image") && !usableOgImage) {
    // X falls back to og:image, so a missing twitter:image only matters when that fallback is also broken.
    findings.push({
      id: "twitter-image-missing",
      level: "warn",
      message: "twitter:card is summary_large_image but there is no twitter:image, and no usable og:image for X to fall back to",
    });
  }

  return findings;
}

/**
 * `image-duplicate`, reported once per group on the first page that uses the image.
 * `pages` is the list of the other pages in the group.
 */
export function findDuplicateImages(pages: ReadonlyArray<{ url: string; imageUrl: string | null }>): Map<string, Finding> {
  const groups = new Map<string, string[]>();

  for (const page of pages) {
    if (page.imageUrl) {
      groups.set(page.imageUrl, [...(groups.get(page.imageUrl) ?? []), page.url]);
    }
  }

  const findings = new Map<string, Finding>();

  for (const [imageUrl, members] of groups) {
    const [first, ...others] = members;

    if (first && others.length > 0) {
      findings.set(first, {
        id: "image-duplicate",
        level: "warn",
        message: `${imageUrl} is used by ${members.length} pages`,
        pages: others,
      });
    }
  }

  return findings;
}

export function isRelativeUrl(value: string): boolean {
  return !/^[a-z][a-z0-9+.-]*:/i.test(value);
}

function characterCount(value: string): number {
  return [...value].length;
}

function sameUrl(ogUrl: string, candidates: string[], base: string): boolean {
  const target = normalizeUrl(ogUrl, base);

  return candidates.some((candidate) => normalizeUrl(candidate, base) === target);
}

function normalizeUrl(value: string, base: string): string {
  try {
    const url = new URL(value, base);
    url.hash = "";

    return `${url.origin}${url.pathname.replace(/\/+$/, "")}${url.search}`;
  } catch {
    return value.replace(/\/+$/, "");
  }
}
