import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { CHECK_IDS } from "../audit/types.js";
import type { CheckId, FailOn } from "../audit/types.js";
import { readSitemapSource } from "../audit/fetch.js";
import { exitCodeFor, formatReport, redactReport } from "../audit/report.js";
import { runAudit } from "../audit/run.js";
import { collectSitemapUrls, sampleEvenly } from "../audit/sitemap.js";
import { DEFAULT_MAX_BYTES, DEFAULT_TIMEOUT_MS } from "./fetch-png.js";
import { optionalPositiveInteger } from "./args.js";
import type { Flags } from "./args.js";

export const DEFAULT_CONCURRENCY = 4;
export const MAX_CONCURRENCY = 8;

const FAIL_ON_VALUES: readonly FailOn[] = ["error", "warn", "never"];

export interface AuditIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  readStdin: () => Promise<string>;
  /** Colour is allowed. Never true when `--json` is set. */
  color: boolean;
}

export interface AuditFlags {
  source: { kind: "sitemap" | "urls" | "url"; value: string };
  /** Every `--url` given, in order. Empty for the other sources. */
  urls: string[];
  concurrency: number;
  timeoutMs: number;
  maxBytes: number;
  limit: number | undefined;
  only: Set<CheckId> | null;
  /** Undefined without `--json`, "-" for stdout, otherwise a file path. */
  json: string | undefined;
  failOn: FailOn;
  quiet: boolean;
  notes: string[];
}

/** Validates audit flags. Anything wrong throws, and `runAuditCommand` turns that into exit code 2. */
export function parseAuditFlags(flags: Flags): AuditFlags {
  const sources = (["sitemap", "urls", "url"] as const).filter((key) => flags[key] !== undefined);
  const kind = sources[0];

  if (sources.length !== 1 || !kind) {
    throw new Error("Pass exactly one of --sitemap <url|path>, --urls <file|-> or --url <page-url>");
  }

  const given = flags[kind];
  const urls = kind === "url" ? (Array.isArray(given) ? given : typeof given === "string" ? [given] : []) : [];
  const value = kind === "url" ? urls.join(", ") : given;

  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Flag --${kind} requires a value`);
  }

  const notes: string[] = [];
  const requested = optionalPositiveInteger(flags, "concurrency", DEFAULT_CONCURRENCY);

  if (requested > MAX_CONCURRENCY) {
    notes.push(`--concurrency ${requested} is above the cap; using ${MAX_CONCURRENCY}`);
  }

  const failOn = flags["fail-on"] ?? "error";

  if (!FAIL_ON_VALUES.includes(failOn as FailOn)) {
    throw new Error(`Flag --fail-on must be one of ${FAIL_ON_VALUES.join(", ")}`);
  }

  const json = flags.json;

  return {
    source: { kind, value },
    urls,
    concurrency: Math.min(requested, MAX_CONCURRENCY),
    timeoutMs: optionalPositiveInteger(flags, "timeout", DEFAULT_TIMEOUT_MS),
    maxBytes: optionalPositiveInteger(flags, "max-bytes", DEFAULT_MAX_BYTES),
    limit: flags.limit === undefined ? undefined : optionalPositiveInteger(flags, "limit", 1),
    only: parseOnly(flags.only),
    json: json === undefined ? undefined : typeof json === "string" ? json : "-",
    failOn: failOn as FailOn,
    quiet: flags.quiet !== undefined,
    notes,
  };
}

function parseOnly(value: Flags[string] | undefined): Set<CheckId> | null {
  if (value === undefined) {
    return null;
  }

  const ids = typeof value === "string" ? value.split(",").map((id) => id.trim()).filter(Boolean) : [];
  const unknown = ids.filter((id) => !(CHECK_IDS as readonly string[]).includes(id));

  if (ids.length === 0 || unknown.length > 0) {
    throw new Error(`Flag --only takes comma-separated check ids${unknown.length ? `; unknown: ${unknown.join(", ")}` : ""}. Known ids: ${CHECK_IDS.join(", ")}`);
  }

  return new Set(ids as CheckId[]);
}

/** Parses a `--urls` file: one page URL per line, blank lines and `#` comments ignored. */
export function parseUrlList(text: string): string[] {
  const urls: string[] = [];

  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();

    if (!line || line.startsWith("#")) {
      continue;
    }

    if (!/^https?:\/\//i.test(line) || !URL.canParse(line)) {
      throw new Error(`Line ${index + 1} of the URL list is not an http(s) URL: ${line}`);
    }

    urls.push(line);
  }

  return urls;
}

export async function runAuditCommand(flags: Flags, io: AuditIo = defaultIo(flags)): Promise<number> {
  try {
    const options = parseAuditFlags(flags);
    const network = { timeoutMs: options.timeoutMs, maxBytes: options.maxBytes };
    const notes = [...options.notes];
    const pages = await resolvePages(options, io, notes, network);

    for (const note of notes.slice(0, 5)) {
      io.stderr(`note: ${note}\n`);
    }

    if (notes.length > 5) {
      io.stderr(`note: …and ${notes.length - 5} more\n`);
    }

    if (!options.quiet) {
      io.stderr(`Auditing ${pages.length} page${pages.length === 1 ? "" : "s"} (concurrency ${options.concurrency})\n`);
    }

    const report = await runAudit({
      ...network,
      pages,
      source: options.source,
      failOn: options.failOn,
      concurrency: options.concurrency,
      only: options.only,
    });
    const table = formatReport(report, { color: io.color && options.json === undefined, quiet: options.quiet });

    if (options.json === undefined) {
      io.stdout(table);
    } else {
      io.stderr(table);
      const json = `${JSON.stringify(redactReport(report), null, 2)}\n`;

      if (options.json === "-") {
        io.stdout(json);
      } else {
        await mkdir(dirname(options.json), { recursive: true });
        await writeFile(options.json, json);
        io.stderr(`Wrote ${options.json}\n`);
      }
    }

    return exitCodeFor(report);
  } catch (error) {
    io.stderr(`Audit failed: ${error instanceof Error ? error.message : String(error)}\n`);

    return 2;
  }
}

async function resolvePages(
  options: AuditFlags,
  io: AuditIo,
  notes: string[],
  network: { timeoutMs: number; maxBytes: number },
): Promise<string[]> {
  const { kind, value } = options.source;
  let pages: string[];

  if (kind === "url") {
    pages = parseUrlList(options.urls.join("\n"));
  } else if (kind === "urls") {
    pages = parseUrlList(value === "-" ? await io.readStdin() : await readFile(value, "utf8"));
  } else {
    pages = await collectSitemapUrls(value, {
      readSource: (source) => readSitemapSource(source, network),
      onNote: (note) => notes.push(note),
    });
  }

  pages = [...new Set(pages)];

  if (options.limit !== undefined && pages.length > options.limit) {
    notes.push(`Sampling ${options.limit} of ${pages.length} pages, evenly spread across the list`);
    pages = sampleEvenly(pages, options.limit);
  }

  if (pages.length === 0) {
    throw new Error("No page URLs to audit");
  }

  return pages;
}

function defaultIo(flags: Flags): AuditIo {
  return {
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    readStdin: async () => {
      const chunks: Buffer[] = [];

      for await (const chunk of process.stdin) {
        chunks.push(Buffer.from(chunk));
      }

      return Buffer.concat(chunks).toString("utf8");
    },
    color: Boolean(process.stdout.isTTY) && flags.json === undefined && !process.env.NO_COLOR,
  };
}
