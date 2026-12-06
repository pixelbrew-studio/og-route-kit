import { decodeEntities } from "./parse-meta.js";

export const MAX_SITEMAP_DEPTH = 2;
const MAX_SITEMAP_FILES = 200;

export interface SitemapDocument {
  kind: "index" | "urlset";
  locs: string[];
}

export interface CollectSitemapOptions {
  /** Reads a sitemap from a URL or a local path. Injected so tests need no network. */
  readSource: (source: string) => Promise<string>;
  onNote?: ((note: string) => void) | undefined;
}

/** Extracts every `<loc>` and says whether the file is a sitemap index or a plain URL set. */
export function parseSitemap(xml: string): SitemapDocument {
  const locs: string[] = [];

  for (const match of xml.matchAll(/<loc\b[^>]*>([\s\S]*?)<\/loc\s*>/gi)) {
    const value = decodeEntities((match[1] ?? "").replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1").trim());

    if (value) {
      locs.push(value);
    }
  }

  return { kind: /<sitemapindex[\s>]/i.test(xml) ? "index" : "urlset", locs };
}

/**
 * Walks a sitemap, following sitemap indexes up to MAX_SITEMAP_DEPTH levels, and returns
 * every page URL in sitemap order. `--limit` is applied afterwards with `sampleEvenly`, so
 * the whole sitemap is read first. Only same-origin entries are kept when the sitemap is a
 * URL: the sitemap decides what gets audited, and it cannot point the audit elsewhere.
 */
export async function collectSitemapUrls(source: string, options: CollectSitemapOptions): Promise<string[]> {
  const rootBase = isHttpUrl(source) ? new URL(source) : null;
  const pages = new Set<string>();
  let filesRead = 0;

  async function visit(location: string, depth: number): Promise<void> {
    if (filesRead >= MAX_SITEMAP_FILES) {
      options.onNote?.(`Stopped after reading ${MAX_SITEMAP_FILES} sitemap files`);
      return;
    }

    filesRead += 1;

    const document = parseSitemap(await options.readSource(location));
    const base = isHttpUrl(location) ? location : undefined;

    for (const loc of document.locs) {
      const resolved = resolveLoc(loc, base);

      if (!resolved) {
        options.onNote?.(`Skipped ${loc}: not an absolute http(s) URL`);
        continue;
      }

      if (rootBase && new URL(resolved).origin !== rootBase.origin) {
        options.onNote?.(`Skipped off-origin entry ${resolved}`);
        continue;
      }

      if (document.kind === "urlset") {
        pages.add(resolved);
      } else if (depth >= MAX_SITEMAP_DEPTH) {
        options.onNote?.(`Skipped ${resolved}: sitemap indexes are followed ${MAX_SITEMAP_DEPTH} levels deep`);
      } else {
        await visit(resolved, depth + 1);
      }
    }
  }

  await visit(source, 0);

  return [...pages];
}

/**
 * An even, deterministic spread of `count` items: item `floor(i * length / count)` for each `i`.
 * The first item is always included, and the same input gives the same sample every run.
 */
export function sampleEvenly<T>(items: readonly T[], count: number): T[] {
  if (count >= items.length) {
    return [...items];
  }

  return Array.from({ length: count }, (_, index) => items[Math.floor((index * items.length) / count)] as T);
}

function resolveLoc(loc: string, base: string | undefined): string | null {
  try {
    const url = new URL(loc, base);

    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}
