export const COMMANDS = ["export", "check", "preview", "audit"] as const;

export type CommandName = (typeof COMMANDS)[number];

/** One entry per subcommand. The top-level help and `<command> --help` both print these. */
const USAGE: Record<CommandName, string> = {
  export: `  export --url <url> --out <path> [--max-bytes <n>] [--timeout <ms>]
                                        Fetch a PNG route and write it to disk`,
  check: `  check --url <url> [--max-bytes <n>] [--timeout <ms>]
                                        Verify a PNG route is healthy`,
  preview: `  preview [--origin <url>] [--route <path>]
                                        Print local preview URLs`,
  audit: `  audit (--sitemap <url|path> | --urls <file|-> | --url <page-url>)
        [--concurrency <n>] [--timeout <ms>] [--max-bytes <n>] [--limit <n>]
        [--only <check,check>] [--json [path|-]] [--fail-on <error|warn|never>] [--quiet]
                                        Audit og:image tags and the images they point at.
                                        Exit 0 clean, 1 findings, 2 usage or network failure`,
};

export function isCommandName(value: string | undefined): value is CommandName {
  return COMMANDS.includes(value as CommandName);
}

export function topLevelHelp(): string {
  return `og-route-kit

Commands:
${COMMANDS.map((command) => USAGE[command]).join("\n")}
`;
}

export function commandHelp(command: CommandName): string {
  return `og-route-kit

Usage:
${USAGE[command]}
`;
}

/** True when `-h` or `--help` appears among the arguments after the subcommand. */
export function wantsHelp(rest: readonly string[]): boolean {
  return rest.some((token) => token === "-h" || token === "--help");
}
