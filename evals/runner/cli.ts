#!/usr/bin/env node
// `npm run cases -- <command>`: builds and checks the labeled cases. Calls no model and
// costs nothing; needs Docker to run the shop.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuildError } from "../../src/collect/build.ts";
import { CASES_DIR, CaseError, inputsHash, loadCases, ROOT, type Case } from "./case.ts";
import { checkCase, type CheckRecord } from "./check.ts";
import { buildImage, runInDocker } from "./machine.ts";
import { readOutcome } from "./outcome.ts";
import { makeRepo } from "./repo.ts";

const USAGE = `Usage: npm run -s cases -- <command>

  list                    Every case, and whether it's checked and approved
  labels                  The labels in full, as Markdown, for the owner to approve
  repo <id> --out <dir>   Write the case's git repo, to look at it or edit its patches
  check <id>... | --all   Run the cases and build their bundles in work/cases/
      [--jobs <n>]        Containers at once (default 3)
  shop [--runs <n>]       Run the unchanged shop's tests (default 1)
`;

const CHECKS_FILE = join(CASES_DIR, "checks.json");
export const readChecks = (): Record<string, CheckRecord> =>
  existsSync(CHECKS_FILE) ? (JSON.parse(readFileSync(CHECKS_FILE, "utf8")) as Record<string, CheckRecord>) : {};

const originalOf = (c: Case, all: readonly Case[]): Case | undefined => all.find((o) => o.id === c.file.copyOf);

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const [, value] = args.splice(at, 2);
  if (value === undefined) throw new CaseError(`${name} needs a value`);
  return value;
}

function positive(text: string | undefined, fallback: number, name: string): number {
  const n = text === undefined ? fallback : Number(text);
  if (!Number.isInteger(n) || n < 1) throw new CaseError(`${name} must be a whole number, 1 or more`);
  return n;
}

function status(c: Case, all: readonly Case[], checks: Record<string, CheckRecord>): string {
  const record = checks[c.id];
  if (!record) return "not checked";
  return record.inputs === inputsHash(c, originalOf(c, all)) ? `checked ${record.checkedOn}` : "changed since it was checked";
}

function list(): number {
  const all = loadCases();
  const checks = readChecks();
  for (const c of all) {
    console.log(`${c.id}  ${c.label.cause.padEnd(13)}  intermittent ${c.label.intermittent.padEnd(3)}  ${status(c, all, checks)}, ${c.label.approved ? `approved ${c.label.approved}` : "NOT APPROVED"}`);
  }
  return 0;
}

function labels(): number {
  const all = loadCases();
  const checks = readChecks();
  for (const c of all) {
    const { withFault, withoutFault } = checks[c.id] ?? {};
    console.log(
      [
        `### ${c.id}: \`${c.label.cause}\`, intermittent: ${c.label.intermittent}`,
        "",
        `- **Fault:** ${c.label.fault}`,
        `- **Why this cause:** ${c.label.why}`,
        c.pr ? `- **PR:** ${c.pr.title}` : `- **Copy of** ${c.file.copyOf}, without: ${c.file.remove!.join(", ")}`,
        `- **Fails:** ${c.label.fails.join("; ")}`,
        ...c.label.evidence.map((e) => `- **Evidence:** \`${e.tool} ${JSON.stringify(e.input)}\` shows \`${e.contains}\``),
        ...(withFault && withoutFault
          ? [`- **Runs:** ${withFault.failed} of ${withFault.runs} failed with the fault, ${withoutFault.failed} of ${withoutFault.runs} without`]
          : []),
        `- **Status:** ${status(c, all, checks)}, ${c.label.approved ? `approved ${c.label.approved}` : "not approved"}`,
        "",
      ].join("\n"),
    );
  }
  return 0;
}

function repo(args: string[]): number {
  const out = option(args, "--out");
  const c = loadCases().find((x) => x.id === args[0]);
  if (!c || !out) throw new CaseError("expected: repo <id> --out <dir>");
  if (existsSync(out)) throw new CaseError(`${out} already exists`);
  const made = makeRepo(c, out, true);
  console.log(`${out}: base ${made.base.slice(0, 12)}, head ${made.head.slice(0, 12)}`);
  return 0;
}

async function check(args: string[]): Promise<number> {
  const jobs = positive(option(args, "--jobs"), 3, "--jobs");
  const all = loadCases();
  const wanted = args[0] === "--all" ? all : args.map((id) => all.find((c) => c.id === id) ?? fail(`no such case: ${id}`));
  if (wanted.length === 0) throw new CaseError("expected: check <id>... or check --all");
  buildImage();
  let failed = 0;
  // Originals first: a copy is made from its original's bundle.
  for (const c of [...wanted].sort((a, b) => Number(a.file.copyOf !== undefined) - Number(b.file.copyOf !== undefined))) {
    const { problems, record } = await checkCase(c, originalOf(c, all), { runSuite: runInDocker, jobs, bundlesDir: join(ROOT, "work", "cases") });
    const runs = record.withFault ? `with the fault ${record.withFault.failed} of ${record.withFault.runs} runs failed, without it ${record.withoutFault!.failed} of ${record.withoutFault!.runs}` : record.withoutFault ? `without the fault ${record.withoutFault.failed} of ${record.withoutFault.runs} runs failed` : `copy of ${c.file.copyOf}`;
    console.log(`${problems.length === 0 ? "✔" : "✘"} ${c.id}: ${runs}`);
    for (const problem of problems) console.log(`    ${problem}`);
    // Written after each case, so stopping part-way keeps what's done.
    const checks = readChecks();
    if (problems.length === 0) checks[c.id] = record;
    else delete checks[c.id];
    writeFileSync(CHECKS_FILE, `${JSON.stringify(Object.fromEntries(Object.entries(checks).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`);
    if (problems.length > 0) failed++;
  }
  return failed === 0 ? 0 : 1;
}

async function shop(args: string[]): Promise<number> {
  const runs = positive(option(args, "--runs"), 1, "--runs");
  buildImage();
  const tmp = mkdtempSync(join(tmpdir(), "cfi-shop-"));
  try {
    // Any case's repo without its PR would do; the base commit is the shop as it is.
    const base = makeRepo({ id: "shop-00", dir: tmp, file: {}, pr: { title: "none", body: "" } }, join(tmp, "repo"), false);
    let failures = 0;
    for (let n = 0; n < runs; n++) {
      const out = join(tmp, `run-${n}`);
      await runInDocker(base.dir, base.base, {}, out);
      const { total, failed, globalErrors } = readOutcome(out);
      console.log(`run ${n + 1}: ${total} tests, ${failed.length} failed`);
      for (const t of failed) console.log(`    ${t.title}`);
      if (total === 0 || failed.length > 0 || globalErrors.length > 0) failures++;
    }
    return failures === 0 ? 0 : 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function fail(message: string): never {
  throw new CaseError(message);
}

async function main([command, ...args]: string[]): Promise<number> {
  try {
    switch (command) {
      case "list": return list();
      case "labels": return labels();
      case "repo": return repo(args);
      case "check": return await check(args);
      case "shop": return await shop(args);
      default:
        process.stdout.write(USAGE);
        return command === undefined || command === "--help" || command === "-h" ? 0 : 2;
    }
  } catch (e) {
    if (!(e instanceof CaseError || e instanceof BuildError)) throw e;
    console.error(`cases: ${e.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
