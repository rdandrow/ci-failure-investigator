#!/usr/bin/env node
// The `cfi` command. It has no subcommands yet: docs/PLAN.md lists the build steps.
import { readFileSync } from "node:fs";

/** The command's name, as package.json's `bin` installs it. */
export const COMMAND = "cfi";

const USAGE = `Usage: ${COMMAND} [--help] [--version]

Diagnoses a failed Playwright run: a cause with quoted evidence, or "unknown"
with what was missing.

Nothing is built yet, so there are no commands. The plan is in docs/PLAN.md.

Options:
  --help, -h     Show this help
  --version, -v  Show the version
`;

/** Runs the command and returns its exit code: 0 done, 2 bad usage. */
export function main(argv: readonly string[]): number {
  const [first] = argv;
  if (first === undefined || first === "--help" || first === "-h") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (first === "--version" || first === "-v") {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }
  process.stderr.write(`${COMMAND}: unknown command: ${first}\nRun '${COMMAND} --help' for usage.\n`);
  return 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
