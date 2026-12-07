import { fixFor } from "./checks.js";
import type { AuditReport, FailOn, Finding, FixFirstEntry, PageResult } from "./types.js";

const FIX_FIRST_SHOWN = 5;

export interface BuildReportInput {
  source: AuditReport["source"];
  failOn: FailOn;
  pages: PageResult[];
  now?: Date;
}

export interface FormatOptions {
  color: boolean;
  quiet: boolean;
}

export function buildReport(input: BuildReportInput): AuditReport {
  const findings = input.pages.flatMap((page) => page.findings);

  return {
    tool: "og-route-kit",
    schemaVersion: 1,
    generatedAt: (input.now ?? new Date()).toISOString(),
    source: input.source,
    failOn: input.failOn,
    summary: {
      pages: input.pages.length,
      pagesWithFindings: input.pages.filter((page) => page.findings.length > 0).length,
      errors: findings.filter((finding) => finding.level === "error").length,
      warnings: findings.filter((finding) => finding.level === "warn").length,
    },
    fixFirst: buildFixFirst(findings),
    pages: input.pages,
  };
}

export const REDACTED = "REDACTED";

/** Replaces every query value in a piece of text with a placeholder and keeps the keys. Signed URLs carry credentials there. */
export function redactQueries(text: string): string {
  return text.replace(/\?[^\s"'()<>#]*/g, (query) =>
    `?${query
      .slice(1)
      .split("&")
      .map((pair) => (pair.includes("=") ? `${pair.slice(0, pair.indexOf("="))}=${REDACTED}` : pair))
      .join("&")}`,
  );
}

/** A copy of the report that is safe to write to disk or upload: query values are removed from every URL and message. */
export function redactReport(report: AuditReport): AuditReport {
  return JSON.parse(JSON.stringify(report), (_key, value: unknown) => (typeof value === "string" ? redactQueries(value) : value)) as AuditReport;
}

/** Findings grouped by check and level, errors first, then by how many pages each one hits. */
export function buildFixFirst(findings: Finding[]): FixFirstEntry[] {
  const groups = new Map<string, FixFirstEntry>();

  for (const finding of findings) {
    const key = `${finding.level}:${finding.id}`;
    const hits = 1 + (finding.pages?.length ?? 0);
    const existing = groups.get(key);

    if (existing) {
      existing.pages += hits;
    } else {
      groups.set(key, { id: finding.id, level: finding.level, pages: hits, fix: fixFor(finding.id) });
    }
  }

  return [...groups.values()].sort(
    (a, b) => levelRank(a.level) - levelRank(b.level) || b.pages - a.pages || a.id.localeCompare(b.id),
  );
}

/** 0 when clean, 1 when a finding reaches the --fail-on level. Usage and network failures are 2, set by the caller. */
export function exitCodeFor(report: AuditReport): 0 | 1 {
  const { errors, warnings } = report.summary;

  if (report.failOn === "never") {
    return 0;
  }

  return errors > 0 || (report.failOn === "warn" && warnings > 0) ? 1 : 0;
}

export function summaryLine(report: AuditReport): string {
  const { pages, errors, warnings } = report.summary;

  return [plural(pages, "page"), plural(errors, "error"), plural(warnings, "warning")].join(" · ");
}

export function formatReport(report: AuditReport, options: FormatOptions): string {
  const paint = painter(options.color);
  const lines: string[] = [];

  if (!options.quiet) {
    for (const page of report.pages.filter((candidate) => candidate.findings.length > 0)) {
      lines.push(paint.bold(page.url));

      for (const finding of page.findings) {
        const level = finding.level === "error" ? paint.red("error") : paint.yellow("warn ");
        lines.push(`  ${level}  ${paint.dim(finding.id.padEnd(22))}  ${finding.message}`);

        for (const other of finding.pages?.slice(0, 3) ?? []) {
          lines.push(`${" ".repeat(34)}${paint.dim(`also ${other}`)}`);
        }
      }

      lines.push("");
    }

    const clean = report.summary.pages - report.summary.pagesWithFindings;

    if (clean > 0) {
      lines.push(`${plural(clean, "page")} with no findings`, "");
    }
  }

  const { errors, warnings } = report.summary;
  const summary = summaryLine(report);
  lines.push(errors > 0 ? paint.red(summary) : warnings > 0 ? paint.yellow(summary) : paint.green(summary));

  if (report.fixFirst.length > 0) {
    lines.push("", paint.bold("What to fix first"));

    report.fixFirst.slice(0, FIX_FIRST_SHOWN).forEach((entry, index) => {
      const level = entry.level === "error" ? paint.red("error") : paint.yellow("warn ");
      lines.push(`  ${index + 1}. ${level}  ${entry.id} on ${plural(entry.pages, "page")}: ${entry.fix}`);
    });

    if (report.fixFirst.length > FIX_FIRST_SHOWN) {
      lines.push(`  …and ${report.fixFirst.length - FIX_FIRST_SHOWN} more`);
    }
  }

  return `${lines.join("\n")}\n`;
}

function levelRank(level: string): number {
  return level === "error" ? 0 : 1;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function painter(enabled: boolean) {
  const wrap = (open: number, close: number) => (text: string) => (enabled ? `\u001b[${open}m${text}\u001b[${close}m` : text);

  return { bold: wrap(1, 22), dim: wrap(2, 22), red: wrap(31, 39), yellow: wrap(33, 39), green: wrap(32, 39) };
}
