import type { Finding, ImageProbe } from "./types.js";

export const HEAVY_IMAGE_BYTES = 300_000;
export const MAX_IMAGE_BYTES = 5_000_000;
export const IDEAL_WIDTH = 1200;
export const IDEAL_HEIGHT = 630;
export const MIN_WIDTH = 600;
export const MIN_HEIGHT = 315;
export const MIN_ASPECT = 1.6;
export const MAX_ASPECT = 2.1;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const IHDR_END = 24;

export interface PngHeader {
  width: number;
  height: number;
}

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
  const header = readPngHeader(probe.head);
  const sniffed = sniffContent(probe.head);

  if (!contentType.startsWith("image/")) {
    findings.push({
      id: "image-not-png",
      level: "error",
      message: `image is served as ${contentType || "no content-type"}${sniffed ? ` and the body looks like ${sniffed}` : ""}, not an image`,
    });
  } else if (!hasPngSignature(probe.head)) {
    const body = sniffed ? `looks like ${sniffed}` : probe.head.byteLength === 0 ? "is empty" : "is not PNG data";
    findings.push({
      id: "image-not-png",
      level: "error",
      message: `image is served as ${contentType} but the body ${body}, not a PNG`,
    });
  } else if (!header) {
    findings.push({ id: "image-not-png", level: "error", message: "PNG signature is present but the IHDR header is missing or corrupt" });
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

  if (header) {
    const sizeFinding = checkDimensions(header);

    if (sizeFinding) {
      findings.push(sizeFinding);
    }
  }

  return findings;
}

function checkDimensions({ width, height }: PngHeader): Finding | null {
  if (width === IDEAL_WIDTH && height === IDEAL_HEIGHT) {
    return null;
  }

  const aspect = width / height;
  const dimensions = `${width}x${height}`;

  if (width < MIN_WIDTH || height < MIN_HEIGHT) {
    return {
      id: "image-size",
      level: "error",
      message: `image is ${dimensions}, under the ${MIN_WIDTH}x${MIN_HEIGHT} minimum for large previews`,
    };
  }

  if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) {
    return {
      id: "image-size",
      level: "error",
      message: `image is ${dimensions} (${aspect.toFixed(2)}:1); previews expect about 1.91:1 and will be cropped`,
    };
  }

  return {
    id: "image-size",
    level: "warn",
    message: `image is ${dimensions}, not the recommended ${IDEAL_WIDTH}x${IDEAL_HEIGHT}`,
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
