// Groups a run's failed tests, so eight screenshot failures from one change get one
// verdict. Two tests are in the same group when they're in the same spec file and fail
// with the same normalized error. A model never does this.
import { firstFailedAttempt, type FailedTest, type Report } from "../bundle/report.ts";

/** The plan's limit on verdicts for one run. */
export const MAX_GROUPS = 5;

export type Intermittent = "yes" | "no" | "unknown";

export interface FailureGroup {
  /** 1 for the largest group. Stable for a given report. */
  id: number;
  file: string;
  signature: string;
  tests: FailedTest[];
  intermittent: Intermittent;
}

export interface Grouping {
  /** Largest first, at most MAX_GROUPS. */
  groups: FailureGroup[];
  /** Groups over the limit, which get no verdict. Reported, never hidden. */
  dropped: { groups: number; tests: number };
}

/**
 * What two failures with the same cause share: the error's first line, and the locator
 * if the error names one. Paths and numbers are replaced, since they differ between
 * tests that fail for one reason (a snapshot's file name, a pixel count).
 */
export function signature(message: string): string {
  const lines = message.split("\n");
  const first = (lines.find((l) => l.trim() !== "") ?? "").trim();
  if (first === "") return "(no error message)";
  const locator = lines.find((l) => l.startsWith("Locator: "));
  return [first, ...(locator ? [locator.trim()] : [])]
    .join(" | ")
    .replace(/(?:[A-Za-z]:)?(?:[\\/][\w.@~+-]+){2,}/g, "<path>")
    .replace(/\d+(?:\.\d+)?/g, "<n>");
}

/**
 * Whether one test fails only some of the time, from its attempts on the same commit:
 * "yes" if an attempt failed and another passed; "no" if it ran more than once and
 * never passed; "unknown" if it ran once, since one failure can't tell.
 */
export function testIntermittent(test: FailedTest): Intermittent {
  // Playwright leaves skipped and interrupted attempts out of a test's outcome too: an
  // attempt stopped from outside didn't finish, so it isn't a second failure.
  const ran = test.attempts.filter((a) => a.status !== "skipped" && a.status !== "interrupted");
  const passed = ran.filter((a) => a.status === "passed").length;
  if (passed > 0 && passed < ran.length) return "yes";
  return ran.length > 1 && passed === 0 ? "no" : "unknown";
}

/** A group is intermittent if any of its tests is, and steady only if all of them are. */
export function groupIntermittent(tests: readonly FailedTest[]): Intermittent {
  const each = tests.map(testIntermittent);
  if (each.includes("yes")) return "yes";
  return each.length > 0 && each.every((i) => i === "no") ? "no" : "unknown";
}

export function groupFailures(report: Report): Grouping {
  const byKey = new Map<string, { file: string; signature: string; tests: FailedTest[] }>();
  for (const test of report.tests) {
    const sig = signature(firstFailedAttempt(test)?.errors[0]?.message ?? "");
    const key = `${test.file}\n${sig}`;
    const group = byKey.get(key) ?? { file: test.file, signature: sig, tests: [] };
    group.tests.push(test);
    byKey.set(key, group);
  }
  // A stable sort: groups of the same size stay in the report's order.
  const all = [...byKey.values()].sort((a, b) => b.tests.length - a.tests.length);
  const rest = all.slice(MAX_GROUPS);
  return {
    groups: all.slice(0, MAX_GROUPS).map((g, i) => ({ id: i + 1, ...g, intermittent: groupIntermittent(g.tests) })),
    dropped: { groups: rest.length, tests: rest.reduce((n, g) => n + g.tests.length, 0) },
  };
}
