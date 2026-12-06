import { describe, expect, it } from "vitest";

import { checkImage } from "../src/audit/check-image.js";
import { CHECKS, checkPage, findDuplicateImages } from "../src/audit/checks.js";
import { buildFixFirst, buildReport, exitCodeFor, formatReport, summaryLine } from "../src/audit/report.js";
import { CHECK_IDS } from "../src/audit/types.js";
import type { CheckId, FailOn, Finding, PageResult } from "../src/audit/types.js";
import { GOOD_META, JPEG_BYTES, fixture, goodImage, makePng, pageProbe } from "./helpers/audit.js";

const MAX_BYTES = 8_000_000;

function ids(findings: Finding[]): CheckId[] {
  return findings.map((finding) => finding.id);
}

function audit(overrides: Record<string, string | null>, probe: Parameters<typeof pageProbe>[1] = {}): Finding[] {
  const meta = { ...GOOD_META } as Record<string, string>;

  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) {
      delete meta[key];
    } else {
      meta[key] = value;
    }
  }

  return checkPage(pageProbe(meta, probe), MAX_BYTES);
}

describe("checkPage", () => {
  it("passes a fully tagged page with a healthy image", () => {
    expect(audit({})).toEqual([]);
  });

  it("page-unreachable: non-2xx and failed fetches", () => {
    expect(ids(checkPage(pageProbe(null, { status: 404 }), MAX_BYTES))).toEqual(["page-unreachable"]);
    expect(ids(checkPage(pageProbe(null, { status: null, error: "ECONNREFUSED" }), MAX_BYTES))).toEqual(["page-unreachable"]);
  });

  it("image-missing", () => {
    expect(ids(audit({ "og:image": null }, { imageUrl: null, image: null }))).toEqual(["image-missing"]);
  });

  it("accepts og:image:url, og:image:secure_url and twitter:image:src as the card", () => {
    expect(audit({ "og:image": null, "og:image:url": "https://example.com/og.png" })).toEqual([]);
    expect(audit({ "og:image": null, "og:image:secure_url": "https://example.com/og.png" })).toEqual([]);
    expect(ids(audit({ "twitter:image": null, "twitter:image:src": "https://example.com/og.png" }, { image: goodImage({ status: 404 }) }))).toEqual(["image-unreachable"]);
    expect(ids(audit({ "og:image": null, "twitter:image": null, "twitter:image:src": "https://example.com/og.png" }, { imageUrl: null, image: null }))).toEqual(["image-missing"]);
  });

  it("image-relative", () => {
    expect(ids(audit({ "og:image": "/og.png" }))).toEqual(["image-relative"]);
    expect(ids(audit({ "og:image": "//cdn.example.com/og.png" }))).toEqual(["image-relative"]);
    expect(ids(audit({ "og:image": "https://example.com/og.png" }))).not.toContain("image-relative");
  });

  it("image-no-alt", () => {
    expect(ids(audit({ "og:image:alt": null }))).toEqual(["image-no-alt"]);
  });

  it("title-missing and title-long", () => {
    expect(ids(audit({ "og:title": null }))).toEqual(["title-missing"]);
    expect(ids(audit({ "og:title": "x".repeat(71) }))).toEqual(["title-long"]);
    expect(ids(audit({ "og:title": "x".repeat(70) }))).toEqual([]);
  });

  it("description-missing and description-long", () => {
    expect(ids(audit({ "og:description": null }))).toEqual(["description-missing"]);
    expect(ids(audit({ "og:description": "x".repeat(201) }))).toEqual(["description-long"]);
    expect(ids(audit({ "og:description": "x".repeat(200) }))).toEqual([]);
  });

  it("counts characters, not UTF-16 units", () => {
    expect(ids(audit({ "og:title": "🙂".repeat(70) }))).toEqual([]);
  });

  it("url-mismatch ignores a trailing slash, the hash and the final redirect URL", () => {
    expect(ids(audit({ "og:url": "https://example.com/other" }))).toEqual(["url-mismatch"]);
    expect(ids(audit({ "og:url": "https://example.com/page/" }))).toEqual([]);
    expect(ids(audit({ "og:url": "https://example.com/page#top" }))).toEqual([]);
    expect(ids(audit({ "og:url": "https://www.example.com/page" }, { finalUrl: "https://www.example.com/page" }))).toEqual([]);
    expect(ids(audit({ "og:url": null }))).toEqual([]);
  });

  it("twitter-card-missing", () => {
    expect(ids(audit({ "twitter:card": null }))).toEqual(["twitter-card-missing"]);
    expect(audit({ "twitter:card": null })[0]?.level).toBe("warn");
  });

  describe("twitter-image-missing", () => {
    it("is suppressed while a usable og:image exists, since X falls back to it", () => {
      expect(ids(audit({ "twitter:image": null }))).toEqual([]);
      expect(ids(audit({ "twitter:card": "summary", "twitter:image": null }))).toEqual([]);
    });

    it("warns when there is no og:image to fall back to", () => {
      const found = audit({ "og:image": null, "twitter:image": null }, { imageUrl: null, image: null });

      expect(found.map((finding) => [finding.id, finding.level])).toEqual([["image-missing", "error"], ["twitter-image-missing", "warn"]]);
    });

    it("warns when the og:image is relative or broken", () => {
      expect(ids(audit({ "og:image": "/og.png", "twitter:image": null }))).toEqual(["image-relative", "twitter-image-missing"]);
      expect(ids(audit({ "twitter:image": null }, { image: goodImage({ status: 404 }) }))).toEqual(["image-unreachable", "twitter-image-missing"]);
    });

    it("still passes when twitter:image is set and the og:image is broken", () => {
      expect(ids(audit({}, { image: goodImage({ status: 404 }) }))).toEqual(["image-unreachable"]);
    });

    it("does not count a warn-level og:image (WebP) as unusable", () => {
      expect(ids(audit({ "twitter:image": null }, { image: goodImage({ contentType: "image/webp", head: new Uint8Array([1, 2, 3, 4]) }) }))).toEqual(["image-format"]);
    });
  });
});

describe("checkImage", () => {
  const check = (overrides: Parameters<typeof goodImage>[0], maxBytes = MAX_BYTES) => checkImage(goodImage(overrides), maxBytes);

  it("image-unreachable: failed fetch and non-2xx", () => {
    expect(ids(check({ status: null, error: "ECONNRESET" }))).toEqual(["image-unreachable"]);
    expect(ids(check({ status: 404 }))).toEqual(["image-unreachable"]);
    expect(ids(check({ status: 503 }))).toEqual(["image-unreachable"]);
  });

  describe("image-format", () => {
    const htmlBody = new TextEncoder().encode("<!doctype html><title>Not found</title>");
    const format = (overrides: Parameters<typeof goodImage>[0]) => check(overrides).filter((finding) => finding.id === "image-format");

    it("passes image/png and image/jpeg", () => {
      expect(format({ contentType: "image/png" })).toEqual([]);
      expect(format({ contentType: "image/png; charset=binary" })).toEqual([]);
      expect(format({ contentType: "image/jpeg", head: new Uint8Array(JPEG_BYTES) })).toEqual([]);
    });

    it("warns on image/webp, image/gif and image/avif, naming the content type", () => {
      for (const contentType of ["image/webp", "image/gif", "image/avif"]) {
        const found = format({ contentType, head: new Uint8Array([1, 2, 3, 4]) });

        expect(found, contentType).toMatchObject([{ id: "image-format", level: "warn" }]);
        expect(found[0]?.message).toContain(contentType);
      }
    });

    it("errors on svg, bmp, tiff, other image types and non-images, naming the content type", () => {
      for (const contentType of ["image/svg+xml", "image/bmp", "image/tiff", "image/x-icon", "text/html", "application/octet-stream"]) {
        const found = format({ contentType, head: new Uint8Array([1, 2, 3, 4]) });

        expect(found, contentType).toMatchObject([{ id: "image-format", level: "error" }]);
        expect(found[0]?.message).toContain(contentType);
      }

      expect(format({ contentType: null })).toMatchObject([{ level: "error" }]);
      expect(format({ contentType: "text/html", head: htmlBody })[0]?.message).toMatch(/looks like HTML/);
    });

    it("errors when the body does not back up an image content type", () => {
      expect(format({ contentType: "image/png", head: htmlBody })[0]).toMatchObject({ level: "error" });
      expect(format({ contentType: "image/png", head: htmlBody })[0]?.message).toMatch(/looks like HTML/);
      expect(format({ contentType: "image/webp", head: htmlBody })).toMatchObject([{ level: "error" }]);
      expect(format({ contentType: "image/jpeg", head: new Uint8Array([1, 2, 3, 4]) })).toMatchObject([{ level: "error" }]);
      expect(format({ contentType: "image/png", head: new Uint8Array() })).toMatchObject([{ level: "error" }]);
      expect(format({ head: makePng(1200, 630).subarray(0, 20) })).toMatchObject([{ level: "error" }]);
    });

    it("passes a JPEG whose frame header is past the head bytes we have, without an image-size finding", () => {
      expect(check({ contentType: "image/jpeg", head: new Uint8Array(JPEG_BYTES) }).map((finding) => finding.id)).toEqual([]);
    });
  });

  it("image-too-large: over --max-bytes, over 5 MB, or cut off while reading", () => {
    expect(ids(check({ bytes: 400_000 }, 300_000))).toEqual(["image-too-large"]);
    expect(ids(check({ bytes: 5_000_001 }))).toEqual(["image-too-large"]);
    expect(ids(check({ bytes: 8_000_001, truncated: true }))).toEqual(["image-too-large"]);
    expect(ids(check({ bytes: 4_000_000 }))).toEqual(["image-heavy"]);
  });

  it("image-heavy: over 300 KB, and not reported alongside image-too-large", () => {
    expect(ids(check({ bytes: 300_001 }))).toEqual(["image-heavy"]);
    expect(ids(check({ bytes: 300_000 }))).toEqual([]);
    expect(ids(check({ bytes: 6_000_000 }))).not.toContain("image-heavy");
  });

  it("image-size: passes 1200x630 and larger images of the same shape", () => {
    const size = (width: number, height: number) => check({ head: new Uint8Array(makePng(width, height)) });

    expect(size(1200, 630)).toEqual([]);
    expect(size(2400, 1260)).toEqual([]);
    expect(size(2400, 1256)).toEqual([]);
    expect(size(3600, 1890)).toEqual([]);
    expect(size(1200, 640)).toEqual([]);
  });

  it("image-size: warns on thumbnails, wrong shapes and says what to use instead", () => {
    const size = (width: number, height: number) => check({ head: new Uint8Array(makePng(width, height)) });

    for (const [width, height] of [[800, 400], [600, 315], [1199, 629], [1200, 1200], [1200, 675], [630, 1200], [1200, 400], [2400, 1200]] as const) {
      const found = size(width, height);

      expect(found, `${width}x${height}`).toMatchObject([{ id: "image-size", level: "warn" }]);
      expect(found[0]?.message).toContain(`${width}x${height}`);
      expect(found[0]?.message).toContain("1200x630");
      expect(found[0]?.message).toContain("2400x1260");
    }
  });
});

describe("image-size on JPEG and WebP", () => {
  const sized = (contentType: string, name: string) => checkImage(goodImage({ contentType, head: new Uint8Array(fixture(name)) }), MAX_BYTES);
  const sizeFindings = (findings: Finding[]) => findings.filter((finding) => finding.id === "image-size");

  it("passes JPEGs at 1200x630 and at a 2x of that shape", () => {
    expect(sized("image/jpeg", "jpeg-baseline-1200x630.jpg")).toEqual([]);
    expect(sized("image/jpeg", "jpeg-progressive-2400x1260.jpg")).toEqual([]);
  });

  it("warns on a small JPEG and names the real dimensions", () => {
    const found = sizeFindings(sized("image/jpeg", "jpeg-800x400.jpg"));

    expect(found).toMatchObject([{ id: "image-size", level: "warn" }]);
    expect(found[0]?.message).toContain("800x400");
  });

  it("passes WebPs of every chunk type at the right size; the format warning is separate", () => {
    for (const name of ["webp-lossy-1200x630.webp", "webp-lossless-2400x1260.webp", "webp-extended-1200x630.webp"]) {
      const found = sized("image/webp", name);

      expect(sizeFindings(found), name).toEqual([]);
      expect(ids(found), name).toEqual(["image-format"]);
    }
  });

  it("warns on a square WebP", () => {
    const found = sizeFindings(sized("image/webp", "webp-lossy-600x600.webp"));

    expect(found).toMatchObject([{ id: "image-size", level: "warn" }]);
    expect(found[0]?.message).toContain("600x600");
  });
});

describe("findDuplicateImages", () => {
  it("reports one finding per group, on the first page, listing the others", () => {
    const found = findDuplicateImages([
      { url: "https://x.test/a", imageUrl: "https://x.test/shared.png" },
      { url: "https://x.test/b", imageUrl: "https://x.test/shared.png" },
      { url: "https://x.test/c", imageUrl: "https://x.test/shared.png" },
      { url: "https://x.test/d", imageUrl: "https://x.test/own.png" },
      { url: "https://x.test/e", imageUrl: null },
    ]);

    expect([...found.keys()]).toEqual(["https://x.test/a"]);
    expect(found.get("https://x.test/a")).toMatchObject({ id: "image-duplicate", level: "warn", pages: ["https://x.test/b", "https://x.test/c"] });
  });

  it("finds nothing when every page has its own image", () => {
    expect(findDuplicateImages([{ url: "a", imageUrl: "1" }, { url: "b", imageUrl: "2" }]).size).toBe(0);
  });
});

describe("check registry", () => {
  it("documents every check id exactly once", () => {
    expect(CHECKS.map((check) => check.id).sort()).toEqual([...CHECK_IDS].sort());
  });
});

describe("report", () => {
  const page = (url: string, findings: Finding[]): PageResult => ({ url, status: 200, image: null, findings });
  const error = (id: CheckId): Finding => ({ id, level: "error", message: id });
  const warn = (id: CheckId, pages?: string[]): Finding => ({ id, level: "warn", message: id, ...(pages ? { pages } : {}) });
  const pages = [
    page("https://x.test/a", [warn("title-long"), error("image-missing")]),
    page("https://x.test/b", [error("image-missing"), warn("title-long"), warn("image-duplicate", ["https://x.test/c"])]),
    page("https://x.test/c", []),
  ];
  const report = (failOn: FailOn, list = pages) =>
    buildReport({ source: { kind: "url", value: "https://x.test/a" }, failOn, pages: list, now: new Date("2026-01-01T00:00:00Z") });

  it("summarises and orders what to fix first by level, then by pages hit", () => {
    const built = report("error");

    expect(built.summary).toEqual({ pages: 3, pagesWithFindings: 2, errors: 2, warnings: 3 });
    expect(summaryLine(built)).toBe("3 pages · 2 errors · 3 warnings");
    expect(built.fixFirst.map((entry) => [entry.level, entry.id, entry.pages])).toEqual([
      ["error", "image-missing", 2],
      ["warn", "image-duplicate", 2],
      ["warn", "title-long", 2],
    ]);
    expect(buildFixFirst([])).toEqual([]);
  });

  it("uses singular nouns", () => {
    expect(summaryLine(report("error", [page("https://x.test/a", [error("image-missing")])]))).toBe("1 page · 1 error · 0 warnings");
  });

  it("exit code follows --fail-on", () => {
    const clean = [page("https://x.test/a", [])];
    const warnOnly = [page("https://x.test/a", [warn("title-long")])];
    const errored = [page("https://x.test/a", [error("image-missing")])];

    expect([clean, warnOnly, errored].map((list) => exitCodeFor(report("error", list)))).toEqual([0, 0, 1]);
    expect([clean, warnOnly, errored].map((list) => exitCodeFor(report("warn", list)))).toEqual([0, 1, 1]);
    expect([clean, warnOnly, errored].map((list) => exitCodeFor(report("never", list)))).toEqual([0, 0, 0]);
  });

  it("prints a per-page table, and only colours when asked", () => {
    const plain = formatReport(report("error"), { color: false, quiet: false });
    const colored = formatReport(report("error"), { color: true, quiet: false });

    expect(plain).toContain("https://x.test/a\n");
    expect(plain).toContain("1 page with no findings");
    expect(plain).toContain("What to fix first");
    expect(plain).not.toContain("\u001b[");
    expect(colored).toContain("\u001b[");
  });

  it("--quiet drops the per-page table but keeps the summary", () => {
    const quiet = formatReport(report("error"), { color: false, quiet: true });

    expect(quiet).not.toContain("https://x.test/a\n");
    expect(quiet).toContain("3 pages · 2 errors · 3 warnings");
  });
});
