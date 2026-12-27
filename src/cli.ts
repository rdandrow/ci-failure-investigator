#!/usr/bin/env node
// The `cfi` command. So far it builds and inspects evidence bundles; nothing here calls a
// model. docs/PLAN.md lists the build steps.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool, TOOLS } from "./agent/tools.ts";
import { BundleError, openBundle } from "./bundle/bundle.ts";
import { buildBundle, BuildError, findReport } from "./collect/build.ts";
import { fetchCommitParents, fetchPullRequestAt, GitHubError } from "./collect/github.ts";
import { readHtmlReport, ReportError } from "./collect/htmlReport.ts";
import { groupFacts, runFacts } from "./rules/facts.ts";
import { groupFailures } from "./rules/group.ts";

/** The command's name, as package.json's `bin` installs it. */
export const COMMAND = "cfi";

/**
 * Repos whose screenshots may be sent to the model (plan decision 3). A screenshot can't
 * be checked for secrets, so any other repo has to be turned on with --images.
 */
const IMAGE_REPOS = new Set(["rdandrow/portfolio", "rdandrow/qa-evidence-toolkit"]);

const USAGE = `Usage: ${COMMAND} <command> [options]

Diagnoses a failed Playwright run: a cause with quoted evidence, or "unknown"
with what was missing. The diagnosis isn't built yet; these commands prepare and
inspect its evidence, and call no model.

Commands:
  fetch-pr <saved-run>            Save the PR's title and description as they were when
                                  the run started (pr.json), and which commits the run
                                  tested a merge of (merge.json). Uses gh
  bundle <saved-run> --out <dir>  Build an evidence bundle from a saved run
      [--clone <dir>]             A local clone with the failing commit, for the source
      [--images]                  Allow this repo's screenshots to be sent to a model
  groups <bundle>                 The failure groups, and the facts code can settle
  tool <bundle> <group> <name> [json]
                                  Run one of the agent's tools on a group, by its number

A saved run is a folder with run.json, failed.log and the Playwright HTML report
artifact. The plan is in docs/PLAN.md.

Options:
  --help, -h     Show this help
  --version, -v  Show the version
`;

class UsageError extends Error {}

function parse(args: readonly string[], flags: Record<string, "value" | "switch">) {
  const positional: string[] = [];
  const options: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const kind = flags[arg];
    if (!kind) throw new UsageError(`unknown option: ${arg}`);
    if (kind === "switch") options[arg] = true;
    else {
      const value = args[++i];
      if (value === undefined) throw new UsageError(`${arg} needs a value`);
      options[arg] = value;
    }
  }
  return { positional, options };
}

function need(values: readonly string[], names: string[]): string[] {
  if (values.length !== names.length) throw new UsageError(`expected: ${names.map((n) => `<${n}>`).join(" ")}`);
  return [...values];
}

function fetchPr(args: readonly string[]): number {
  const [savedRun] = need(parse(args, {}).positional, ["saved-run"]) as [string];
  let run: { url?: string; createdAt?: string };
  try {
    run = JSON.parse(readFileSync(join(savedRun, "run.json"), "utf8")) as typeof run;
  } catch {
    throw new UsageError(`${savedRun} has no readable run.json: it isn't a saved run`);
  }
  const repo = /github\.com\/([^/]+\/[^/]+)\/actions\//.exec(run.url ?? "")?.[1];
  const reportDir = findReport(savedRun);
  const ci = reportDir ? readHtmlReport(join(reportDir, "index.html")).ci : {};
  const number = ci.prNumber;
  if (!repo || !run.createdAt || !number) {
    throw new UsageError(`${savedRun} doesn't say which PR it ran for (run.json's url and createdAt, and the report's PR link)`);
  }
  const pr = fetchPullRequestAt(repo, number, run.createdAt);
  writeFileSync(join(savedRun, "pr.json"), `${JSON.stringify(pr, null, 1)}\n`);
  process.stdout.write(`PR ${number} of ${repo} as of ${run.createdAt}: ${JSON.stringify(pr.title)}, ${pr.body.length} characters of description\n`);
  // The commit CI tested: for a PR, GitHub's merge of its head into the base branch.
  if (!ci.commit) {
    process.stdout.write("The report doesn't name the commit it tested, so merge.json isn't written.\n");
    return 0;
  }
  // GitHub may no longer have that merge once the PR has closed. The PR text is saved by now
  // and a bundle builds without merge.json, so this isn't a failure of the command.
  let parents: string[];
  try {
    parents = fetchCommitParents(repo, ci.commit);
  } catch (e) {
    if (!(e instanceof GitHubError)) throw e;
    process.stdout.write(`merge.json isn't written: ${e.message}\n`);
    return 0;
  }
  writeFileSync(join(savedRun, "merge.json"), `${JSON.stringify({ commit: ci.commit, parents }, null, 1)}\n`);
  process.stdout.write(`Tested commit ${ci.commit.slice(0, 12)}: parents ${parents.map((p) => p.slice(0, 12)).join(", ")}\n`);
  return 0;
}

function bundle(args: readonly string[]): number {
  const { positional, options } = parse(args, { "--out": "value", "--clone": "value", "--images": "switch" });
  const [savedRun] = need(positional, ["saved-run"]) as [string];
  const out = options["--out"];
  if (typeof out !== "string") throw new UsageError("bundle needs --out <dir>");
  const result = buildBundle({
    savedRun,
    out,
    ...(typeof options["--clone"] === "string" ? { clone: options["--clone"] } : {}),
    images: options["--images"] === true || ((repo) => IMAGE_REPOS.has(repo)),
  });
  process.stdout.write(
    `${out}: ${result.failedTests} failed test(s), ${result.attachments} attachment(s), screenshots ${result.manifest.images ? "on" : "off"}\n`,
  );
  for (const item of result.missing) process.stdout.write(`  missing: ${item}\n`);
  return 0;
}

function groups(args: readonly string[]): number {
  const [dir] = need(parse(args, {}).positional, ["bundle"]) as [string];
  const opened = openBundle(dir);
  const { stats } = opened.report;
  const grouping = groupFailures(opened.report);
  const lines = [
    `${opened.manifest.repo} run ${opened.manifest.runId ?? "(local)"}: ${stats.total} tests, ${stats.unexpected} failed, ${stats.flaky} flaky`,
    ...runFacts(opened.report, grouping.dropped).map((f) => `  fact: ${f.text}${f.quote ? ` «${f.quote}»` : ""}`),
  ];
  for (const group of grouping.groups) {
    lines.push(`Group ${group.id}: ${group.tests.length} test(s) in ${group.file}`, `  ${group.signature}`);
    for (const fact of groupFacts(group)) lines.push(`  fact: ${fact.text}`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

function tool(args: readonly string[]): number {
  const positional = parse(args, {}).positional;
  if (positional.length < 3 || positional.length > 4) throw new UsageError("expected: <bundle> <group> <name> [json]");
  const [dir, groupNumber, name, json = "{}"] = positional as [string, string, string, string?];
  const opened = openBundle(dir);
  const group = groupFailures(opened.report).groups.find((g) => String(g.id) === groupNumber);
  if (!group) throw new UsageError(`${dir} has no group ${groupNumber}`);
  let input: unknown;
  try {
    input = JSON.parse(json);
  } catch {
    throw new UsageError(`the tool's input isn't valid JSON: ${json}`);
  }
  const workDir = mkdtempSync(join(tmpdir(), "cfi-trace-"));
  try {
    const out = runTool({ bundle: opened, group, workDir }, name, input);
    process.stdout.write(`${out.text}\n${out.image ? `[image: ${out.image.mediaType}, ${out.image.file}]\n` : ""}`);
    return out.isError ? 1 : 0;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

const COMMANDS: Record<string, (args: readonly string[]) => number> = { "fetch-pr": fetchPr, bundle, groups, tool };

/** Runs the command and returns its exit code: 0 done, 1 failed, 2 bad usage. */
export function main(argv: readonly string[]): number {
  const [first, ...rest] = argv;
  if (first === undefined || first === "--help" || first === "-h") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (first === "--version" || first === "-v") {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, first) ? COMMANDS[first] : undefined;
  if (!command) {
    process.stderr.write(`${COMMAND}: unknown command: ${first}\nRun '${COMMAND} --help' for usage.\n`);
    return 2;
  }
  try {
    if (rest[0] !== undefined && !rest[0].startsWith("--") && !existsSync(rest[0])) throw new UsageError(`no such folder: ${rest[0]}`);
    return command(rest);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`${COMMAND} ${first}: ${e.message}\nRun '${COMMAND} --help' for usage.\n`);
      return 2;
    }
    if (e instanceof BuildError || e instanceof BundleError || e instanceof GitHubError || e instanceof ReportError) {
      process.stderr.write(`${COMMAND} ${first}: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
