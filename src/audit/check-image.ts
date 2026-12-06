import type { Finding, ImageProbe } from "./types.js";

export const HEAVY_IMAGE_BYTES = 300_000;
export const MAX_IMAGE_BYTES = 5_000_000;
export const IDEAL_WIDTH = 1200;
export const IDEAL_HEIGHT = 630;
/** 1200x630 and any larger image of the same shape pass; the shape may be off by this fraction. */
export const ASPECT_TOLERANCE = 0.02;

const IDEAL_ASPECT = IDEAL_WIDTH / IDEAL_HEIGHT;
const RELIABLE_TYPES: readonly string[] = ["image/png", "image/jpeg"];
const PARTIAL_TYPES: readonly string[] = ["image/webp", "image/gif", "image/avif"];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const IHDR_END = 24;

export interface ImageSize {
  width: number;
  height: number;
}

export type PngHeader = ImageSize;

export function hasPngSignature(bytes: Uint8Array): boolean {
  return bytes.byteLength >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** Reads width and height from the IHDR chunk, which a valid PNG places right after the signature. */
export function readPngHeader(bytes: Uint8Array): PngHeader | null {
  if (!hasPngSignature(bytes) || bytes.byteLength < IHDR_END) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isIhdr = view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452;

  if (!isIhdr) {
    return null;
  }

  const width = view.getUint32(16);
  const height = view.getUint32(20);

  return width > 0 && height > 0 ? { width, height } : null;
}

/** Dimensions of whichever of PNG, JPEG or WebP the bytes are, by signature rather than content-type. */
export function readImageSize(bytes: Uint8Array): ImageSize | null {
  return readPngHeader(bytes) ?? readJpegSize(bytes) ?? readWebpSize(bytes);
}

/** Walks JPEG marker segments to the first SOF (start of frame) marker, which carries height then width. */
export function readJpegSize(bytes: Uint8Array): ImageSize | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;

  while (offset + 4 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      return null;
    }

    const marker = bytes[offset + 1] as number;

    if (marker === 0xff) {
      offset += 1;
      continue;
    }

    // Standalone markers have no length: TEM, RSTn, SOI, EOI.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2;
      continue;
    }

    // SOS: entropy-coded data follows, so there is no frame header further on.
    if (marker === 0xda) {
      return null;
    }

    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

    if (isFrame) {
      if (offset + 9 > bytes.byteLength) {
        return null;
      }

      const height = view.getUint16(offset + 5);
      const width = view.getUint16(offset + 7);

      return width > 0 && height > 0 ? { width, height } : null;
    }

    offset += 2 + view.getUint16(offset + 2);
  }

  return null;
}

/** Reads the canvas size from a WebP's first chunk: VP8 (lossy), VP8L (lossless) or VP8X (extended). */
export function readWebpSize(bytes: Uint8Array): ImageSize | null {
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));

  if (bytes.byteLength < 30 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP") {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunk = ascii(12, 4);
  let size: ImageSize | null = null;

  if (chunk === "VP8 ") {
    const startCode = bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a;
    size = startCode ? { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff } : null;
  } else if (chunk === "VP8L") {
    const bits = view.getUint32(21, true);
    size = bytes[20] === 0x2f ? { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 } : null;
  } else if (chunk === "VP8X") {
    size = {
      width: 1 + (bytes[24] as number) + ((bytes[25] as number) << 8) + ((bytes[26] as number) << 16),
      height: 1 + (bytes[27] as number) + ((bytes[28] as number) << 8) + ((bytes[29] as number) << 16),
    };
  }

  return size && size.width > 0 && size.height > 0 ? size : null;
}

/** Names what a body looks like, so "not a PNG" messages can say what it is instead. */
export function sniffContent(bytes: Uint8Array): string | null {
  const text = new TextDecoder().decode(bytes.subarray(0, 64)).trimStart().toLowerCase();

  if (text.startsWith("<!doctype") || text.startsWith("<html") || text.startsWith("<head")) return "HTML";
  if (text.startsWith("<?xml") || text.startsWith("<svg")) return "SVG/XML";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "JPEG";
  if (text.startsWith("gif8")) return "GIF";
  if (text.startsWith("riff") && text.slice(8, 12) === "webp") return "WebP";

  return null;
}

/** Every check that depends on the fetched image. Pure: a function of the probe and the byte cap. */
export function checkImage(probe: ImageProbe, maxBytes: number): Finding[] {
  if (probe.status === null) {
    return [{ id: "image-unreachable", level: "error", message: `image request failed: ${probe.error ?? "unknown error"}` }];
  }

  if (probe.status < 200 || probe.status > 299) {
    return [{ id: "image-unreachable", level: "error", message: `image returned HTTP ${probe.status}` }];
  }

  const findings: Finding[] = [];
  const contentType = (probe.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const format = checkFormat(contentType, probe.head, readPngHeader(probe.head) !== null);
  const dimensions = readImageSize(probe.head);

  if (format) {
    findings.push(format);
  }

  const limit = Math.min(maxBytes, MAX_IMAGE_BYTES);
  const size = `${probe.truncated ? "over " : ""}${formatBytes(probe.bytes)}`;

  if (probe.bytes > limit || probe.truncated) {
    findings.push({
      id: "image-too-large",
      level: "error",
      message: `image is ${size}, above the ${formatBytes(limit)} limit${limit === MAX_IMAGE_BYTES ? " (X rejects images over 5 MB)" : ""}`,
    });
  } else if (probe.bytes > HEAVY_IMAGE_BYTES) {
    findings.push({
      id: "image-heavy",
      level: "warn",
      message: `image is ${size}; WhatsApp drops the preview image above ~${formatBytes(HEAVY_IMAGE_BYTES)}`,
    });
  }

  if (dimensions) {
    const sizeFinding = checkDimensions(dimensions);

    if (sizeFinding) {
      findings.push(sizeFinding);
    }
  }

  return findings;
}

/**
 * `image-format`: the content type decides the level (PNG and JPEG pass, WebP, GIF and AVIF warn,
 * everything else errors), and the body must back the content type up. An HTML error page served
 * as `image/png` is an error whatever the header says.
 */
function checkFormat(contentType: string, head: Uint8Array, hasPngHeader: boolean): Finding | null {
  const sniffed = sniffContent(head);
  const named = contentType || "no content-type";

  if (!contentType.startsWith("image/")) {
    return { id: "image-format", level: "error", message: `image is served as ${named}${sniffed ? ` and the body looks like ${sniffed}` : ""}, not an image` };
  }

  if (head.byteLength === 0) {
    return { id: "image-format", level: "error", message: `image is served as ${contentType} but the body is empty` };
  }

  if (sniffed === "HTML" || sniffed === "SVG/XML") {
    return { id: "image-format", level: "error", message: `image is served as ${contentType} but the body looks like ${sniffed}` };
  }

  if (RELIABLE_TYPES.includes(contentType)) {
    if (hasPngSignature(head) && !hasPngHeader) {
      return { id: "image-format", level: "error", message: `image is served as ${contentType}; the PNG signature is present but the IHDR header is missing or corrupt` };
    }

    if (!hasPngSignature(head) && sniffed !== "JPEG") {
      return { id: "image-format", level: "error", message: `image is served as ${contentType} but the body is not PNG or JPEG data` };
    }

    return null;
  }

  if (PARTIAL_TYPES.includes(contentType)) {
    return { id: "image-format", level: "warn", message: `image is ${contentType}; it renders on most scrapers but fails on some, WhatsApp in particular. Use PNG or JPEG` };
  }

  return { id: "image-format", level: "error", message: `image is ${contentType}; link previews render PNG and JPEG reliably, not this. Use PNG or JPEG` };
}

/** Applies to PNG, JPEG and WebP alike. Passes 1200x630 and any larger image within 2% of that shape, so 2x and 3x renders are fine. */
function checkDimensions({ width, height }: ImageSize): Finding | null {
  const aspect = width / height;
  const shapeOff = Math.abs(aspect / IDEAL_ASPECT - 1) > ASPECT_TOLERANCE;

  if (width >= IDEAL_WIDTH && !shapeOff) {
    return null;
  }

  const dimensions = `${width}x${height}`;
  const reason = shapeOff ? `${aspect.toFixed(2)}:1, not the 1.91:1 previews are cropped to` : `under ${IDEAL_WIDTH} wide`;

  return {
    id: "image-size",
    level: "warn",
    message: `image is ${dimensions} (${reason}); use ${IDEAL_WIDTH}x${IDEAL_HEIGHT} or a larger image of the same shape, such as 2400x1260 (${dimensions} is not fine)`,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(1)} MB`;
  }

  if (bytes >= 1_000) {
    return `${Math.round(bytes / 1_000)} KB`;
  }

  return `${bytes} B`;
}
