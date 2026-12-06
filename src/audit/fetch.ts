import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

import { isHttpUrl } from "./sitemap.js";
import type { ImageProbe } from "./types.js";

export const USER_AGENT = "og-route-kit-audit (+https://github.com/pixelbrew-studio/og-route-kit)";
export const DEFAULT_RETRY_DELAY_MS = 400;

// Enough for a JPEG to get past EXIF and ICC profile segments to its SOF marker.
const HEAD_BYTES = 256 * 1024;
const PAGE_MAX_BYTES = 2_000_000;
const SITEMAP_MAX_BYTES = 50_000_000;

export interface NetworkOptions {
  timeoutMs: number;
  maxBytes: number;
  retryDelayMs?: number;
}

export interface PageFetch {
  status: number | null;
  finalUrl: string;
  error?: string;
  html: string;
}

interface Attempt<T> {
  value: T;
  retry: boolean;
}

/** One retry after a short pause. The attempt decides whether its outcome is worth retrying. */
async function withRetry<T>(attempt: () => Promise<Attempt<T>>, delayMs = DEFAULT_RETRY_DELAY_MS): Promise<T> {
  const first = await attempt();

  if (!first.retry) {
    return first.value;
  }

  await new Promise((resolve) => setTimeout(resolve, delayMs));

  return (await attempt()).value;
}

export async function probePage(url: string, options: NetworkOptions): Promise<PageFetch> {
  return withRetry<PageFetch>(async () => {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" },
        signal: AbortSignal.timeout(options.timeoutMs),
      });

      if (!response.ok) {
        await response.body?.cancel();

        return { value: { status: response.status, finalUrl: response.url || url, html: "" }, retry: response.status >= 500 };
      }

      // Read the whole document, not just <head>: Next.js streams metadata into <body> for unrecognised user agents.
      const body = await readBody(response, PAGE_MAX_BYTES);

      return { value: { status: response.status, finalUrl: response.url || url, html: new TextDecoder().decode(body.bytes) }, retry: false };
    } catch (error) {
      return { value: { status: null, finalUrl: url, error: describeError(error, options.timeoutMs), html: "" }, retry: !isTimeout(error) };
    }
  }, options.retryDelayMs);
}

export async function probeImage(url: string, options: NetworkOptions): Promise<ImageProbe> {
  const failed = (error: string): ImageProbe => ({ url, status: null, error, contentType: null, bytes: 0, truncated: false, head: new Uint8Array() });

  if (!isHttpUrl(url)) {
    return failed("only http(s) image URLs can be fetched");
  }

  return withRetry<ImageProbe>(async () => {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": USER_AGENT, accept: "image/png,image/*;q=0.8,*/*;q=0.5" },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      const contentType = response.headers.get("content-type");

      if (!response.ok) {
        await response.body?.cancel();

        return { value: { ...failed(""), status: response.status, contentType }, retry: response.status >= 500 };
      }

      const declared = Number(response.headers.get("content-length"));
      const body = await readBody(response, options.maxBytes, HEAD_BYTES);
      const bytes = body.truncated && Number.isFinite(declared) ? Math.max(body.size, declared) : body.size;

      return {
        value: { url, status: response.status, contentType, bytes, truncated: body.truncated, head: body.bytes },
        retry: false,
      };
    } catch (error) {
      return { value: failed(describeError(error, options.timeoutMs)), retry: !isTimeout(error) };
    }
  }, options.retryDelayMs);
}

/** Reads a sitemap from a URL or a local path, unzipping `.gz` files. Throws on any failure. */
export async function readSitemapSource(source: string, options: NetworkOptions): Promise<string> {
  const bytes = isHttpUrl(source) ? await fetchSitemapBytes(source, options) : await readFile(source);

  return new TextDecoder().decode(isGzip(bytes) ? gunzipSync(bytes, { maxOutputLength: SITEMAP_MAX_BYTES }) : bytes);
}

async function fetchSitemapBytes(url: string, options: NetworkOptions): Promise<Uint8Array> {
  const result = await withRetry<{ bytes?: Uint8Array; error?: string }>(async () => {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": USER_AGENT, accept: "application/xml,text/xml;q=0.9,*/*;q=0.5" },
        signal: AbortSignal.timeout(options.timeoutMs),
      });

      if (!response.ok) {
        await response.body?.cancel();

        return { value: { error: `HTTP ${response.status}` }, retry: response.status >= 500 };
      }

      return { value: { bytes: (await readBody(response, SITEMAP_MAX_BYTES)).bytes }, retry: false };
    } catch (error) {
      return { value: { error: describeError(error, options.timeoutMs) }, retry: !isTimeout(error) };
    }
  }, options.retryDelayMs);

  if (!result.bytes) {
    throw new Error(`Could not read sitemap ${url}: ${result.error}`);
  }

  return result.bytes;
}

/** Runs `task` over `items` with at most `concurrency` in flight, keeping result order. */
export async function mapPool<T, R>(items: readonly T[], concurrency: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index] as T, index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));

  return results;
}

interface Body {
  /** The first `keepBytes` bytes. */
  bytes: Uint8Array;
  /** Bytes read, which stops just past `maxBytes`. */
  size: number;
  truncated: boolean;
}

/** Reads up to `maxBytes` of the body, counting all of it but keeping only the first `keepBytes`. */
async function readBody(response: Response, maxBytes: number, keepBytes = maxBytes): Promise<Body> {
  if (!response.body) {
    return { bytes: new Uint8Array(), size: 0, truncated: false };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let kept = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      if (kept < keepBytes) {
        chunks.push(value);
        kept += value.byteLength;
      }

      size += value.byteLength;

      if (size > maxBytes) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(Math.min(size, keepBytes));
  let offset = 0;

  for (const chunk of chunks) {
    const room = bytes.byteLength - offset;

    if (room <= 0) {
      break;
    }

    bytes.set(chunk.subarray(0, room), offset);
    offset += Math.min(chunk.byteLength, room);
  }

  return { bytes, size, truncated };
}

function isGzip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function describeError(error: unknown, timeoutMs: number): string {
  if (isTimeout(error)) {
    return `timed out after ${timeoutMs} ms`;
  }

  if (!(error instanceof Error)) {
    return String(error);
  }

  const cause = error.cause instanceof Error ? (error.cause as Error & { code?: string }) : null;

  return cause ? `${error.message} (${cause.code ?? cause.message})` : error.message;
}
