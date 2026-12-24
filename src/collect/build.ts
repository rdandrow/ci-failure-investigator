// Builds an evidence bundle from a saved run: a folder holding what was downloaded from
// one failed GitHub Actions run.
//
//   run.json   `gh run view <id> --json createdAt,databaseId,event,headBranch,headSha,jobs,url`
//   failed.log `gh run view <id> --log-failed` (optional)
//   pr.json    { number, title, body } as they were when the run started (optional;
//              src/collect/github.ts writes it)
//   **/index.html with data/ beside it: the Playwright HTML report artifact
//
// The source and the diff come from a local clone of the repo, read with git and never
// written to.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BUNDLE_FILES, BUNDLE_VERSION, type Manifest, type PullRequest } from "../bundle/bundle.ts";
import { readHtmlReport, ReportError } from "./htmlReport.ts";

export class BuildError extends Error {}

export interface BuildOptions {
  /** The saved run's folder. */
  savedRun: string;
  /** Where to write the bundle. Must not exist yet, or be empty. */
  out: string;
  /** A local clone that has the failing commit. Without it the bundle has no source. */
  clone?: string;
  /**
   * Whether screenshots from this repo may be sent to the model: a yes or no, or a
   * function of the repo's name (known only once the run is read). Off unless turned on.
   */
  images?: boolean | ((repo: string) => boolean);
}

export interface BuildResult {
  manifest: Manifest;
  failedTests: number;
  attachments: number;
  /** What the bundle lacks, in words, so a thin bundle is never mistaken for a full one. */
  missing: string[];
}

const SHA = /^[0-9a-f]{40}$/;
/** Where Playwright 1.65.1 cuts the diff it records (seen in a real report: exactly this long). */
const REPORT_DIFF_LIMIT = 100_000;

/** The folder of the Playwright report: the first index.html found that embeds report data. */
export function findReport(dir: string, depth = 4): string | undefined {
  const index = join(dir, "index.html");
  if (existsSync(index) && readFileSync(index, "utf8").includes("playwrightReportBase64")) return dir;
  if (depth === 0) return undefined;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    // The report's own trace viewer has an index.html too, with no data in it.
    if (!entry.isDirectory() || entry.name === "trace" || entry.name === "node_modules") continue;
    const found = findReport(join(dir, entry.name), depth - 1);
    if (found) return found;
  }
  return undefined;
}

function git(clone: string, args: string[], maxBuffer = 64 * 1024 * 1024): Buffer {
  try {
    return execFileSync("git", ["-C", clone, ...args], { maxBuffer, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const detail = e instanceof Error && "stderr" in e ? String(e.stderr).trim() : String(e);
    throw new BuildError(`git ${args[0]} failed in ${clone}: ${detail}`);
  }
}

export function buildBundle(options: BuildOptions): BuildResult {
  const { savedRun, out, clone } = options;
  if (existsSync(out) && readdirSync(out).length > 0) throw new BuildError(`${out} exists and isn't empty`);
  const missing: string[] = [];

  let run: Record<string, unknown>;
  try {
    run = JSON.parse(readFileSync(join(savedRun, "run.json"), "utf8")) as Record<string, unknown>;
  } catch {
    throw new BuildError(`${savedRun} has no readable run.json`);
  }
  const reportDir = findReport(savedRun);
  if (!reportDir) throw new BuildError(`${savedRun} has no Playwright HTML report`);
  let html;
  try {
    html = readHtmlReport(join(reportDir, "index.html"));
  } catch (e) {
    if (e instanceof ReportError) throw new BuildError(e.message);
    throw e;
  }

  const runUrl = typeof run.url === "string" ? run.url : html.ci.runUrl;
  const repo = /github\.com\/([^/]+\/[^/]+)\/actions\//.exec(runUrl ?? "")?.[1] ?? basename(savedRun);
  const commit = typeof run.headSha === "string" && SHA.test(run.headSha) ? run.headSha : undefined;
  const baseCommit = html.ci.baseCommit && SHA.test(html.ci.baseCommit) ? html.ci.baseCommit : undefined;

  const manifest: Manifest = { version: BUNDLE_VERSION, repo, images: typeof options.images === "function" ? options.images(repo) : options.images === true };
  if (run.databaseId !== undefined) manifest.runId = String(run.databaseId);
  if (runUrl) manifest.runUrl = runUrl;
  if (typeof run.createdAt === "string") manifest.runStartedAt = run.createdAt;
  if (commit) manifest.commit = commit;
  if (baseCommit) manifest.baseCommit = baseCommit;

  mkdirSync(join(out, BUNDLE_FILES.attachments), { recursive: true });

  // Attachments: only files the report names, and only names of the form data/<hash>.<ext>.
  let attachments = 0;
  for (const file of html.attachmentFiles) {
    const from = join(reportDir, file);
    if (!existsSync(from)) {
      missing.push(`attachment ${file} (named in the report, not in the artifact)`);
      continue;
    }
    copyFileSync(from, join(out, BUNDLE_FILES.attachments, basename(file)));
    attachments++;
  }
  for (const test of html.report.tests) {
    for (const attempt of test.attempts) {
      for (const a of attempt.attachments) {
        if (a.file && !existsSync(join(out, a.file))) delete a.file;
      }
    }
  }
  writeFileSync(join(out, BUNDLE_FILES.report), `${JSON.stringify(html.report, null, 1)}\n`);

  const log = join(savedRun, "failed.log");
  if (existsSync(log)) copyFileSync(log, join(out, BUNDLE_FILES.log));
  else missing.push("job log (no failed.log)");

  // The PR text: only a pr.json made for the time of the run. The report's own title is
  // from that time too, so it stands in when there's no pr.json; the description doesn't.
  const prFile = join(savedRun, "pr.json");
  let pr: PullRequest | undefined;
  if (existsSync(prFile)) {
    const saved = JSON.parse(readFileSync(prFile, "utf8")) as Record<string, unknown>;
    pr = { title: String(saved.title ?? html.ci.prTitle ?? ""), body: String(saved.body ?? "") };
    if (typeof saved.number === "number") pr.number = saved.number;
  } else if (html.ci.prTitle) {
    pr = { title: html.ci.prTitle, body: "" };
    if (html.ci.prNumber) pr.number = html.ci.prNumber;
    missing.push("PR description (no pr.json; the title is the report's)");
  } else {
    missing.push("PR title and description (no pr.json)");
  }
  if (pr) writeFileSync(join(out, BUNDLE_FILES.pr), `${JSON.stringify(pr, null, 1)}\n`);

  // The diff: what the PR changed since it left its base, from the clone. Without a clone,
  // the one Playwright recorded on the runner, which it cuts at 100,000 characters.
  let diff: string | undefined;
  if (clone && commit && baseCommit) {
    diff = git(clone, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", `${baseCommit}...${commit}`]).toString("utf8");
  } else if (html.gitDiff) {
    diff = html.gitDiff;
    if (diff.length >= REPORT_DIFF_LIMIT) missing.push(`the end of the diff (the report's own stops at ${REPORT_DIFF_LIMIT} characters, and there's no clone)`);
  }
  if (diff !== undefined) writeFileSync(join(out, BUNDLE_FILES.diff), diff);
  else missing.push("diff (the report has none, and there's no clone, commit or base commit to make one from)");

  // The source at the failing commit. `git archive` writes tracked files only: no .git.
  if (clone && commit) {
    const sourceDir = join(out, BUNDLE_FILES.source);
    mkdirSync(sourceDir);
    const tar = git(clone, ["archive", "--format=tar", commit], 1024 * 1024 * 1024);
    execFileSync("tar", ["-x", "-f", "-", "-C", sourceDir], { input: tar, stdio: ["pipe", "ignore", "pipe"] });
  } else {
    missing.push(clone ? "source (run.json has no head commit)" : "source (no clone given)");
  }

  writeFileSync(join(out, BUNDLE_FILES.manifest), `${JSON.stringify(manifest, null, 1)}\n`);
  return { manifest, failedTests: html.report.tests.length, attachments, missing };
}
