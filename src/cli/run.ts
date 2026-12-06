import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { DEFAULT_MAX_BYTES, DEFAULT_TIMEOUT_MS, fetchPng } from "./fetch-png.js";
import { buildPreviewUrls, optionalPositiveInteger, parseFlags, requireString } from "./args.js";
import type { Flags } from "./args.js";
import { runAuditCommand } from "./audit.js";
import { commandHelp, isCommandName, topLevelHelp, wantsHelp } from "./usage.js";

/** Runs the CLI for `args` (argv without node and script) and returns the exit code. */
export async function runCli(args: string[]): Promise<number> {
  const command = args[0];
  const rest = args.slice(1);

  if (isCommandName(command) && wantsHelp(rest)) {
    process.stdout.write(commandHelp(command));
    return 0;
  }

  const flags = parseFlags(rest);

  try {
    if (command === "export") {
      await exportImage(flags);
    } else if (command === "check") {
      await checkImage(flags);
    } else if (command === "preview") {
      preview(flags);
    } else if (command === "audit") {
      return await runAuditCommand(flags);
    } else {
      process.stdout.write(topLevelHelp());
    }

    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function exportImage(flags: Flags): Promise<void> {
  const url = requireString(flags, "url");
  const out = requireString(flags, "out");
  const maxBytes = optionalPositiveInteger(flags, "max-bytes", DEFAULT_MAX_BYTES);
  const timeoutMs = optionalPositiveInteger(flags, "timeout", DEFAULT_TIMEOUT_MS);

  let bytes: Uint8Array;

  try {
    bytes = await fetchPng(url, { maxBytes, timeoutMs });
  } catch (error) {
    throw new Error(`Export failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, bytes);
  console.log(`Wrote ${bytes.byteLength} bytes to ${out}`);
}

async function checkImage(flags: Flags): Promise<void> {
  const url = requireString(flags, "url");
  const maxBytes = optionalPositiveInteger(flags, "max-bytes", DEFAULT_MAX_BYTES);
  const timeoutMs = optionalPositiveInteger(flags, "timeout", DEFAULT_TIMEOUT_MS);

  let bytes: Uint8Array;

  try {
    bytes = await fetchPng(url, { maxBytes, timeoutMs });
  } catch (error) {
    throw new Error(`Check failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  console.log(`OK 200 image/png ${bytes.byteLength} bytes`);
}

function preview(flags: Flags): void {
  for (const line of buildPreviewUrls(flags)) {
    console.log(line);
  }
}
