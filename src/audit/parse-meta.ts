import type { MetaTags } from "./types.js";

// Not a general HTML parser. This is a focused scan for `<meta property|name="…" content="…">`
// tags: it handles single, double and unquoted attribute values, any attribute order,
// self-closing tags, several tags on one line, and `>` inside a quoted value. Comments,
// <script> and <style> bodies are blanked first so markup inside them is never read as a tag.
// Everything else in the document is ignored on purpose.

const META_TAG = /<meta\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// Spellings that mean the same card image. The plain key wins when both are present.
const ALIASES: Record<string, string[]> = {
  "og:image": ["og:image:url", "og:image:secure_url"],
  "twitter:image": ["twitter:image:src"],
};

export function parseMeta(html: string): MetaTags {
  const values = new Map<string, string[]>();
  const source = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "");

  for (const tag of source.matchAll(META_TAG)) {
    const attributes = readAttributes(tag[1] ?? "");
    const key = (attributes.get("property") ?? attributes.get("name"))?.trim().toLowerCase();
    const content = attributes.get("content");

    if (!key || content === undefined) {
      continue;
    }

    const list = values.get(key) ?? [];
    list.push(decodeEntities(content).trim());
    values.set(key, list);
  }

  const read = (key: string): string[] => {
    const lower = key.toLowerCase();

    return [lower, ...(ALIASES[lower] ?? [])].flatMap((name) => values.get(name) ?? []);
  };

  return {
    get: (key) => read(key).find((value) => value.length > 0),
    getAll: (key) => [...new Set(read(key))],
  };
}

function readAttributes(raw: string): Map<string, string> {
  const attributes = new Map<string, string>();

  for (const match of raw.matchAll(ATTRIBUTE)) {
    const name = match[1]?.toLowerCase();

    if (name && !attributes.has(name)) {
      attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "");
    }
  }

  return attributes;
}

export function decodeEntities(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (entity, decimal, hex, name) => {
    if (name) {
      return NAMED_ENTITIES[String(name).toLowerCase()] ?? entity;
    }

    const codePoint = decimal ? Number(decimal) : Number.parseInt(hex, 16);

    return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
  });
}
