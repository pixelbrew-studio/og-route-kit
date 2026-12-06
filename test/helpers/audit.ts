import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { parseMeta } from "../../src/audit/parse-meta.js";
import type { ImageProbe, PageProbe } from "../../src/audit/types.js";
import type { AuditIo } from "../../src/cli/audit.js";

/** A real 1x1 PNG, for the header reader. */
export const REAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;

  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }

  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

/** A PNG signature plus a valid IHDR chunk, padded to `totalBytes`. Enough for header checks. */
export function makePng(width: number, height: number, totalBytes = 0): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);

  const type = Buffer.from("IHDR");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(13);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, ihdr])));

  const header = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), length, type, ihdr, crc]);

  return Buffer.concat([header, Buffer.alloc(Math.max(0, totalBytes - header.byteLength))]);
}

/** Starts with a JPEG signature; enough for the format check. */
export const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

/** Real JPEG and WebP files made with an image encoder, named after what they contain. */
export function fixture(name: string): Buffer {
  return readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
}

/** Inserts APP segments (such as EXIF or an ICC profile) after the SOI marker, pushing the SOF marker far into the file. */
export function withLeadingSegments(jpeg: Buffer, segmentBytes: number, count: number): Buffer {
  const segment = Buffer.alloc(2 + 2 + segmentBytes);
  segment.set([0xff, 0xe2]);
  segment.writeUInt16BE(2 + segmentBytes, 2);

  return Buffer.concat([jpeg.subarray(0, 2), ...Array.from({ length: count }, () => segment), jpeg.subarray(2)]);
}

export type MetaInput = Record<string, string | string[]>;

export const GOOD_META: MetaInput = {
  "og:title": "A fine title",
  "og:description": "A fine description.",
  "og:image": "https://example.com/og.png",
  "og:image:alt": "A card",
  "og:url": "https://example.com/page",
  "twitter:card": "summary_large_image",
  "twitter:image": "https://example.com/og.png",
};

export function html(meta: MetaInput): string {
  const tags = Object.entries(meta).flatMap(([key, value]) =>
    [value].flat().map((content) => `<meta property="${key}" content="${content.replace(/"/g, "&quot;")}">`),
  );

  return `<!doctype html><html><head><title>t</title>${tags.join("\n")}</head><body></body></html>`;
}

export function goodImage(overrides: Partial<ImageProbe> = {}): ImageProbe {
  const head = makePng(1200, 630);

  return { url: "https://example.com/og.png", status: 200, contentType: "image/png", bytes: 120_000, truncated: false, head: new Uint8Array(head), ...overrides };
}

export function pageProbe(meta: MetaInput | null, overrides: Partial<PageProbe> = {}): PageProbe {
  const base: PageProbe = {
    url: "https://example.com/page",
    finalUrl: "https://example.com/page",
    status: 200,
    meta: meta ? parseMeta(html(meta)) : null,
    imageUrl: "https://example.com/og.png",
    image: goodImage(),
  };

  return { ...base, ...overrides };
}

export interface TestServer {
  origin: string;
  hits: Map<string, number>;
  close: () => Promise<void>;
}

export type Route = (request: IncomingMessage, response: ServerResponse) => void;

export async function startServer(routes: (origin: string) => Record<string, Route>): Promise<TestServer> {
  const hits = new Map<string, number>();
  let table: Record<string, Route> = {};
  const server: Server = createServer((request, response) => {
    const path = request.url ?? "/";
    hits.set(path, (hits.get(path) ?? 0) + 1);
    const route = table[path];

    if (route) {
      route(request, response);
    } else {
      response.writeHead(404, { "content-type": "text/plain" }).end("not found");
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  table = routes(origin);

  return {
    origin,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function send(status: number, contentType: string, body: string | Buffer, extra: Record<string, string> = {}): Route {
  return (_request, response) => {
    response.writeHead(status, { "content-type": contentType, ...extra }).end(body);
  };
}

export function captureIo(stdin = ""): AuditIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];

  return { out, err, stdout: (text) => void out.push(text), stderr: (text) => void err.push(text), readStdin: async () => stdin, color: false };
}
