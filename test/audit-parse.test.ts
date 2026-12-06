import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { hasPngSignature, readImageSize, readJpegSize, readPngHeader, readWebpSize, sniffContent } from "../src/audit/check-image.js";
import { parseMeta } from "../src/audit/parse-meta.js";
import { collectSitemapUrls, parseSitemap, sampleEvenly } from "../src/audit/sitemap.js";
import { readSitemapSource } from "../src/audit/fetch.js";
import { REAL_PNG, fixture, makePng, send, startServer, withLeadingSegments } from "./helpers/audit.js";

describe("parseMeta image aliases", () => {
  it("treats og:image:url, og:image:secure_url and twitter:image:src as the card image", () => {
    expect(parseMeta('<meta content="https://a.test/x.png" property="og:image:url"/>').get("og:image")).toBe("https://a.test/x.png");
    expect(parseMeta('<meta property="og:image:secure_url" content="https://a.test/s.png">').get("og:image")).toBe("https://a.test/s.png");
    expect(parseMeta('<meta name="twitter:image:src" content="https://a.test/t.png">').get("twitter:image")).toBe("https://a.test/t.png");
  });

  it("prefers plain og:image and does not list the same image twice", () => {
    const both = parseMeta(
      '<meta property="og:image:url" content="https://a.test/other.png"><meta property="og:image" content="https://a.test/x.png"><meta property="og:image:url" content="https://a.test/x.png">',
    );

    expect(both.get("og:image")).toBe("https://a.test/x.png");
    expect(both.getAll("og:image")).toEqual(["https://a.test/x.png", "https://a.test/other.png"]);
    expect(parseMeta('<meta property="og:image" content="https://a.test/x.png"><meta property="og:image:url" content="https://a.test/x.png">').getAll("og:image")).toEqual(["https://a.test/x.png"]);
  });
});

describe("parseMeta", () => {
  it("reads property and name attributes in any order and quote style", () => {
    const meta = parseMeta(`
      <meta property="og:title" content="Double">
      <meta content='Single' property='og:description'>
      <meta name=twitter:card content=summary>
      <meta name="twitter:image" content="https://x.test/a.png" />
    `);

    expect(meta.get("og:title")).toBe("Double");
    expect(meta.get("og:description")).toBe("Single");
    expect(meta.get("twitter:card")).toBe("summary");
    expect(meta.get("twitter:image")).toBe("https://x.test/a.png");
  });

  it("handles several tags on one line, uppercase tags and '>' inside a value", () => {
    const meta = parseMeta(
      `<META PROPERTY="og:title" CONTENT="a > b"><meta property="og:image" content="https://x.test/i.png"><meta property="og:image:alt" content="alt"/>`,
    );

    expect(meta.get("og:title")).toBe("a > b");
    expect(meta.get("og:image")).toBe("https://x.test/i.png");
    expect(meta.get("og:image:alt")).toBe("alt");
  });

  it("decodes entities, keeps every value, and prefers the first non-empty one", () => {
    const meta = parseMeta(`
      <meta property="og:image" content="">
      <meta property="og:image" content="https://x.test/a.png?x=1&amp;y=2">
      <meta property="og:image" content="https://x.test/b.png">
      <meta property="og:title" content="It&#39;s &quot;fine&quot; &#x26; ok">
    `);

    expect(meta.get("og:image")).toBe("https://x.test/a.png?x=1&y=2");
    expect(meta.getAll("og:image")).toHaveLength(3);
    expect(meta.get("og:title")).toBe(`It's "fine" & ok`);
  });

  it("ignores tags in comments, scripts and styles, and tags without content", () => {
    const meta = parseMeta(`
      <!-- <meta property="og:title" content="commented"> -->
      <script>const s = '<meta property="og:description" content="in script">';</script>
      <style>/* <meta property="og:image" content="in style"> */</style>
      <meta property="og:url">
      <meta charset="utf-8">
    `);

    expect(meta.get("og:title")).toBeUndefined();
    expect(meta.get("og:description")).toBeUndefined();
    expect(meta.get("og:image")).toBeUndefined();
    expect(meta.get("og:url")).toBeUndefined();
  });

  it("finds tags in <body>, where Next.js streams metadata for unknown crawlers", () => {
    expect(parseMeta(`<html><head></head><body><div hidden><meta property="og:title" content="late"></div></body></html>`).get("og:title")).toBe("late");
  });
});

describe("PNG header reader", () => {
  it("reads the dimensions of a real minimal PNG", () => {
    expect(hasPngSignature(REAL_PNG)).toBe(true);
    expect(readPngHeader(REAL_PNG)).toEqual({ width: 1, height: 1 });
  });

  it("reads dimensions from a header-only PNG", () => {
    expect(readPngHeader(makePng(1200, 630))).toEqual({ width: 1200, height: 630 });
  });

  it("rejects non-PNG bodies, truncated headers and a wrong first chunk", () => {
    expect(readPngHeader(new TextEncoder().encode("<!doctype html><html></html>"))).toBeNull();
    expect(readPngHeader(REAL_PNG.subarray(0, 16))).toBeNull();
    expect(readPngHeader(new Uint8Array())).toBeNull();

    const wrongChunk = Buffer.from(REAL_PNG);
    wrongChunk.write("IDAT", 12);
    expect(readPngHeader(wrongChunk)).toBeNull();
  });

  it("names what a non-PNG body looks like", () => {
    expect(sniffContent(new TextEncoder().encode("<!DOCTYPE html><html>"))).toBe("HTML");
    expect(sniffContent(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("JPEG");
    expect(sniffContent(new TextEncoder().encode("GIF89a"))).toBe("GIF");
    expect(sniffContent(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe("JPEG and WebP size readers", () => {
  it("reads JPEG dimensions from the SOF marker: baseline and progressive", () => {
    expect(readJpegSize(fixture("jpeg-baseline-1200x630.jpg"))).toEqual({ width: 1200, height: 630 });
    expect(readJpegSize(fixture("jpeg-progressive-2400x1260.jpg"))).toEqual({ width: 2400, height: 1260 });
    expect(readJpegSize(fixture("jpeg-800x400.jpg"))).toEqual({ width: 800, height: 400 });
  });

  it("walks past large EXIF/ICC-style segments before the SOF marker", () => {
    const padded = withLeadingSegments(fixture("jpeg-baseline-1200x630.jpg"), 60_000, 3);

    expect(padded.byteLength).toBeGreaterThan(180_000);
    expect(readJpegSize(padded)).toEqual({ width: 1200, height: 630 });
  });

  it("returns null for a truncated JPEG, one with no frame header before the scan, and non-JPEG data", () => {
    const jpeg = fixture("jpeg-baseline-1200x630.jpg");

    expect(readJpegSize(jpeg.subarray(0, 40))).toBeNull();
    expect(readJpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0, 1, 2, 3]))).toBeNull();
    expect(readJpegSize(REAL_PNG)).toBeNull();
    expect(readJpegSize(new Uint8Array())).toBeNull();
  });

  it("reads WebP dimensions from VP8, VP8L and VP8X chunks", () => {
    const lossy = fixture("webp-lossy-1200x630.webp");
    const lossless = fixture("webp-lossless-2400x1260.webp");
    const extended = fixture("webp-extended-1200x630.webp");

    expect(lossy.toString("latin1", 12, 16)).toBe("VP8 ");
    expect(lossless.toString("latin1", 12, 16)).toBe("VP8L");
    expect(extended.toString("latin1", 12, 16)).toBe("VP8X");
    expect(readWebpSize(lossy)).toEqual({ width: 1200, height: 630 });
    expect(readWebpSize(lossless)).toEqual({ width: 2400, height: 1260 });
    expect(readWebpSize(extended)).toEqual({ width: 1200, height: 630 });
    expect(readWebpSize(fixture("webp-lossy-600x600.webp"))).toEqual({ width: 600, height: 600 });
  });

  it("returns null for truncated or non-WebP data", () => {
    expect(readWebpSize(fixture("webp-lossy-1200x630.webp").subarray(0, 20))).toBeNull();
    expect(readWebpSize(REAL_PNG)).toBeNull();
  });

  it("readImageSize picks the reader by signature", () => {
    expect(readImageSize(REAL_PNG)).toEqual({ width: 1, height: 1 });
    expect(readImageSize(fixture("jpeg-800x400.jpg"))).toEqual({ width: 800, height: 400 });
    expect(readImageSize(fixture("webp-lossless-2400x1260.webp"))).toEqual({ width: 2400, height: 1260 });
    expect(readImageSize(new TextEncoder().encode("<!doctype html>"))).toBeNull();
  });
});

describe("parseSitemap", () => {
  it("extracts <loc> values, CDATA and entities", () => {
    const doc = parseSitemap(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://x.test/a?x=1&amp;y=2</loc><lastmod>2026-01-01</lastmod></url>
      <url><loc>
        https://x.test/b
      </loc></url>
      <url><loc><![CDATA[https://x.test/c]]></loc><image:image><image:loc>https://x.test/i.png</image:loc></image:image></url>
    </urlset>`);

    expect(doc.kind).toBe("urlset");
    expect(doc.locs).toEqual(["https://x.test/a?x=1&y=2", "https://x.test/b", "https://x.test/c"]);
  });

  it("recognises a sitemap index", () => {
    expect(parseSitemap(`<sitemapindex><sitemap><loc>https://x.test/s1.xml</loc></sitemap></sitemapindex>`).kind).toBe("index");
  });
});

describe("collectSitemapUrls", () => {
  const files: Record<string, string> = {
    "https://x.test/index.xml": `<sitemapindex><sitemap><loc>https://x.test/s1.xml</loc></sitemap><sitemap><loc>/s2.xml</loc></sitemap></sitemapindex>`,
    "https://x.test/s1.xml": `<urlset><url><loc>https://x.test/a</loc></url><url><loc>https://x.test/b</loc></url></urlset>`,
    "https://x.test/s2.xml": `<urlset><url><loc>/c</loc></url><url><loc>https://elsewhere.test/d</loc></url><url><loc>ftp://x.test/e</loc></url></urlset>`,
  };
  const readSource = async (source: string) => files[source] ?? Promise.reject(new Error(`unexpected ${source}`));

  it("follows an index, resolves relative <loc> and drops off-origin and non-http entries", async () => {
    const notes: string[] = [];
    const urls = await collectSitemapUrls("https://x.test/index.xml", { readSource, onNote: (note) => notes.push(note) });

    expect(urls).toEqual(["https://x.test/a", "https://x.test/b", "https://x.test/c"]);
    expect(notes.some((note) => note.includes("off-origin"))).toBe(true);
    expect(notes.some((note) => note.includes("ftp://x.test/e"))).toBe(true);
  });

  it("returns every URL, so the caller can sample across the whole sitemap", async () => {
    const read: string[] = [];
    const urls = await collectSitemapUrls("https://x.test/index.xml", {
      readSource: async (source) => (read.push(source), readSource(source)),
    });

    expect(urls).toHaveLength(3);
    expect(read).toContain("https://x.test/s2.xml");
  });

  it("caps index recursion at two levels", async () => {
    const nested: Record<string, string> = {
      "https://x.test/0.xml": `<sitemapindex><sitemap><loc>https://x.test/1.xml</loc></sitemap></sitemapindex>`,
      "https://x.test/1.xml": `<sitemapindex><sitemap><loc>https://x.test/2.xml</loc></sitemap></sitemapindex>`,
      "https://x.test/2.xml": `<sitemapindex><sitemap><loc>https://x.test/3.xml</loc></sitemap></sitemapindex>`,
      "https://x.test/3.xml": `<urlset><url><loc>https://x.test/deep</loc></url></urlset>`,
    };
    const urls = await collectSitemapUrls("https://x.test/0.xml", { readSource: async (source) => nested[source] ?? "" });

    expect(urls).toEqual([]);
  });
});

describe("sampleEvenly", () => {
  const items = Array.from({ length: 10 }, (_, index) => index);

  it("spreads the sample across the whole list and always includes the first item", () => {
    expect(sampleEvenly(items, 4)).toEqual([0, 2, 5, 7]);
    expect(sampleEvenly(items, 1)).toEqual([0]);
    expect(sampleEvenly(items, 10)).toEqual(items);
  });

  it("returns everything when the limit is at or above the list length", () => {
    expect(sampleEvenly(items, 25)).toEqual(items);
    expect(sampleEvenly([], 3)).toEqual([]);
  });

  it("is deterministic and picks distinct items", () => {
    const big = Array.from({ length: 5000 }, (_, index) => index);
    const sample = sampleEvenly(big, 20);

    expect(sampleEvenly(big, 20)).toEqual(sample);
    expect(new Set(sample).size).toBe(20);
    expect(sample[19]).toBeGreaterThan(4500);
  });
});

describe("readSitemapSource", () => {
  it("fetches, un-gzips and throws on HTTP errors", async () => {
    const xml = `<urlset><url><loc>https://x.test/a</loc></url></urlset>`;
    const server = await startServer(() => ({
      "/s.xml": send(200, "application/xml", xml),
      "/s.xml.gz": send(200, "application/gzip", gzipSync(xml)),
    }));

    try {
      const options = { timeoutMs: 5_000, maxBytes: 8_000_000, retryDelayMs: 0 };
      expect(await readSitemapSource(`${server.origin}/s.xml`, options)).toBe(xml);
      expect(await readSitemapSource(`${server.origin}/s.xml.gz`, options)).toBe(xml);
      await expect(readSitemapSource(`${server.origin}/missing.xml`, options)).rejects.toThrow(/HTTP 404/);
    } finally {
      await server.close();
    }
  });
});
