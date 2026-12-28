// What a run of the suite did, and whether a case's runs show the one fault it claims.
import { join } from "node:path";
import { readHtmlReport } from "../../src/collect/htmlReport.ts";

/** The plan's bars: a steady fault fails every time, an intermittent one both ways. */
export const STEADY_RUNS = 5;
export const INTERMITTENT_RUNS = 20;

export interface RunOutcome {
  total: number;
  /** Tests that failed at least once, by title. */
  failed: { title: string; passedOnRetry: boolean }[];
  globalErrors: string[];
}

export function readOutcome(runDir: string): RunOutcome {
  const { report } = readHtmlReport(join(runDir, "playwright-report", "index.html"));
  return {
    total: report.stats.total,
    failed: report.tests.map((t) => ({ title: t.title, passedOnRetry: t.outcome === "flaky" })),
    globalErrors: report.globalErrors,
  };
}

export interface Verdict {
  problems: string[];
  /** Which run to make the bundle from, once there are no problems. */
  use?: number;
  /** An intermittent case has shown both outcomes, so no more runs are needed. */
  settled: boolean;
}

function ranWhole(run: RunOutcome, n: number): string[] {
  return [
    ...(run.total === 0 ? [`run ${n + 1} ran no tests`] : []),
    ...run.globalErrors.map((e) => `run ${n + 1} had an error outside any test: ${e.split("\n")[0]}`),
  ];
}

/** Without the fault, every run passes with no retries. */
export function judgeWithout(runs: readonly RunOutcome[]): Verdict {
  const problems = runs.flatMap((run, n) => [
    ...ranWhole(run, n),
    ...run.failed.map((t) => `without the fault, run ${n + 1} failed: ${t.title}`),
  ]);
  if (runs.length < STEADY_RUNS) problems.push(`only ${runs.length} of ${STEADY_RUNS} runs without the fault`);
  return { problems, settled: true };
}

/** With the fault, only the tests the label names fail, as often as it says. */
export function judgeWith(intermittent: "yes" | "no", fails: readonly string[], runs: readonly RunOutcome[]): Verdict {
  const problems = runs.flatMap((run, n) => [
    ...ranWhole(run, n),
    ...run.failed.filter((t) => !fails.includes(t.title)).map((t) => `run ${n + 1} failed a test the label doesn't name: ${t.title}`),
  ]);
  if (intermittent === "no") {
    runs.forEach((run, n) => {
      for (const title of fails) {
        const test = run.failed.find((t) => t.title === title);
        if (!test) problems.push(`steady, but run ${n + 1} passed: ${title}`);
        else if (test.passedOnRetry) problems.push(`steady, but run ${n + 1} passed on a retry: ${title}`);
      }
    });
    if (runs.length < STEADY_RUNS) problems.push(`only ${runs.length} of ${STEADY_RUNS} runs with the fault`);
    return problems.length > 0 ? { problems, settled: true } : { problems, use: 0, settled: true };
  }
  // The bundle comes from a run whose own retries show it's intermittent: that's how the
  // rules, and so the agent, know.
  const use = runs.findIndex((r) => r.failed.length > 0 && r.failed.every((t) => t.passedOnRetry));
  const passed = runs.some((r) => r.failed.length === 0);
  const settled = use >= 0 && passed;
  if (!settled && runs.length >= INTERMITTENT_RUNS) {
    problems.push(`intermittent, but in ${runs.length} runs ${use < 0 ? "none failed and then passed on a retry" : "none passed"}`);
  }
  return settled && problems.length === 0 ? { problems, use, settled } : { problems, settled };
}
