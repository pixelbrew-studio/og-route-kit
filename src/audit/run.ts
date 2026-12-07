import { readImageSize } from "./check-image.js";
import { IMAGE_PROBE_CHECKS, checkPage, findDuplicateImages } from "./checks.js";
import { mapPool, probeImage, probePage } from "./fetch.js";
import type { NetworkOptions } from "./fetch.js";
import { parseMeta } from "./parse-meta.js";
import { buildReport } from "./report.js";
import type { AuditReport, CheckId, FailOn, Finding, ImageProbe, PageProbe, PageResult } from "./types.js";

export interface AuditConfig extends NetworkOptions {
  pages: string[];
  source: AuditReport["source"];
  failOn: FailOn;
  concurrency: number;
  /** Only report these checks. Null runs everything. */
  only: ReadonlySet<CheckId> | null;
  onProgress?: ((done: number, total: number) => void) | undefined;
}

export async function runAudit(config: AuditConfig): Promise<AuditReport> {
  const wants = (id: CheckId) => !config.only || config.only.has(id);
  const needsImage = IMAGE_PROBE_CHECKS.some(wants);
  // Many pages share one default image; fetch it once.
  const images = new Map<string, Promise<ImageProbe>>();
  let done = 0;

  const probes = await mapPool(config.pages, config.concurrency, async (url) => {
    const fetched = await probePage(url, config);
    const meta = fetched.status === null ? null : parseMeta(fetched.html);
    const rawImage = meta?.get("og:image");
    const imageUrl = rawImage ? resolveUrl(rawImage, fetched.finalUrl) : null;
    let image: ImageProbe | null = null;

    if (imageUrl && needsImage) {
      const cached = images.get(imageUrl) ?? probeImage(imageUrl, config);
      images.set(imageUrl, cached);
      image = await cached;
    }

    config.onProgress?.((done += 1), config.pages.length);

    const probe: PageProbe = { url, finalUrl: fetched.finalUrl, status: fetched.status, meta, imageUrl, image };

    if (fetched.error) {
      probe.error = fetched.error;
    }

    return probe;
  });

  const duplicates = wants("image-duplicate") ? findDuplicateImages(probes) : new Map<string, Finding>();

  const pages: PageResult[] = probes.map((probe) => {
    const findings = [...checkPage(probe, config.maxBytes), ...(duplicates.get(probe.url) ? [duplicates.get(probe.url) as Finding] : [])];
    const header = probe.image ? readImageSize(probe.image.head) : null;

    return {
      url: probe.url,
      status: probe.status,
      image: probe.image
        ? {
            url: probe.image.url,
            status: probe.image.status,
            contentType: probe.image.contentType,
            bytes: probe.image.bytes,
            width: header?.width ?? null,
            height: header?.height ?? null,
          }
        : null,
      // A page that cannot be fetched is never narrowed away: --only selects checks, not reachability.
      findings: findings.filter((finding) => finding.id === "page-unreachable" || wants(finding.id)),
    };
  });

  return buildReport({ source: config.source, failOn: config.failOn, pages });
}

function resolveUrl(value: string, base: string): string {
  try {
    return new URL(value, base).href;
  } catch {
    return value;
  }
}
