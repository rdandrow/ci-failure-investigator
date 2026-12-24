// An evidence bundle: a folder holding everything known about one failed run at the time
// it failed. The agent's tools read only from here, so a real run and an eval case are
// investigated the same way and a case can be replayed exactly.
//
//   bundle.json    the manifest below
//   report.json    the failed tests (src/bundle/report.ts)
//   attachments/   traces, page snapshots and screenshots the report names
//   job.log        the failed CI job's log, if there was one
//   pr.json        the PR's number, title and description as they were when the run started
//   diff.patch     the PR's changes
//   source/        the repo at the failing commit, without .git
//
// It never holds a label, a fix, or anything written after the failure (CLAUDE.md rule 4).
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { REPORT_VERSION, type Report } from "./report.ts";

/** Bumped when the layout above or a manifest field changes meaning. */
export const BUNDLE_VERSION = 1;

export interface Manifest {
  version: typeof BUNDLE_VERSION;
  /** `owner/name` on GitHub, or a name for a local folder. */
  repo: string;
  runId?: string;
  runUrl?: string;
  /** When the run started. Nothing in the bundle is newer. */
  runStartedAt?: string;
  /** The commit in `source/`: the PR's head. */
  commit?: string;
  baseCommit?: string;
  /** Whether screenshots from this repo may be sent to the model (plan decision 3). */
  images: boolean;
  /**
   * Set when CI tested the PR merged into a base branch that had moved on since the PR
   * left it: `source/` and the diff are the PR's own, so they may lack a change on the
   * base that the tested code had.
   */
  baseMoved?: boolean;
}

export interface PullRequest {
  number?: number;
  title: string;
  body: string;
}

export class BundleError extends Error {}
/** A path that leaves the bundle, or names nothing in it. */
export class BundlePathError extends BundleError {}

export const BUNDLE_FILES = {
  manifest: "bundle.json",
  report: "report.json",
  log: "job.log",
  pr: "pr.json",
  diff: "diff.patch",
  source: "source",
  attachments: "attachments",
} as const;

/**
 * The real path of `relative` under `root`, or a BundlePathError. Refuses absolute paths,
 * `..` that climbs out, and a symlink (anywhere along the way) that points outside: the
 * check is on where the path really leads, not on how it's spelled.
 */
export function resolveInside(root: string, relative: string): string {
  if (relative.includes("\0") || isAbsolute(relative) || /^[A-Za-z]:/.test(relative)) {
    throw new BundlePathError(`not a path inside the bundle: ${JSON.stringify(relative)}`);
  }
  const realRoot = realpathSync(root);
  let real: string;
  try {
    real = realpathSync(resolve(realRoot, relative));
  } catch {
    throw new BundlePathError(`no such file: ${relative}`);
  }
  if (real !== realRoot && !real.startsWith(realRoot + sep)) {
    throw new BundlePathError(`not a path inside the bundle: ${JSON.stringify(relative)}`);
  }
  return real;
}

export interface Bundle {
  root: string;
  manifest: Manifest;
  report: Report;
  /** Absent when the run had no PR. */
  pr?: PullRequest;
  /** The real path of a file in the bundle. Throws BundlePathError. */
  path(relative: string): string;
  has(relative: string): boolean;
}

function readJson(root: string, name: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(resolveInside(root, name), "utf8"));
  } catch (e) {
    if (e instanceof BundlePathError) throw new BundleError(`not an evidence bundle: ${root} has no ${name}`);
    throw new BundleError(`${name} isn't valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new BundleError(`${name} isn't a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

export function openBundle(root: string): Bundle {
  if (!existsSync(root)) throw new BundleError(`no such folder: ${root}`);
  const manifest = readJson(root, BUNDLE_FILES.manifest);
  if (manifest.version !== BUNDLE_VERSION) {
    throw new BundleError(`bundle version ${JSON.stringify(manifest.version)} isn't supported (this build reads ${BUNDLE_VERSION})`);
  }
  const report = readJson(root, BUNDLE_FILES.report);
  if (report.version !== REPORT_VERSION || !Array.isArray(report.tests)) {
    throw new BundleError(`report version ${JSON.stringify(report.version)} isn't supported (this build reads ${REPORT_VERSION})`);
  }
  const bundle: Bundle = {
    root,
    // Screenshots are on only for a real `true`: a hand-edited "false" must not turn them on.
    manifest: { ...(manifest as unknown as Manifest), images: manifest.images === true },
    report: report as unknown as Report,
    path: (relative) => resolveInside(root, relative),
    has: (relative) => {
      try {
        resolveInside(root, relative);
        return true;
      } catch {
        return false;
      }
    },
  };
  if (existsSync(join(root, BUNDLE_FILES.pr))) {
    const pr = readJson(root, BUNDLE_FILES.pr);
    bundle.pr = { title: String(pr.title ?? ""), body: String(pr.body ?? "") };
    if (typeof pr.number === "number") bundle.pr.number = pr.number;
  }
  return bundle;
}
