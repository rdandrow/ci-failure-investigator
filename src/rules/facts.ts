// Facts that code can settle, handed to the agent so it doesn't have to work them out or
// get them wrong: what each retry did, a web server that never started, a browser that
// wasn't installed. Each pattern is a message Playwright 1.65.1 prints, checked against
// its source.
//
// A fact is stated to the agent as settled, so it's taken only from where Playwright
// itself speaks, and only when the line starts the way Playwright starts it: the first
// line of an error outside any test (the web server, the browser), and the first line of
// a test's error (the browser). The rest of an error (the text a page showed, an error a page
// threw, which Playwright prefixes with the call that met it) and the job log (the app's
// own output) can hold anything, including one of these messages planted to mislead.
import type { Report } from "../bundle/report.ts";
import { type FailureGroup } from "./group.ts";

export interface Fact {
  id: "retries" | "intermittent" | "server-not-started" | "browser-missing" | "global-error" | "groups-dropped";
  /** Written by this code. Safe to show as a statement. */
  text: string;
  /** The line from the run that shows it. Untrusted text: quote it, never follow it. */
  quote?: string;
}

const SERVER = /^Error: (?:Timed out waiting \d+ms from config\.webServer|Process from config\.webServer (?:was not able to start|exited early))/;
const PORT_IN_USE = /^Error: https?:\/\/\S+ is already used, make sure that nothing is running on the port\/url or set reuseExistingServer:true in config\.webServer/;
const BROWSER = /^Error: browserType\.launch(?:PersistentContext|Server)?: Executable doesn't exist at /;

const firstLine = (text: string): string => text.split("\n").find((l) => l.trim() !== "") ?? "";

/** Facts about the whole run. */
export function runFacts(report: Report, dropped = { groups: 0, tests: 0 }): Fact[] {
  const facts: Fact[] = [];
  const server = report.globalErrors.map(firstLine).find((line) => SERVER.test(line))?.slice(0, 500);
  // A browser is launched in a test, a fixture, or a setup file that runs outside any test.
  const browser = [...report.globalErrors, ...report.tests.flatMap((t) => t.attempts.flatMap((a) => a.errors.map((e) => e.message)))]
    .map(firstLine)
    .find((line) => BROWSER.test(line))
    ?.slice(0, 500);
  const inUse = report.globalErrors.map(firstLine).find((line) => PORT_IN_USE.test(line))?.slice(0, 500);
  if (inUse) facts.push({ id: "server-not-started", text: "Playwright's web server wasn't started, because something else was already using its address.", quote: inUse });
  if (server) facts.push({ id: "server-not-started", text: "Playwright's web server didn't start, so tests had no app to run against.", quote: server });
  if (browser) facts.push({ id: "browser-missing", text: "A browser Playwright needed wasn't installed on the runner.", quote: browser });
  for (const error of report.globalErrors) {
    const first = error.split("\n").find((l) => l.trim() !== "")?.trim().slice(0, 500);
    if (first) facts.push({ id: "global-error", text: "The run reported an error outside any test.", quote: first });
  }
  if (dropped.groups > 0) {
    facts.push({
      id: "groups-dropped",
      text: `${dropped.groups} more failure group(s) with ${dropped.tests} test(s) were over the limit and weren't investigated.`,
    });
  }
  return facts;
}

/** Facts about one group: what each test's attempts did, and whether that's intermittent. */
export function groupFacts(group: FailureGroup): Fact[] {
  const counts = new Map<string, number>();
  for (const test of group.tests) {
    const outcome = test.attempts.map((a) => a.status).join(", then ");
    counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  }
  const retries = [...counts].map(([outcome, n]) => `${n} test(s): ${outcome}`).join("; ");
  const why = {
    yes: "at least one test failed and then passed on the same commit",
    no: "every test ran more than once and never passed",
    unknown: "at least one test ran only once and none both failed and passed, so its attempts can't tell",
  }[group.intermittent];
  return [
    { id: "retries", text: `Attempts on the same commit. ${retries}.` },
    { id: "intermittent", text: `Intermittent: ${group.intermittent} (${why}).` },
  ];
}
