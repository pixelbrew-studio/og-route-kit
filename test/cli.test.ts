import { afterEach, describe, expect, it, vi } from "vitest";

import { buildPreviewUrls, optionalPositiveInteger, parseFlags, requireString } from "../src/cli/args.js";

import { assertPngBody, assertPngResponseHeaders, assertPngSignature, fetchPng } from "../src/cli/fetch-png.js";
import { runCli } from "../src/cli/run.js";
import { COMMANDS, commandHelp } from "../src/cli/usage.js";
import { REAL_PNG, makePng } from "./helpers/audit.js";

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngResponse(): Uint8Array {
  return new Uint8Array(REAL_PNG);
}

function makeResponse(init: {
  ok?: boolean;
  status?: number;
  statusText?: string;
  contentType?: string;
  contentLength?: string;
  body?: Uint8Array;
  chunks?: Uint8Array[];
  onBodyRead?: () => void;
  onCancel?: () => void;
}): Response {
  const headers = new Map<string, string>();
  if (init.contentType !== undefined) headers.set("content-type", init.contentType);
  if (init.contentLength !== undefined) headers.set("content-length", init.contentLength);

  const chunks = init.chunks ?? [init.body ?? pngResponse()];
  let chunkIndex = 0;
  const stream = {
    getReader: () => ({
      read: async () => {
        init.onBodyRead?.();
        const chunk = chunks[chunkIndex];

        if (chunk) {
          chunkIndex += 1;
          return { done: false, value: chunk };
        }

        return { done: true, value: undefined };
      },
      cancel: async () => {
        init.onCancel?.();
      },
      releaseLock: () => {},
    }),
  };

  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: init.statusText ?? "OK",
    headers: {
      get: (key: string) => headers.get(key.toLowerCase()) ?? null,
    },
    body: stream,
    arrayBuffer: async () => {
      init.onBodyRead?.();
      const body = init.body ?? pngResponse();
      return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    },
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("assertPngResponseHeaders", () => {
  it("throws on a not-ok response without reading the body", () => {
    const response = makeResponse({ ok: false, status: 502, statusText: "Bad Gateway", contentType: "image/png" });
    expect(() => assertPngResponseHeaders(response, 8_000_000)).toThrow(/502/);
  });

  it("throws when content-type is not image/png", () => {
    const response = makeResponse({ contentType: "text/html" });
    expect(() => assertPngResponseHeaders(response, 8_000_000)).toThrow(/image\/png/);
  });

  it("throws when Content-Length exceeds the byte cap", () => {
    const response = makeResponse({ contentType: "image/png", contentLength: "9000000" });
    expect(() => assertPngResponseHeaders(response, 8_000_000)).toThrow(/max/i);
  });

  it("passes for an ok image/png response within the cap", () => {
    const response = makeResponse({ contentType: "image/png", contentLength: "100" });
    expect(() => assertPngResponseHeaders(response, 8_000_000)).not.toThrow();
  });
});

describe("assertPngSignature", () => {
  it("throws when bytes do not start with the PNG signature", () => {
    expect(() => assertPngSignature(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]))).toThrow(/PNG/);
  });

  it("accepts bytes that start with the PNG signature", () => {
    expect(() => assertPngSignature(pngResponse())).not.toThrow();
  });
});

describe("assertPngBody", () => {
  it("accepts a complete PNG", () => {
    expect(() => assertPngBody(pngResponse())).not.toThrow();
  });

  it("rejects a body that is only the signature", () => {
    expect(() => assertPngBody(PNG_SIGNATURE)).toThrow(/IHDR/);
  });

  it("rejects a signature followed by garbage", () => {
    expect(() => assertPngBody(new Uint8Array([...PNG_SIGNATURE, 0, 1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/valid PNG/);
  });

  it("rejects a header-only PNG with no image data", () => {
    expect(() => assertPngBody(new Uint8Array(makePng(1200, 630)))).toThrow(/image data/);
  });

  it("rejects a PNG cut off inside its IHDR chunk", () => {
    expect(() => assertPngBody(new Uint8Array(REAL_PNG.subarray(0, 20)))).toThrow(/valid PNG/);
  });
});

describe("fetchPng", () => {
  it("rejects a header-only PNG body served as image/png", async () => {
    const response = makeResponse({ contentType: "image/png", body: new Uint8Array(makePng(1200, 630)) });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(fetchPng("https://example.test/og.png", {})).rejects.toThrow(/valid PNG/);
  });

  it("rejects invalid byte caps before fetching", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(fetchPng("https://example.test/og.png", { maxBytes: Number.NaN })).rejects.toThrow(/maxBytes/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects invalid timeouts before fetching", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(fetchPng("https://example.test/og.png", { timeoutMs: 0 })).rejects.toThrow(/timeoutMs/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("throws on a not-ok response and never reads the body", async () => {
    let bodyRead = false;
    const response = makeResponse({
      ok: false,
      status: 404,
      statusText: "Not Found",
      contentType: "image/png",
      onBodyRead: () => {
        bodyRead = true;
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(fetchPng("https://example.test/og.png", {})).rejects.toThrow(/404/);
    expect(bodyRead).toBe(false);
  });

  it("throws when content-type is not image/png before reading the body", async () => {
    let bodyRead = false;
    const response = makeResponse({
      contentType: "text/html",
      onBodyRead: () => {
        bodyRead = true;
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(fetchPng("https://example.test/og.png", {})).rejects.toThrow(/image\/png/);
    expect(bodyRead).toBe(false);
  });

  it("throws when Content-Length exceeds maxBytes before reading the body", async () => {
    let bodyRead = false;
    const response = makeResponse({
      contentType: "image/png",
      contentLength: "9000000",
      onBodyRead: () => {
        bodyRead = true;
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(fetchPng("https://example.test/og.png", { maxBytes: 8_000_000 })).rejects.toThrow(/max/i);
    expect(bodyRead).toBe(false);
  });

  it("throws when the body is not a PNG even with a PNG content-type", async () => {
    const response = makeResponse({
      contentType: "image/png",
      body: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8]),
    });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(fetchPng("https://example.test/og.png", {})).rejects.toThrow(/PNG/);
  });

  it("throws and cancels the stream when the body exceeds maxBytes while reading", async () => {
    let cancelled = false;
    const response = makeResponse({
      contentType: "image/png",
      chunks: [PNG_SIGNATURE, new Uint8Array([1, 2, 3, 4])],
      onCancel: () => {
        cancelled = true;
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(fetchPng("https://example.test/og.png", { maxBytes: 10 })).rejects.toThrow(/max/i);
    expect(cancelled).toBe(true);
  });

  it("returns the bytes for a valid small PNG", async () => {
    const body = pngResponse();
    const response = makeResponse({ contentType: "image/png", body });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    const bytes = await fetchPng("https://example.test/og.png", {});
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(bytes.slice(0, 8))).toEqual(Array.from(PNG_SIGNATURE));
  });

  it("passes an AbortSignal to fetch for the timeout", async () => {
    const body = pngResponse();
    const response = makeResponse({ contentType: "image/png", body });
    const fetchSpy = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(response));
    vi.stubGlobal("fetch", fetchSpy);

    await fetchPng("https://example.test/og.png", { timeoutMs: 1000 });
    const init = fetchSpy.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("CLI args", () => {
  describe("parseFlags", () => {
    it("collects a repeated --url and keeps the last value of other flags", () => {
      expect(parseFlags(["--url", "a", "--url", "b", "--limit", "1", "--limit", "2"])).toEqual({ url: ["a", "b"], limit: "2" });
      expect(parseFlags(["--url", "a"])).toEqual({ url: "a" });
    });

    it("parses key-value pairs", () => {
      expect(parseFlags(["--url", "x", "--out", "y"])).toEqual({ url: "x", out: "y" });
    });

    it("treats a lone flag as boolean true", () => {
      expect(parseFlags(["--verbose"])).toEqual({ verbose: true });
    });

    it("treats consecutive flags as boolean true", () => {
      expect(parseFlags(["--a", "--b"])).toEqual({ a: true, b: true });
    });

    it("ignores non-flag tokens at the start", () => {
      expect(parseFlags(["export", "--url", "x"])).toEqual({ url: "x" });
    });

    it("stores a negative number string as a string value", () => {
      expect(parseFlags(["--max-bytes", "-5"])).toEqual({ "max-bytes": "-5" });
    });
  });

  describe("requireString", () => {
    it("returns the value when present and non-empty", () => {
      expect(requireString({ url: "https://example.com" }, "url")).toBe("https://example.com");
    });

    it("throws for a missing key", () => {
      expect(() => requireString({}, "url")).toThrow(/Missing required flag --url/);
    });

    it("throws for a boolean true value", () => {
      expect(() => requireString({ url: true }, "url")).toThrow(/Missing required flag --url/);
    });

    it("throws for an empty string", () => {
      expect(() => requireString({ url: "" }, "url")).toThrow(/Missing required flag --url/);
    });
  });

  describe("optionalPositiveInteger", () => {
    it("returns the fallback when the key is absent", () => {
      expect(optionalPositiveInteger({}, "timeout", 5000)).toBe(5000);
    });

    it("parses a valid positive integer string", () => {
      expect(optionalPositiveInteger({ timeout: "10" }, "timeout", 5000)).toBe(10);
    });

    it("throws for zero", () => {
      expect(() => optionalPositiveInteger({ timeout: "0" }, "timeout", 5000)).toThrow(
        /Flag --timeout requires a positive integer/,
      );
    });

    it("throws for a negative number string", () => {
      expect(() => optionalPositiveInteger({ timeout: "-5" }, "timeout", 5000)).toThrow(
        /Flag --timeout requires a positive integer/,
      );
    });

    it("throws for a decimal string", () => {
      expect(() => optionalPositiveInteger({ timeout: "5.5" }, "timeout", 5000)).toThrow(
        /Flag --timeout requires a positive integer/,
      );
    });

    it("throws for a non-numeric string", () => {
      expect(() => optionalPositiveInteger({ timeout: "abc" }, "timeout", 5000)).toThrow(
        /Flag --timeout requires a positive integer/,
      );
    });

    it("throws for a boolean true value", () => {
      expect(() => optionalPositiveInteger({ timeout: true }, "timeout", 5000)).toThrow(
        /Flag --timeout requires a positive integer/,
      );
    });
  });

  describe("buildPreviewUrls", () => {
    it("returns 3 lines with default origin and route", () => {
      const lines = buildPreviewUrls({});
      expect(lines).toHaveLength(3);
      expect(lines[0]).toMatch(/^Product: /);
      expect(lines[1]).toMatch(/^Article: /);
      expect(lines[2]).toMatch(/^Changelog: /);
      for (const line of lines) {
        expect(line).toContain("http://localhost:3000/api/og?");
      }
    });

    it("uses the provided origin and trims trailing slashes", () => {
      const lines = buildPreviewUrls({ origin: "https://x.dev/" });
      for (const line of lines) {
        expect(line).toContain("https://x.dev/api/og?");
      }
    });

    it("prepends a slash to a route that lacks one", () => {
      const lines = buildPreviewUrls({ origin: "https://x.dev/", route: "og" });
      for (const line of lines) {
        expect(line).toContain("https://x.dev/og?");
      }
    });
  });
});

describe("subcommand --help", () => {
  const cases = [
    { command: "export", flags: ["--url", "--out", "--max-bytes", "--timeout"] },
    { command: "check", flags: ["--url", "--max-bytes", "--timeout"] },
    { command: "preview", flags: ["--origin", "--route"] },
    { command: "audit", flags: ["--sitemap", "--urls", "--url", "--json", "--fail-on", "--quiet"] },
  ];

  async function run(argv: string[]): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => ((out += String(chunk)), true));
    const error = vi.spyOn(console, "error").mockImplementation((message) => void (err += `${message}\n`));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => ((err += String(chunk)), true));

    try {
      return { code: await runCli(argv), out, err };
    } finally {
      write.mockRestore();
      error.mockRestore();
      stderr.mockRestore();
    }
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const { command, flags } of cases) {
    it(`${command} --help and -h print usage and exit 0 before validation`, async () => {
      const long = await run([command, "--help"]);
      const short = await run([command, "-h"]);

      expect(long.code).toBe(0);
      expect(long.err).toBe("");
      expect(long.out).toContain(`  ${command} `);

      for (const flag of flags) {
        expect(long.out).toContain(flag);
      }

      expect(short).toEqual(long);
    });
  }

  it("top-level help is built from the same per-command usage", async () => {
    const top = await run([]);

    expect(top.code).toBe(0);

    for (const command of COMMANDS) {
      expect(top.out).toContain(commandHelp(command).split("Usage:\n")[1]?.trimEnd());
    }

    expect((await run(["--help"])).out).toBe(top.out);
  });

  it("still exits 2 on a genuine usage error", async () => {
    const result = await run(["audit"]);

    expect(result.code).toBe(2);
    expect(result.out).toBe("");
    expect(result.err).toContain("Pass exactly one of --sitemap");
  });
});
