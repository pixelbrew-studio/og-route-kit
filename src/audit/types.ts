export type Level = "error" | "warn";

export const CHECK_IDS = [
  "page-unreachable",
  "image-missing",
  "image-relative",
  "image-unreachable",
  "image-not-png",
  "image-too-large",
  "image-heavy",
  "image-size",
  "image-no-alt",
  "title-missing",
  "title-long",
  "description-missing",
  "description-long",
  "url-mismatch",
  "twitter-card-missing",
  "twitter-image-missing",
  "image-duplicate",
] as const;

export type CheckId = (typeof CHECK_IDS)[number];

export interface Finding {
  id: CheckId;
  level: Level;
  message: string;
  /** For `image-duplicate`: the other pages that share the image. */
  pages?: string[];
}

/** What fetching an og:image URL produced. Pure data, so checks need no network. */
export interface ImageProbe {
  url: string;
  /** HTTP status, or null when the request itself failed. */
  status: number | null;
  error?: string;
  contentType: string | null;
  /** Declared or measured body size. A lower bound when `truncated` is true. */
  bytes: number;
  /** True when reading stopped early because the body was over the byte cap. */
  truncated: boolean;
  /** First bytes of the body, enough for a PNG signature and IHDR chunk. */
  head: Uint8Array;
}

/** What fetching a page produced, before and after the HTML is parsed. */
export interface PageProbe {
  url: string;
  /** Final URL after redirects. */
  finalUrl: string;
  status: number | null;
  error?: string;
  /** Parsed meta tags, or null when the page could not be fetched. */
  meta: MetaTags | null;
  /** Absolute URL of the og:image after resolving against the page, if any. */
  imageUrl: string | null;
  image: ImageProbe | null;
}

export interface MetaTags {
  /** First non-empty content for a key such as `og:image`, lowercased. */
  get(key: string): string | undefined;
  /** Every content value for a key, in document order. */
  getAll(key: string): string[];
}

export interface PageResult {
  url: string;
  status: number | null;
  image: ImageSummary | null;
  findings: Finding[];
}

export interface ImageSummary {
  url: string;
  status: number | null;
  contentType: string | null;
  bytes: number;
  width: number | null;
  height: number | null;
}

export interface FixFirstEntry {
  id: CheckId;
  level: Level;
  pages: number;
  fix: string;
}

export interface AuditReport {
  tool: "og-route-kit";
  schemaVersion: 1;
  generatedAt: string;
  source: { kind: "sitemap" | "urls" | "url"; value: string };
  failOn: FailOn;
  summary: { pages: number; pagesWithFindings: number; errors: number; warnings: number };
  fixFirst: FixFirstEntry[];
  pages: PageResult[];
}

export type FailOn = "error" | "warn" | "never";
