// The failed tests of one Playwright run, in this tool's own shape. An evidence bundle
// stores it as report.json. Readers for Playwright's formats (src/collect/) produce it,
// so the rest of the tool never depends on which reporter a run used.

/** Bumped when a field changes meaning or goes away. Adding an optional field doesn't. */
export const REPORT_VERSION = 1;

export interface Report {
  version: typeof REPORT_VERSION;
  stats: { total: number; expected: number; unexpected: number; flaky: number; skipped: number };
  projects: string[];
  /** Errors outside any test, such as a web server that never started. */
  globalErrors: string[];
  /** Tests that failed at least once: Playwright's "unexpected" and "flaky" outcomes. */
  tests: FailedTest[];
}

export interface FailedTest {
  id: string;
  /**
   * The spec file. From the repo's root when the bundle has the source to find it in
   * (so `read_file` takes it as it is); otherwise as the report names it, relative to
   * Playwright's test directory.
   */
  file: string;
  line: number;
  column: number;
  title: string;
  /** The describe blocks around the test, outermost first. */
  path: string[];
  project: string;
  /** "unexpected": never passed. "flaky": failed, then passed on a retry. */
  outcome: "unexpected" | "flaky";
  /** In the order they ran. */
  attempts: Attempt[];
}

export interface Attempt {
  retry: number;
  status: string;
  durationMs: number;
  startTime: string;
  errors: AttemptError[];
  steps: Step[];
  attachments: Attachment[];
}

export interface AttemptError {
  /** With terminal color codes removed. */
  message: string;
}

export interface Step {
  title: string;
  durationMs: number;
  failed: boolean;
  /** `file:line:column`, when the report has it. The file is named as FailedTest's is. */
  location?: string;
  steps: Step[];
}

export interface Attachment {
  name: string;
  contentType: string;
  /** Path inside the bundle (`attachments/<file>`), or absent if the file wasn't saved. */
  file?: string;
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

/** The failed attempt a tool reads by default: the first one that failed. */
export function firstFailedAttempt(test: FailedTest): Attempt | undefined {
  // An interrupted attempt was stopped from outside (the run hit its failure limit): it
  // says nothing about the test, so it's used only when nothing else failed.
  const ran = test.attempts.filter((a) => a.status !== "passed" && a.status !== "skipped");
  return ran.find((a) => a.status !== "interrupted") ?? ran[0];
}
