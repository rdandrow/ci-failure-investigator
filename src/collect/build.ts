// Builds an evidence bundle from a saved run: a folder holding what was downloaded from
// one failed GitHub Actions run.
//
//   run.json   `gh run view <id> --json createdAt,databaseId,event,headBranch,headSha,jobs,url`
//   failed.log `gh run view <id> --log-failed` (optional)
//   pr.json    { number, title, body } as they were when the run started (optional)
//   merge.json { commit, parents } of the commit CI tested, which for a PR is a merge of
//              its head into the base branch (optional). `cfi fetch-pr` writes both
//   **/index.html with data/ beside it: the Playwright HTML report artifact
//
// The source and the diff come from a local clone of the repo, read with git and never
// written to.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, posix } from "node:path";
import { BUNDLE_FILES, BUNDLE_VERSION, type Manifest, type PullRequest } from "../bundle/bundle.ts";
import type { Step } from "../bundle/report.ts";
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

/** Every Playwright report under a folder: each folder whose index.html embeds report data. */
export function findReports(dir: string, depth = 4): string[] {
  const index = join(dir, "index.html");
  if (existsSync(index) && readFileSync(index, "utf8").includes("playwrightReportBase64")) return [dir];
  if (depth === 0) return [];
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    // The report's own trace viewer has an index.html too, with no data in it.
    .filter((entry) => entry.isDirectory() && entry.name !== "trace" && entry.name !== "node_modules")
    .flatMap((entry) => findReports(join(dir, entry.name), depth - 1));
}

/** The first of them, for a caller that only needs what any of the run's reports says. */
export function findReport(dir: string): string | undefined {
  return findReports(dir)[0];
}

// The builder's own git settings must not change a bundle: with `diff.noprefix`, say, the
// diff loses the a/ and b/ that get_diff splits it on, and with `diff.submodule=log` a
// submodule's change has no `diff --git` line at all. The settings that shape a diff's
// text or the archived files are given here, which wins over any config file. The rest
// of the user's config is left alone: a clone may need its `safe.directory` or
// credentials to be read at all.
const PINNED = ["-c", "core.quotePath=true", "-c", "core.autocrlf=false", "-c", "diff.suppressBlankEmpty=false"];
const DIFF_ARGS = [
  ...PINNED, "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false",
  "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/",
  "--unified=3", "--inter-hunk-context=0", "--diff-algorithm=myers", "--indent-heuristic",
  "--find-renames", "--submodule=short", "-O/dev/null",
];

function git(clone: string, args: string[], maxBuffer = 64 * 1024 * 1024): Buffer {
  try {
    return execFileSync("git", ["-C", clone, ...args], { maxBuffer, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const detail = e instanceof Error && "stderr" in e ? String(e.stderr).trim() : String(e);
    throw new BuildError(`git ${args.find((a) => !a.startsWith("-") && !a.includes("=")) ?? args[0]} failed in ${clone}: ${detail}`);
  }
}

function readJsonObject(file: string, what: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Falls through to the one message below.
  }
  throw new BuildError(`${what} isn't a readable JSON object: ${file}`);
}

/**
 * Where Playwright's test directory is in the repo, as a prefix for the report's file
 * names ("tests/e2e/"), or undefined if the tracked files don't settle it: the one
 * folder that has every failed test's spec file.
 */
export function findTestDir(tracked: ReadonlySet<string>, specFiles: readonly string[]): string | undefined {
  const [first, ...rest] = specFiles;
  if (first === undefined) return undefined;
  const dirs = [...tracked]
    .filter((path) => path === first || path.endsWith(`/${first}`))
    .map((path) => path.slice(0, path.length - first.length))
    .filter((dir) => rest.every((file) => tracked.has(posix.normalize(dir + file))));
  return dirs.length === 1 ? dirs[0] : undefined;
}

/** A report's file name as a path from the repo's root, or unchanged if it leaves the repo. */
function fromRoot(testDir: string, file: string): string {
  const path = posix.normalize(testDir + file);
  return path.startsWith("../") || path === ".." ? file : path;
}

function relocate(steps: Step[], testDir: string): void {
  for (const step of steps) {
    const at = /^(.*):(\d+):(\d+)$/.exec(step.location ?? "");
    if (at) step.location = `${fromRoot(testDir, at[1]!)}:${at[2]}:${at[3]}`;
    relocate(step.steps, testDir);
  }
}

export function buildBundle(options: BuildOptions): BuildResult {
  const { out } = options;
  const existed = existsSync(out);
  if (existed && readdirSync(out).length > 0) throw new BuildError(`${out} exists and isn't empty`);
  try {
    return writeBundle(options);
  } catch (e) {
    // Half a bundle would block the next try. The folder was empty or absent, so all that's
    // in it is this build's.
    if (!existed) rmSync(out, { recursive: true, force: true });
    else for (const name of readdirSync(out)) rmSync(join(out, name), { recursive: true, force: true });
    throw e;
  }
}

function writeBundle(options: BuildOptions): BuildResult {
  const { savedRun, out, clone } = options;
  const missing: string[] = [];

  if (!existsSync(join(savedRun, "run.json"))) throw new BuildError(`${savedRun} has no run.json: it isn't a saved run`);
  const run = readJsonObject(join(savedRun, "run.json"), "run.json");
  const reports = findReports(savedRun);
  const [reportDir] = reports;
  if (!reportDir) throw new BuildError(`${savedRun} has no Playwright HTML report`);
  if (reports.length > 1) {
    // A sharded run: the failures may be in any of them, and reading only the first
    // would make a bundle that looks whole and isn't.
    throw new BuildError(`${savedRun} has ${reports.length} Playwright reports, and a bundle is built from one: merge them first (npx playwright merge-reports), or keep one in the folder. Found: ${reports.join(", ")}`);
  }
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

  // The base the PR was tested against. CI runs a PR as a merge of its head into the base
  // branch, and that merge commit's other parent is the base as it really was. The base
  // the report records is GitHub's note of where the PR started, which GitHub's docs say
  // doesn't follow the branch: it stands in only when the merge wasn't saved.
  let baseCommit = html.ci.baseCommit && SHA.test(html.ci.baseCommit) ? html.ci.baseCommit : undefined;
  let mergeKnown = false;
  let baseUnreadable = false;
  const mergeFile = join(savedRun, "merge.json");
  if (existsSync(mergeFile)) {
    const parents = readJsonObject(mergeFile, "merge.json").parents;
    const shas = Array.isArray(parents) ? parents.filter((p): p is string => typeof p === "string" && SHA.test(p)) : [];
    if (commit && shas.length === 2 && shas.includes(commit)) {
      const tested = shas.find((p) => p !== commit);
      // A base that moved isn't reachable from the PR's head, so a clone can lack it.
      // Then the diff is from where the report says the PR started, and that's said.
      if (tested && clone && tested !== baseCommit && spawnSync("git", ["-C", clone, "cat-file", "-e", `${tested}^{commit}`]).status !== 0) {
        missing.push(`the base branch's newer changes (the PR was tested merged into ${tested.slice(0, 12)}, which the clone doesn't have; fetch the base branch and build again)`);
        baseUnreadable = true;
      } else {
        baseCommit = tested ?? baseCommit;
      }
      mergeKnown = true;
    } else if (commit && shas.length === 1 && html.ci.commit === commit) {
      mergeKnown = true; // CI checked out the PR's head itself: there was no merge to miss
    }
  }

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

  const log = join(savedRun, "failed.log");
  if (existsSync(log)) copyFileSync(log, join(out, BUNDLE_FILES.log));
  else missing.push("job log (no failed.log)");

  // The PR text: only a pr.json made for the time of the run. The report's own title is
  // from that time too, so it stands in when there's no pr.json; the description doesn't.
  const prFile = join(savedRun, "pr.json");
  let pr: PullRequest | undefined;
  if (existsSync(prFile)) {
    const saved = readJsonObject(prFile, "pr.json");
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
    diff = git(clone, [...DIFF_ARGS, `${baseCommit}...${commit}`]).toString("utf8");
    // If the base had moved on since the PR left it, the tested code had changes that
    // neither this diff nor source/ shows.
    const ancestor = spawnSync("git", ["-C", clone, "merge-base", "--is-ancestor", baseCommit, commit]);
    if (baseUnreadable) {
      manifest.baseMoved = true;
    } else if (ancestor.status === 1) {
      manifest.baseMoved = true;
      missing.push("the base branch's newer changes (the PR was tested merged into a base that had moved on; the source and the diff are the PR's own)");
    } else if (ancestor.status !== 0) {
      throw new BuildError(`git merge-base failed in ${clone}: ${String(ancestor.stderr).trim()}`);
    } else if (!mergeKnown) {
      missing.push("whether the base branch had moved on (no merge.json for the commit CI tested; `cfi fetch-pr` saves it)");
    }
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
    const tar = git(clone, [...PINNED, "archive", "--format=tar", commit], 1024 * 1024 * 1024);
    try {
      execFileSync("tar", ["-x", "-f", "-", "-C", sourceDir], { input: tar, stdio: ["pipe", "ignore", "pipe"] });
    } catch (e) {
      throw new BuildError(`couldn't unpack the source into ${sourceDir}: ${e instanceof Error && "stderr" in e ? String(e.stderr).trim() : String(e)}`);
    }
    // `git archive` leaves out what the repo marks `export-ignore`, which can be the tests.
    const tracked = new Set(git(clone, ["ls-tree", "-r", "-z", "--name-only", commit]).toString("utf8").split("\0").filter((p) => p !== ""));
    const left = [...tracked].filter((path) => !lstatSync(join(sourceDir, path), { throwIfNoEntry: false }));
    if (left.length > 0) missing.push(`${left.length} source file(s) the repo's export rules leave out of an archive, such as ${left[0]}`);

    // The report names files from Playwright's test directory. With the source at hand,
    // name them from the repo's root instead, as read_file takes them.
    const testDir = findTestDir(tracked, [...new Set(html.report.tests.map((t) => t.file))]);
    if (testDir !== undefined) {
      for (const test of html.report.tests) {
        test.file = fromRoot(testDir, test.file);
        for (const attempt of test.attempts) relocate(attempt.steps, testDir);
      }
    } else if (html.report.tests.length > 0) {
      missing.push("where the spec files are in the source (file names in the report stay relative to Playwright's test directory)");
    }
  } else {
    missing.push(clone ? "source (run.json has no head commit)" : "source (no clone given)");
  }
  writeFileSync(join(out, BUNDLE_FILES.report), `${JSON.stringify(html.report, null, 1)}\n`);

  writeFileSync(join(out, BUNDLE_FILES.manifest), `${JSON.stringify(manifest, null, 1)}\n`);
  return { manifest, failedTests: html.report.tests.length, attachments, missing };
}
