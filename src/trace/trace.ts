// Reads a saved Playwright trace with Playwright's own `trace` command, so there's no
// trace parser to write or keep up to date. The command's text output could change
// between versions: playwright-core is pinned to PLAYWRIGHT_VERSION in package.json, and
// a test fails if the two drift apart.
//
// `trace open` unpacks the archive into `.playwright-cli/` under the current directory,
// and the other subcommands read it from there. So each trace gets a work directory of
// its own, outside the bundle, and every command runs with that as its current directory.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export const PLAYWRIGHT_VERSION = "1.65.1";

export class TraceError extends Error {}

/** The subcommands in use, each with the only flags it may be given. */
const VIEWS = {
  actions: ["--errors-only"],
  console: ["--errors-only", "--warnings"],
  requests: ["--failed"],
  errors: [],
} as const;
export type TraceView = keyof typeof VIEWS;

export interface TraceOptions {
  /** A directory this tool may write to. Never inside a bundle. */
  workDir: string;
  /** Playwright's cli.js. Tests pass a stand-in. */
  cli?: string;
}

export function playwrightCli(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("playwright-core/package.json")), "cli.js");
}

const cache = new Map<string, string>();

function run(cli: string, cwd: string, args: string[]): string {
  try {
    return execFileSync(process.execPath, [cli, "trace", ...args], {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    });
  } catch (e) {
    const stderr = e instanceof Error && "stderr" in e ? String(e.stderr).trim() : "";
    throw new TraceError(`playwright trace ${args[0]} failed: ${stderr.split("\n")[0] || (e instanceof Error ? e.message : String(e))}`);
  }
}

/**
 * The text `playwright trace <view>` prints for a trace file. The trace is unpacked once
 * and each answer is kept, so asking again costs nothing and gives the same text.
 */
export function traceText(traceFile: string, view: TraceView, flags: readonly string[], options: TraceOptions): string {
  const allowed: readonly string[] = VIEWS[view];
  if (allowed === undefined) throw new TraceError(`unknown trace view: ${String(view)}`);
  for (const flag of flags) {
    if (!allowed.includes(flag)) throw new TraceError(`trace ${view} doesn't take ${JSON.stringify(flag)}`);
  }
  const cli = options.cli ?? playwrightCli();
  const real = realpathSync(traceFile);
  const cwd = join(options.workDir, createHash("sha256").update(real).digest("hex").slice(0, 16));
  const key = [cli, cwd, view, ...flags].join("\0");
  const kept = cache.get(key);
  if (kept !== undefined) return kept;

  // The marker is written only after `open` succeeds. Playwright makes its own folder
  // before it unpacks, so that folder existing doesn't mean the trace is all there.
  const opened = join(cwd, "opened");
  if (!existsSync(opened)) {
    rmSync(cwd, { recursive: true, force: true });
    mkdirSync(cwd, { recursive: true });
    run(cli, cwd, ["open", real]);
    writeFileSync(opened, "");
  }
  const text = run(cli, cwd, [view, ...flags]);
  cache.set(key, text);
  return text;
}
