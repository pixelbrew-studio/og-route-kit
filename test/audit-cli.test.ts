import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runAudit } from "../src/audit/run.js";
import type { AuditReport, CheckId } from "../src/audit/types.js";
import { parseFlags } from "../src/cli/args.js";
import { parseAuditFlags, parseUrlList, runAuditCommand } from "../src/cli/audit.js";
import { GOOD_META, JPEG_BYTES, REAL_PNG, captureIo, fixture, withLeadingSegments, html, makePng, send, startServer } from "./helpers/audit.js";
import type { MetaInput, TestServer } from "./helpers/audit.js";

let server: TestServer;
let flakyHits = 0;

function cleanPage(origin: string, path: string, image = "/img/good.png"): MetaInput {
  return { ...GOOD_META, "og:url": `${origin}${path}`, "og:image": `${origin}${image}`, "twitter:image": `${origin}${image}` };
}

beforeAll(async () => {
  server = await startServer((origin) => {
    const page = (meta: MetaInput) => send(200, "text/html", html(meta));
    const urlset = (...paths: string[]) => `<urlset>${paths.map((path) => `<url><loc>${origin}${path}</loc></url>`).join("")}</urlset>`;

    return {
      "/img/good.png": send(200, "image/png", makePng(1200, 630, 90_000)),
      "/img/other.png": send(200, "image/png", makePng(1200, 630, 80_000)),
      "/img/heavy.png": send(200, "image/png", makePng(1200, 630, 400_000)),
      "/img/error-page.png": send(200, "image/png", "<!doctype html><title>Oops</title>"),
      "/img/html.png": send(200, "text/html", "<!doctype html><title>Oops</title>"),
      "/img/retina.png": send(200, "image/png", makePng(2400, 1256, 60_000)),
      "/img/small.png": send(200, "image/png", makePng(400, 200, 10_000)),
      "/img/photo.jpg": send(200, "image/jpeg", Buffer.concat([JPEG_BYTES, Buffer.alloc(50_000)])),
      "/img/photo-1200.jpg": send(200, "image/jpeg", fixture("jpeg-baseline-1200x630.jpg")),
      "/img/photo-padded.jpg": send(200, "image/jpeg", withLeadingSegments(fixture("jpeg-progressive-2400x1260.jpg"), 60_000, 3)),
      "/img/photo-small.jpg": send(200, "image/jpeg", fixture("jpeg-800x400.jpg")),
      "/img/pic.webp": send(200, "image/webp", Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP"), Buffer.alloc(5_000)])),
      "/img/vector.svg": send(200, "image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg'/>"),
      "/img/real.png": send(200, "image/png", REAL_PNG),
      "/img/gone.png": send(404, "text/plain", "gone"),
      "/img/hang.png": () => undefined,
      "/img/flaky.png": (_request, response) => {
        flakyHits += 1;
        response.writeHead(flakyHits === 1 ? 503 : 200, { "content-type": "image/png" }).end(makePng(1200, 630, 1_000));
      },

      "/clean": page(cleanPage(origin, "/clean")),
      "/clean-two": page(cleanPage(origin, "/clean-two", "/img/other.png")),
      "/dup": page(cleanPage(origin, "/dup")),
      "/no-image": page({ ...cleanPage(origin, "/no-image"), "og:image": "" }),
      "/relative": page({ ...cleanPage(origin, "/relative"), "og:image": "/img/good.png" }),
      "/heavy": page(cleanPage(origin, "/heavy", "/img/heavy.png")),
      "/error-image": page(cleanPage(origin, "/error-image", "/img/error-page.png")),
      "/html-image": page(cleanPage(origin, "/html-image", "/img/html.png")),
      "/gone-image": page(cleanPage(origin, "/gone-image", "/img/gone.png")),
      "/real-jpeg": page(cleanPage(origin, "/real-jpeg", "/img/photo-1200.jpg")),
      "/padded-jpeg": page(cleanPage(origin, "/padded-jpeg", "/img/photo-padded.jpg")),
      "/small-jpeg": page(cleanPage(origin, "/small-jpeg", "/img/photo-small.jpg")),
      "/jpeg-image": page(cleanPage(origin, "/jpeg-image", "/img/photo.jpg")),
      "/webp-image": page(cleanPage(origin, "/webp-image", "/img/pic.webp")),
      "/svg-image": page(cleanPage(origin, "/svg-image", "/img/vector.svg")),
      "/retina-image": page(cleanPage(origin, "/retina-image", "/img/retina.png")),
      "/small-image": page(cleanPage(origin, "/small-image", "/img/small.png")),
      "/flaky-image": page(cleanPage(origin, "/flaky-image", "/img/flaky.png")),
      "/hang-image": page(cleanPage(origin, "/hang-image", "/img/hang.png")),
      "/warn-only": page({ ...cleanPage(origin, "/warn-only", "/img/other.png"), "og:title": "x".repeat(90) }),
      "/img/good.png?X-Sig=SECRETSIG&expires=tok123": send(200, "image/png", makePng(1200, 630, 90_000)),
      "/signed?page=1": page(cleanPage(origin, "/signed?page=1", "/img/good.png?X-Sig=SECRETSIG&expires=tok123")),
      "/everything-missing": page({}),
      "/missing": send(404, "text/html", "nope"),
      "/hang": () => undefined,

      "/sitemap.xml": send(200, "application/xml", urlset("/clean", "/clean-two", "/warn-only")),
      "/sitemap-index.xml": send(
        200,
        "application/xml",
        `<sitemapindex><sitemap><loc>${origin}/part-1.xml</loc></sitemap><sitemap><loc>/part-2.xml</loc></sitemap></sitemapindex>`,
      ),
      "/part-1.xml": send(200, "application/xml", urlset("/clean", "/clean-two")),
      "/part-2.xml": send(200, "application/xml", urlset("/everything-missing")),
      "/sitemap-hostile.xml": send(200, "application/xml", `<urlset><url><loc>http://127.0.0.1:1/internal</loc></url><url><loc>${origin}/clean</loc></url></urlset>`),
      "/sitemap-empty.xml": send(200, "application/xml", "<urlset></urlset>"),
    };
  });
});

afterAll(async () => {
  await server.close();
});

async function run(argv: string[], stdin = ""): Promise<{ code: number; out: string; err: string; json: AuditReport | null }> {
  const io = captureIo(stdin);
  const code = await runAuditCommand(parseFlags(argv), io);
  const out = io.out.join("");

  return { code, out, err: io.err.join(""), json: out.trimStart().startsWith("{") ? (JSON.parse(out) as AuditReport) : null };
}

function levelsOf(report: AuditReport, path: string): string[] {
  return (report.pages.find((candidate) => candidate.url === `${server.origin}${path}`)?.findings ?? []).map((finding) => finding.level);
}

function idsOf(report: AuditReport, path: string): CheckId[] {
  const page = report.pages.find((candidate) => candidate.url === `${server.origin}${path}`);

  return (page?.findings ?? []).map((finding) => finding.id);
}

describe("audit command: end to end", () => {
  it("--url on a healthy page exits 0 and prints no findings", async () => {
    const result = await run(["--url", `${server.origin}/clean`]);

    expect(result.code).toBe(0);
    expect(result.out).toContain("1 page · 0 errors · 0 warnings");
    expect(result.out).not.toContain("What to fix first");
  });

  it("catches each page and image problem with its check id", async () => {
    const result = await run([
      "--urls",
      "-",
      "--json",
      "--fail-on",
      "never",
    ], [
      "/missing", "/everything-missing", "/no-image", "/relative", "/heavy", "/error-image", "/html-image", "/gone-image", "/small-image", "/jpeg-image", "/webp-image", "/svg-image", "/retina-image", "/warn-only", "/dup", "/clean",
    ].map((path) => `${server.origin}${path}`).join("\n"));
    const report = result.json as AuditReport;

    expect(idsOf(report, "/missing")).toEqual(["page-unreachable"]);
    expect(idsOf(report, "/everything-missing")).toEqual(["image-missing", "title-missing", "description-missing", "twitter-card-missing"]);
    expect(idsOf(report, "/no-image")).toEqual(["image-missing"]);
    expect(idsOf(report, "/relative")).toContain("image-relative");
    expect(idsOf(report, "/heavy")).toEqual(["image-heavy"]);
    expect(idsOf(report, "/error-image")).toEqual(["image-format"]);
    expect(idsOf(report, "/html-image")).toEqual(["image-format"]);
    expect(idsOf(report, "/jpeg-image")).toEqual([]);
    expect(idsOf(report, "/webp-image")).toEqual(["image-format"]);
    expect(levelsOf(report, "/webp-image")).toEqual(["warn"]);
    expect(idsOf(report, "/svg-image")).toEqual(["image-format"]);
    expect(levelsOf(report, "/svg-image")).toEqual(["error"]);
    expect(idsOf(report, "/retina-image")).toEqual([]);
    expect(idsOf(report, "/gone-image")).toEqual(["image-unreachable"]);
    expect(idsOf(report, "/small-image")).toEqual(["image-size"]);
    expect(idsOf(report, "/warn-only")).toEqual(["title-long"]);
    expect(levelsOf(report, "/small-image")).toEqual(["warn"]);
    expect(result.code).toBe(0);
  });

  it("checks JPEG dimensions end to end, including a frame header far into the file", async () => {
    const urls = ["/real-jpeg", "/padded-jpeg", "/small-jpeg"].map((path) => `${server.origin}${path}`).join("\n");
    const report = (await run(["--urls", "-", "--json", "--fail-on", "never"], urls)).json as AuditReport;

    expect(idsOf(report, "/real-jpeg")).toEqual([]);
    expect(report.pages[0]?.image).toMatchObject({ contentType: "image/jpeg", width: 1200, height: 630 });
    expect(report.pages[1]?.image).toMatchObject({ width: 2400, height: 1260 });
    expect(idsOf(report, "/padded-jpeg")).toEqual([]);
    expect(idsOf(report, "/small-jpeg")).toEqual(["image-size"]);
    expect(report.pages[2]?.image).toMatchObject({ width: 800, height: 400 });
  });

  it("reports image-duplicate once per group, on the first page", async () => {
    const result = await run(["--urls", "-", "--json"], ["/clean", "/dup", "/clean-two"].map((path) => `${server.origin}${path}`).join("\n"));
    const report = result.json as AuditReport;

    expect(idsOf(report, "/clean")).toEqual(["image-duplicate"]);
    expect(report.pages[0]?.findings[0]?.pages).toEqual([`${server.origin}/dup`]);
    expect(idsOf(report, "/dup")).toEqual([]);
    expect(idsOf(report, "/clean-two")).toEqual([]);
    expect(report.summary).toMatchObject({ pages: 3, errors: 0, warnings: 1 });
  });

  it("fetches an image shared by many pages once", async () => {
    server.hits.clear();
    await run(["--urls", "-", "--quiet"], [`${server.origin}/clean`, `${server.origin}/dup`].join("\n"));

    expect(server.hits.get("/img/good.png")).toBe(1);
  });

  it("flags a body over --max-bytes as image-too-large", async () => {
    const result = await run(["--url", `${server.origin}/heavy`, "--max-bytes", "100000", "--json"]);

    expect(idsOf(result.json as AuditReport, "/heavy")).toEqual(["image-too-large"]);
    expect(result.code).toBe(1);
  });

  it("--only keeps selected checks and skips image fetches nobody asked for", async () => {
    server.hits.clear();
    const result = await run(["--url", `${server.origin}/everything-missing`, "--only", "title-missing,description-missing", "--json"]);

    expect(idsOf(result.json as AuditReport, "/everything-missing")).toEqual(["title-missing", "description-missing"]);
    expect(server.hits.has("/img/good.png")).toBe(false);
    expect(result.code).toBe(0);
  });

  it("--only does not turn an unreachable page into a pass", async () => {
    const result = await run(["--url", `${server.origin}/missing`, "--only", "image-missing", "--json"]);

    expect(idsOf(result.json as AuditReport, "/missing")).toEqual(["page-unreachable"]);
    expect(result.code).toBe(1);

    const hung = await run(["--url", `${server.origin}/hang`, "--only", "image-missing", "--timeout", "150", "--json"]);

    expect(idsOf(hung.json as AuditReport, "/hang")).toEqual(["page-unreachable"]);
    expect(hung.code).toBe(1);
  });

  it("audits every --url when the flag is repeated", async () => {
    const result = await run(["--url", `${server.origin}/clean`, "--url", `${server.origin}/warn-only`, "--url", `${server.origin}/missing`, "--json", "--fail-on", "never"]);

    expect(result.json?.pages.map((page) => page.url.replace(server.origin, ""))).toEqual(["/clean", "/warn-only", "/missing"]);
  });

  it("writes image URLs without query values to the JSON report", async () => {
    const result = await run(["--url", `${server.origin}/signed?page=1`, "--json", "--fail-on", "never"]);
    const text = result.out;

    expect(text).not.toContain("SECRETSIG");
    expect(text).not.toContain("tok123");
    expect(result.json?.pages[0]?.image?.url).toBe(`${server.origin}/img/good.png?X-Sig=REDACTED&expires=REDACTED`);
    expect(result.json?.pages[0]?.url).toBe(`${server.origin}/signed?page=REDACTED`);
    expect(text).toContain("X-Sig=REDACTED");
  });

  it("--only twitter-image-missing still fetches the og:image it falls back to", async () => {
    server.hits.clear();
    await run(["--url", `${server.origin}/clean`, "--only", "twitter-image-missing", "--quiet"]);

    expect(server.hits.get("/img/good.png")).toBe(1);
  });

  it("reads a real PNG: dimensions land in the report", async () => {
    const report = await runAudit({
      pages: [`${server.origin}/clean`],
      source: { kind: "url", value: `${server.origin}/clean` },
      failOn: "never",
      concurrency: 1,
      timeoutMs: 5_000,
      maxBytes: 8_000_000,
      only: null,
    });

    expect(report.pages[0]?.image).toMatchObject({ status: 200, contentType: "image/png", width: 1200, height: 630 });
  });

  it("times out a hanging page and a hanging image", async () => {
    const result = await run(["--urls", "-", "--timeout", "150", "--json", "--fail-on", "never"], [`${server.origin}/hang`, `${server.origin}/hang-image`].join("\n"));
    const report = result.json as AuditReport;

    expect(report.pages[0]?.findings[0]).toMatchObject({ id: "page-unreachable" });
    expect(report.pages[0]?.findings[0]?.message).toMatch(/timed out/);
    expect(report.pages[1]?.findings[0]).toMatchObject({ id: "image-unreachable" });
  });

  it("retries a 5xx image once", async () => {
    flakyHits = 0;
    const result = await run(["--url", `${server.origin}/flaky-image`, "--json"]);

    expect(flakyHits).toBe(2);
    expect(idsOf(result.json as AuditReport, "/flaky-image")).toEqual([]);
  });

  it("does not retry a 404", async () => {
    server.hits.clear();
    await run(["--url", `${server.origin}/missing`, "--quiet"]);

    expect(server.hits.get("/missing")).toBe(1);
  });
});

describe("audit command: sitemaps", () => {
  it("--sitemap audits a urlset", async () => {
    const result = await run(["--sitemap", `${server.origin}/sitemap.xml`, "--json"]);

    expect(result.json?.pages.map((page) => page.url)).toEqual([`${server.origin}/clean`, `${server.origin}/clean-two`, `${server.origin}/warn-only`]);
    expect(result.json?.source).toEqual({ kind: "sitemap", value: `${server.origin}/sitemap.xml` });
  });

  it("--sitemap follows an index, including relative <loc> entries", async () => {
    const result = await run(["--sitemap", `${server.origin}/sitemap-index.xml`, "--json"]);

    expect(result.json?.pages.map((page) => page.url.replace(server.origin, ""))).toEqual(["/clean", "/clean-two", "/everything-missing"]);
  });

  it("--limit samples evenly across the sitemap instead of taking the first n", async () => {
    const urls = ["/clean", "/clean-two", "/warn-only", "/dup", "/heavy", "/no-image"].map((path) => `${server.origin}${path}`).join("\n");
    const first = await run(["--urls", "-", "--limit", "3", "--json"], urls);
    const second = await run(["--urls", "-", "--limit", "3", "--json"], urls);

    expect(first.json?.pages.map((page) => page.url.replace(server.origin, ""))).toEqual(["/clean", "/warn-only", "/heavy"]);
    expect(second.json?.pages.map((page) => page.url)).toEqual(first.json?.pages.map((page) => page.url));
    expect(first.err).toContain("Sampling 3 of 6 pages");
    expect(first.out).not.toContain("Sampling");
    expect(() => JSON.parse(first.out)).not.toThrow();
  });

  it("--limit samples across sitemap index files too", async () => {
    const result = await run(["--sitemap", `${server.origin}/sitemap-index.xml`, "--limit", "2", "--json"]);

    expect(result.json?.pages.map((page) => page.url.replace(server.origin, ""))).toEqual(["/clean", "/clean-two"]);
    expect(server.hits.get("/part-2.xml")).toBeGreaterThan(0);
  });

  it("--limit at or above the page count audits everything", async () => {
    const result = await run(["--urls", "-", "--limit", "5", "--json"], `${server.origin}/clean\n${server.origin}/clean-two\n`);

    expect(result.json?.summary.pages).toBe(2);
    expect(result.err).not.toContain("Sampling");
  });

  it("ignores off-origin sitemap entries instead of crawling them", async () => {
    const result = await run(["--sitemap", `${server.origin}/sitemap-hostile.xml`, "--json"]);

    expect(result.json?.pages.map((page) => page.url)).toEqual([`${server.origin}/clean`]);
    expect(result.err).toContain("off-origin");
  });

  it("reads a local sitemap file and a --urls file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "og-audit-"));
    const sitemap = join(dir, "sitemap.xml");
    const list = join(dir, "urls.txt");
    await writeFile(sitemap, `<urlset><url><loc>${server.origin}/clean</loc></url></urlset>`);
    await writeFile(list, `# pages\n${server.origin}/clean-two\n\n`);

    expect((await run(["--sitemap", sitemap, "--json"])).json?.summary.pages).toBe(1);
    expect((await run(["--urls", list, "--json"])).json?.pages[0]?.url).toBe(`${server.origin}/clean-two`);
  });
});

describe("audit command: exit codes", () => {
  const warnPage = () => ["--url", `${server.origin}/warn-only`];
  const errorPage = () => ["--url", `${server.origin}/everything-missing`];

  it("--fail-on error (default): warnings pass, errors fail", async () => {
    expect((await run(warnPage())).code).toBe(0);
    expect((await run([...warnPage(), "--fail-on", "error"])).code).toBe(0);
    expect((await run(errorPage())).code).toBe(1);
  });

  it("--fail-on warn: warnings fail too", async () => {
    expect((await run([...warnPage(), "--fail-on", "warn"])).code).toBe(1);
    expect((await run([...errorPage(), "--fail-on", "warn"])).code).toBe(1);
    expect((await run(["--url", `${server.origin}/clean`, "--fail-on", "warn"])).code).toBe(0);
  });

  it("--fail-on never: always 0", async () => {
    expect((await run([...errorPage(), "--fail-on", "never"])).code).toBe(0);
  });

  it("exits 2 on usage errors", async () => {
    const cases = [
      [],
      ["--url", `${server.origin}/clean`, "--sitemap", `${server.origin}/sitemap.xml`],
      ["--url", "not-a-url"],
      ["--url", `${server.origin}/clean`, "--fail-on", "sometimes"],
      ["--url", `${server.origin}/clean`, "--only", "image-missing,nope"],
      ["--url", `${server.origin}/clean`, "--limit", "0"],
      ["--url", `${server.origin}/clean`, "--concurrency", "many"],
      ["--url", `${server.origin}/clean`, "--timeout"],
      ["--sitemap"],
    ];

    for (const argv of cases) {
      const result = await run(argv);
      expect(result.code, argv.join(" ")).toBe(2);
      expect(result.out).toBe("");
      expect(result.err).toMatch(/^Audit failed: /m);
    }
  });

  it("exits 2 when the sitemap cannot be read or lists nothing", async () => {
    expect((await run(["--sitemap", `${server.origin}/nope.xml`])).code).toBe(2);
    expect((await run(["--sitemap", `${server.origin}/sitemap-empty.xml`])).code).toBe(2);
    expect((await run(["--sitemap", "http://127.0.0.1:1/sitemap.xml", "--timeout", "500"])).code).toBe(2);
  });
});

describe("audit command: output", () => {
  it("--json - puts only JSON on stdout and the table on stderr", async () => {
    const result = await run(["--url", `${server.origin}/everything-missing`, "--json", "-"]);

    expect(() => JSON.parse(result.out)).not.toThrow();
    expect(result.err).toContain("What to fix first");
    expect(result.err).not.toContain("\u001b[");
    expect(result.code).toBe(1);
  });

  it("a bare --json also means stdout", async () => {
    const result = await run(["--url", `${server.origin}/clean`, "--json"]);

    expect(result.json?.tool).toBe("og-route-kit");
  });

  it("--json <path> writes the file and keeps stdout empty", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "og-audit-")), "nested", "report.json");
    const result = await run(["--url", `${server.origin}/everything-missing`, "--json", path]);
    const report = JSON.parse(await readFile(path, "utf8")) as AuditReport;

    expect(result.out).toBe("");
    expect(report.summary.errors).toBe(1);
  });

  it("has a stable JSON shape", async () => {
    const result = await run(["--url", `${server.origin}/everything-missing`, "--json"]);
    const report = result.json as AuditReport;

    expect(Object.keys(report)).toEqual(["tool", "schemaVersion", "generatedAt", "source", "failOn", "summary", "fixFirst", "pages"]);
    expect(report).toMatchObject({
      tool: "og-route-kit",
      schemaVersion: 1,
      source: { kind: "url", value: `${server.origin}/everything-missing` },
      failOn: "error",
      summary: { pages: 1, pagesWithFindings: 1, errors: 1, warnings: 3 },
      fixFirst: [{ id: "image-missing", level: "error", pages: 1, fix: expect.any(String) }, expect.anything(), expect.anything(), expect.anything()],
    });
    expect(Object.keys(report.pages[0] ?? {})).toEqual(["url", "status", "image", "findings"]);
    expect(report.pages[0]?.findings[0]).toEqual({ id: "image-missing", level: "error", message: expect.any(String) });
    expect(Date.parse(report.generatedAt)).not.toBeNaN();
  });

  it("--quiet prints the summary without the per-page table", async () => {
    const result = await run(["--url", `${server.origin}/everything-missing`, "--quiet"]);

    expect(result.out).toContain("1 page · 1 error · 3 warnings");
    expect(result.out).not.toContain(`${server.origin}/everything-missing\n`);
  });
});

describe("audit flag parsing", () => {
  it("applies defaults and caps concurrency at 8", () => {
    expect(parseAuditFlags(parseFlags(["--url", "https://x.test/"]))).toMatchObject({
      concurrency: 4,
      timeoutMs: 30_000,
      maxBytes: 8_000_000,
      limit: undefined,
      only: null,
      json: undefined,
      failOn: "error",
      quiet: false,
    });

    const capped = parseAuditFlags(parseFlags(["--url", "https://x.test/", "--concurrency", "50"]));
    expect(capped.concurrency).toBe(8);
    expect(capped.notes[0]).toMatch(/above the cap/);
  });

  it("parses --only, --json and --quiet", () => {
    const flags = parseAuditFlags(parseFlags(["--sitemap", "s.xml", "--only", "image-missing, title-long", "--json", "out.json", "--quiet"]));

    expect(flags.only).toEqual(new Set(["image-missing", "title-long"]));
    expect(flags.json).toBe("out.json");
    expect(flags.quiet).toBe(true);
  });

  it("parseUrlList skips blanks and comments and rejects non-http lines", () => {
    expect(parseUrlList("# c\n\nhttps://x.test/a\r\n  http://x.test/b  \n")).toEqual(["https://x.test/a", "http://x.test/b"]);
    expect(() => parseUrlList("https://x.test/a\n/relative")).toThrow(/Line 2/);
    expect(() => parseUrlList("file:///etc/passwd")).toThrow(/Line 1/);
  });
});
