// Checks one case by running it, and builds its bundle (docs/PLAN.md, "Keeping them
// honest"): the same PR without the fault passes every time, with it the named tests fail
// as often as the label says, and the bundle holds the evidence the label points to.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBundle } from "../../src/collect/build.ts";
import { CaseError, inputsHash, type Case, type Machine } from "./case.ts";
import { checkEvidence, findLeaks, removeParts } from "./evidence.ts";
import type { RunSuite } from "./machine.ts";
import { INTERMITTENT_RUNS, judgeWith, judgeWithout, readOutcome, STEADY_RUNS, type RunOutcome } from "./outcome.ts";
import { makeRepo, writeRunFiles } from "./repo.ts";

/** One case's line in checks.json. */
export interface CheckRecord {
  inputs: string;
  checkedOn: string;
  /** Runs, and how many of them had a failed test. Absent for a copy: it runs nothing. */
  withoutFault?: { runs: number; failed: number };
  withFault?: { runs: number; failed: number };
}

export interface CheckResult {
  problems: string[];
  record: CheckRecord;
}

export interface CheckOptions {
  runSuite: RunSuite;
  /** How many containers at once. */
  jobs: number;
  /** Where bundles go: `<bundlesDir>/<id>`. */
  bundlesDir: string;
  now?: Date;
}

const count = (runs: readonly RunOutcome[]) => ({ runs: runs.length, failed: runs.filter((r) => r.failed.length > 0).length });

/** Runs in batches of `jobs` until there are `want` runs, or `done` says there are enough. */
async function repeat(want: number, jobs: number, one: (n: number) => Promise<RunOutcome>, done: (runs: RunOutcome[]) => boolean): Promise<RunOutcome[]> {
  const runs: RunOutcome[] = [];
  while (runs.length < want && !done(runs)) {
    const batch = Array.from({ length: Math.min(jobs, want - runs.length) }, (_, i) => one(runs.length + i));
    // Waits for the whole batch even when one fails, so no container outlives the check.
    const settled = await Promise.allSettled(batch);
    for (const s of settled) if (s.status === "rejected") throw s.reason;
    runs.push(...settled.map((s) => (s as PromiseFulfilledResult<RunOutcome>).value));
  }
  return runs;
}

export async function checkCase(c: Case, original: Case | undefined, options: CheckOptions): Promise<CheckResult> {
  const now = options.now ?? new Date();
  const record: CheckRecord = { inputs: inputsHash(c, original), checkedOn: now.toISOString().slice(0, 10) };
  const bundle = join(options.bundlesDir, c.id);
  const tmp = mkdtempSync(join(tmpdir(), "cfi-case-"));
  const draft = join(tmp, "bundle");
  try {
    const problems = original ? copyBundle(c, original, options.bundlesDir, draft) : await runAndBundle(c, options, record, tmp, draft, now);
    if (problems.length === 0) {
      problems.push(...checkEvidence(draft, c.label, join(tmp, "traces"), original?.label), ...findLeaks(draft, c.id, c.label));
    }
    // What failed its checks is kept beside the good bundles to look at, never as one: the
    // bundle, or every run's report when the runs themselves were wrong.
    rmSync(bundle, { recursive: true, force: true });
    rmSync(`${bundle}.rejected`, { recursive: true, force: true });
    mkdirSync(options.bundlesDir, { recursive: true });
    rmSync(`${bundle}.inputs`, { force: true });
    if (problems.length === 0) {
      cpSync(draft, bundle, { recursive: true });
      writeFileSync(`${bundle}.inputs`, record.inputs); // what it was built from, for its copies
    }
    else cpSync(existsSync(draft) ? draft : join(tmp, "runs"), `${bundle}.rejected`, { recursive: true });
    return { problems, record };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function copyBundle(c: Case, original: Case, bundlesDir: string, draft: string): string[] {
  const from = join(bundlesDir, original.id);
  // An older bundle would show a failure the original no longer has.
  if (!existsSync(from) || !existsSync(`${from}.inputs`) || readFileSync(`${from}.inputs`, "utf8") !== inputsHash(original)) {
    throw new CaseError(`${c.id} is a copy of ${original.id}, which has no bundle checked as it is now: check that first`);
  }
  cpSync(from, draft, { recursive: true });
  removeParts(draft, c.file.remove ?? []);
  return [];
}

async function runAndBundle(c: Case, options: CheckOptions, record: CheckRecord, tmp: string, draft: string, now: Date): Promise<string[]> {
  const clean = makeRepo(c, join(tmp, "without"), false);
  const faulty = makeRepo(c, join(tmp, "with"), true);
  const suite = (repo: typeof clean, name: string, machine: Machine) => async (n: number): Promise<RunOutcome> => {
    const out = join(tmp, "runs", `${name}-${n}`);
    mkdirSync(out, { recursive: true });
    await options.runSuite(repo.dir, repo.merge, machine, out);
    return readOutcome(out);
  };

  const without = await repeat(STEADY_RUNS, options.jobs, suite(clean, "without", {}), (runs) => runs.some((r) => r.failed.length > 0));
  record.withoutFault = count(without);
  const cleanVerdict = judgeWithout(without);
  if (cleanVerdict.problems.length > 0) return cleanVerdict.problems;

  const { intermittent, fails } = c.label;
  const judge = (runs: readonly RunOutcome[]) => judgeWith(intermittent, fails, runs);
  const withFault = await repeat(
    intermittent === "yes" ? INTERMITTENT_RUNS : STEADY_RUNS,
    options.jobs,
    suite(faulty, "with", c.file.machine ?? {}),
    (runs) => intermittent === "yes" && judge(runs).settled,
  );
  record.withFault = count(withFault);
  const verdict = judge(withFault);
  if (verdict.use === undefined) return verdict.problems;

  // The folder's name becomes the repo's name in the bundle, so it's the shop's, not the
  // case's.
  const savedRun = join(tmp, "shop");
  renameSync(join(tmp, "runs", `with-${verdict.use}`), savedRun);
  writeRunFiles(savedRun, c, faulty, now.toISOString());
  const { missing } = buildBundle({ savedRun, out: draft, clone: faulty.dir, images: true });
  return missing.map((m) => `the bundle is missing: ${m}`);
}
