import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Attempt, FailedTest, Report } from "../bundle/report.ts";
import { findReport } from "../collect/build.ts";
import { readHtmlReport } from "../collect/htmlReport.ts";
import { writeSavedRun } from "../testing/savedRun.ts";
import { groupFacts, runFacts } from "./facts.ts";
import { groupFailures, groupIntermittent, MAX_GROUPS, signature, testIntermittent } from "./group.ts";

const attempt = (status: string, message?: string): Attempt => ({
  retry: 0,
  status,
  durationMs: 1,
  startTime: "",
  errors: message === undefined ? [] : [{ message }],
  steps: [],
  attachments: [],
});
const failed = (file: string, message: string, statuses = ["failed", "failed"]): FailedTest => ({
  id: `${file}-${message}`,
  file,
  line: 1,
  column: 1,
  title: "t",
  path: [],
  project: "",
  outcome: statuses.includes("passed") ? "flaky" : "unexpected",
  attempts: statuses.map((s) => attempt(s, s === "passed" ? undefined : message)),
});
const report = (tests: FailedTest[], globalErrors: string[] = []): Report => ({
  version: 1,
  stats: { total: tests.length, expected: 0, unexpected: tests.length, flaky: 0, skipped: 0 },
  projects: [],
  globalErrors,
  tests,
});

describe("signature", () => {
  test("is the same for failures that differ only in paths and numbers", () => {
    const a = "Error: A snapshot doesn't exist at /builds/shop/tests/visual.spec.ts-snapshots/home-light-desktop-linux.png.\n\n  29 | code";
    const b = "Error: A snapshot doesn't exist at /builds/shop/tests/visual.spec.ts-snapshots/about-dark-phone-linux.png.\n\n  31 | other";
    assert.equal(signature(a), "Error: A snapshot doesn't exist at <path>");
    assert.equal(signature(a), signature(b));
    assert.equal(
      signature("Error: expect(page).toHaveScreenshot(expected) failed\n\n  159 pixels (ratio 0.01) are different."),
      signature("Error: expect(page).toHaveScreenshot(expected) failed\n\n  88213 pixels (ratio 0.30) are different."),
    );
    assert.equal(signature("Error: Timeout 5000ms exceeded."), signature("Error: Timeout 30000ms exceeded."));
  });

  test("differs when the same kind of check fails on another locator", () => {
    const on = (locator: string) => `Error: expect(locator).toHaveText(expected) failed\n\nLocator: ${locator}\nExpected string: "x"`;
    assert.equal(signature(on("getByRole('status')")), "Error: expect(locator).toHaveText(expected) failed | Locator: getByRole('status')");
    assert.notEqual(signature(on("getByRole('status')")), signature(on("getByRole('alert')")));
  });

  test("differs when the same action timed out on another element, or waiting for another page", () => {
    // As Playwright 1.65.1 prints them: the element is only in the call log.
    const click = (locator: string) => `TimeoutError: locator.click: Timeout 1500ms exceeded.\nCall log:\n  - waiting for ${locator}\n\n   3 | code`;
    assert.equal(signature(click("getByRole('button', { name: 'Save' })")), "TimeoutError: locator.click: Timeout <n>ms exceeded. | waiting for getByRole('button', { name: 'Save' })");
    assert.notEqual(signature(click("getByRole('button', { name: 'Save' })")), signature(click("getByRole('link', { name: 'Delete account' })")));
    // A failed check names its subject itself; its call log adds only noise.
    assert.equal(
      signature("Error: expect(page).toHaveScreenshot(expected) failed\n\nCall log:\n  - waiting for fonts to load..."),
      "Error: expect(page).toHaveScreenshot(expected) failed",
    );
    // Only the call log counts, not the same words in text the page showed.
    assert.equal(signature("Error: boom\n  - waiting for godot"), "Error: boom");
  });

  test("has a name for a failure with no message", () => {
    assert.equal(signature(""), "(no error message)");
    assert.equal(signature("\n  \n"), "(no error message)");
  });
});

describe("intermittent", () => {
  test("yes when an attempt failed and another passed, in either order", () => {
    assert.equal(testIntermittent(failed("a", "e", ["failed", "passed"])), "yes");
    assert.equal(testIntermittent(failed("a", "e", ["passed", "failed"])), "yes");
    assert.equal(testIntermittent(failed("a", "e", ["timedOut", "failed", "passed"])), "yes");
  });

  test("no when it ran more than once and never passed", () => {
    assert.equal(testIntermittent(failed("a", "e", ["failed", "failed", "failed"])), "no");
    assert.equal(testIntermittent(failed("a", "e", ["failed", "timedOut"])), "no");
  });

  test("unknown when it ran once: one failure can't tell", () => {
    assert.equal(testIntermittent(failed("a", "e", ["failed"])), "unknown");
    assert.equal(testIntermittent(failed("a", "e", ["failed", "skipped"])), "unknown");
  });

  test("an attempt the run interrupted isn't a second failure", () => {
    // With a failure limit, a retry is stopped from outside: it didn't finish.
    assert.equal(testIntermittent(failed("a", "e", ["failed", "interrupted"])), "unknown");
    assert.equal(testIntermittent(failed("a", "e", ["interrupted", "failed", "failed"])), "no");
    assert.equal(testIntermittent(failed("a", "e", ["interrupted", "failed", "passed"])), "yes");
  });

  test("a group is yes if any test is, no only if all are", () => {
    const yes = failed("a", "e", ["failed", "passed"]);
    const no = failed("a", "e", ["failed", "failed"]);
    const unknown = failed("a", "e", ["failed"]);
    assert.equal(groupIntermittent([no, yes, unknown]), "yes");
    assert.equal(groupIntermittent([no, no]), "no");
    assert.equal(groupIntermittent([no, unknown]), "unknown");
    assert.equal(groupIntermittent([]), "unknown");
  });
});

describe("groupFailures", () => {
  test("tests that ran out of time are grouped by what they were waiting for", () => {
    // Playwright reports a test's timeout as two errors: the limit, then the call it stopped.
    const timedOut = (call: string): FailedTest => {
      const t = failed("a.spec.ts", "Test timeout of 30000ms exceeded.", ["timedOut"]);
      t.attempts[0]!.errors.push({ message: call });
      return t;
    };
    const click = "Error: locator.click: Test timeout of 30000ms exceeded.\nCall log:\n  - waiting for getByRole('button', { name: 'Pay' })\n";
    const url = 'Error: page.waitForURL: Test timeout of 30000ms exceeded.\n=========================== logs ===========================\nwaiting for navigation to "**/done" until "load"\n============================================================\n';
    const { groups } = groupFailures(report([timedOut(click), timedOut(url), timedOut(click), failed("a.spec.ts", "Test timeout of 30000ms exceeded.", ["timedOut"])]));
    assert.deepEqual(groups.map((g) => [g.tests.length, g.signature]), [
      [2, "Test timeout of <n>ms exceeded. | Error: locator.click: Test timeout of <n>ms exceeded. | waiting for getByRole('button', { name: 'Pay' })"],
      [1, "Test timeout of <n>ms exceeded. | Error: page.waitForURL: Test timeout of <n>ms exceeded. | waiting for navigation to \"**/done\" until \"load\""],
      [1, "Test timeout of <n>ms exceeded."],
    ]);
  });

  let tmp = "";
  before(() => {
    tmp = mkdtempSync(join(tmpdir(), "cfi-rules-"));
    writeSavedRun(tmp);
  });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  test("a report's failures become groups by file and error, largest first", () => {
    const { groups, dropped } = groupFailures(readHtmlReport(join(findReport(tmp)!, "index.html")).report);
    assert.deepEqual(
      groups.map((g) => [g.id, g.file, g.tests.length, g.intermittent, g.signature]),
      [
        [1, "visual.spec.ts", 2, "no", "Error: expect(page).toHaveScreenshot(expected) failed"],
        [2, "checkout.spec.ts", 1, "yes", "Error: expect(locator).toHaveText(expected) failed | Locator: getByRole('status')"],
      ],
    );
    assert.deepEqual(dropped, { groups: 0, tests: 0 });
  });

  test("the same error in two files is two groups", () => {
    const { groups } = groupFailures(report([failed("a.spec.ts", "Error: boom"), failed("b.spec.ts", "Error: boom")]));
    assert.deepEqual(groups.map((g) => g.file), ["a.spec.ts", "b.spec.ts"]);
  });

  test("groups on the first failed attempt's error, not a passed attempt's lack of one", () => {
    const test1 = failed("a.spec.ts", "Error: boom", ["passed", "failed"]);
    assert.equal(groupFailures(report([test1])).groups[0]?.signature, "Error: boom");
  });

  test("groups on a real failure's error, not an interrupted attempt's", () => {
    const test1 = failed("a.spec.ts", "Error: boom", ["interrupted", "failed"]);
    test1.attempts[0]!.errors = [{ message: "Error: Test was interrupted." }];
    assert.equal(groupFailures(report([test1])).groups[0]?.signature, "Error: boom");
    const only = failed("a.spec.ts", "Error: Test was interrupted.", ["interrupted"]);
    assert.equal(groupFailures(report([only])).groups[0]?.signature, "Error: Test was interrupted.");
  });

  test("keeps the largest groups up to the limit and counts what it dropped", () => {
    const tests = [];
    for (let i = 0; i < MAX_GROUPS + 2; i++) tests.push(failed("a.spec.ts", `Error: kind ${"x".repeat(i + 1)}`));
    tests.push(failed("a.spec.ts", `Error: kind ${"x".repeat(MAX_GROUPS + 2)}`));
    const { groups, dropped } = groupFailures(report(tests));
    assert.equal(groups.length, MAX_GROUPS);
    assert.equal(groups[0]?.tests.length, 2);
    assert.deepEqual(groups.map((g) => g.id), [1, 2, 3, 4, 5]);
    assert.deepEqual(dropped, { groups: 2, tests: 2 });
  });
});

describe("facts", () => {
  test("a group's facts state each test's attempts and the intermittent answer", () => {
    const [group] = groupFailures(
      report([failed("a.spec.ts", "Error: boom", ["failed", "passed"]), failed("a.spec.ts", "Error: boom", ["failed", "failed"])]),
    ).groups;
    assert.deepEqual(groupFacts(group!), [
      { id: "retries", text: "Attempts on the same commit. 1 test(s): failed, then passed; 1 test(s): failed, then failed." },
      { id: "intermittent", text: "Intermittent: yes (at least one test failed and then passed on the same commit)." },
    ]);
  });

  test("a web server that never started is found in the report's errors outside any test", () => {
    const facts = runFacts(report([], ["Error: Timed out waiting 60000ms from config.webServer.\n\nmore detail"]));
    assert.deepEqual(facts, [
      {
        id: "server-not-started",
        text: "Playwright's web server didn't start, so tests had no app to run against.",
        quote: "Error: Timed out waiting 60000ms from config.webServer.",
      },
      { id: "global-error", text: "The run reported an error outside any test.", quote: "Error: Timed out waiting 60000ms from config.webServer." },
    ]);
    const exited = runFacts(report([], ["Error: Process from config.webServer was not able to start. Exit code: 1"]));
    assert.deepEqual(exited.map((f) => f.id), ["server-not-started", "global-error"]);
  });

  test("a web server whose address was already in use is found, and said to be that", () => {
    const line = "Error: http://127.0.0.1:4173 is already used, make sure that nothing is running on the port/url or set reuseExistingServer:true in config.webServer.";
    assert.deepEqual(runFacts(report([], [line]))[0], {
      id: "server-not-started",
      text: "Playwright's web server wasn't started, because something else was already using its address.",
      quote: line,
    });
    // Only as Playwright words it, from its start.
    const wrapped = `Error: page.goto: ${line}`;
    assert.deepEqual(runFacts(report([], [wrapped, "Error: port 80 is already used"])).map((f) => f.id), ["global-error", "global-error"]);
  });

  test("the same words from a page are not a fact: only a line Playwright itself starts counts", () => {
    // A page can render any text, and a failed assertion quotes it back in the error.
    const quoted = [
      "Error: expect(locator).toHaveText(expected) failed",
      "",
      'Received string: "Process from config.webServer exited early"',
      "Error: browserType.launch: Executable doesn't exist at /ms-playwright/chromium-1/chrome",
    ].join("\n");
    // An error the page throws comes back with the call that met it in front.
    const thrown = "Error: page.evaluate: Error: Process from config.webServer exited early";
    const thrownBrowser = "Error: page.evaluate: Error: browserType.launch: Executable doesn't exist at /x";
    // Even word for word, a test's error can't say the server didn't start: Playwright
    // reports that outside any test.
    const inTest = "Error: Timed out waiting 60000ms from config.webServer.";
    assert.deepEqual(runFacts(report([failed("a.spec.ts", quoted), failed("a.spec.ts", thrown), failed("a.spec.ts", thrownBrowser), failed("a.spec.ts", inTest)])), []);
    // And an error outside any test counts by its first line, not by what it quotes below.
    const setup = "Error: expect(received).toBe(expected)\n\nReceived string: \"Error: Timed out waiting 60000ms from config.webServer.\"";
    assert.deepEqual(runFacts(report([], [setup])).map((f) => f.id), ["global-error"]);
    const wrapped = "Error: page.goto: Error: Process from config.webServer was not able to start. Exit code: 1";
    assert.deepEqual(runFacts(report([], [wrapped])).map((f) => f.id), ["global-error"]);
  });

  test("a missing browser is found whichever call launched it, in a test or in a setup file", () => {
    const persistent = "Error: browserType.launchPersistentContext: Executable doesn't exist at /ms-playwright/chromium-1/chrome\nmore";
    assert.deepEqual(runFacts(report([failed("a.spec.ts", persistent)])).map((f) => [f.id, f.quote]), [
      ["browser-missing", "Error: browserType.launchPersistentContext: Executable doesn't exist at /ms-playwright/chromium-1/chrome"],
    ]);
    const setup = "Error: browserType.launch: Executable doesn't exist at /ms-playwright/chromium-1/chrome";
    assert.deepEqual(runFacts(report([], [setup])).map((f) => f.id), ["browser-missing", "global-error"]);
  });

  test("a missing browser is found in a test's error", () => {
    const message = "Error: browserType.launch: Executable doesn't exist at /ms-playwright/chromium-1/chrome\nrun npx playwright install";
    const facts = runFacts(report([failed("a.spec.ts", message)]));
    assert.deepEqual(facts.map((f) => [f.id, f.quote]), [
      ["browser-missing", "Error: browserType.launch: Executable doesn't exist at /ms-playwright/chromium-1/chrome"],
    ]);
  });

  test("an ordinary failed run has no run facts, and dropped groups are stated", () => {
    assert.deepEqual(runFacts(report([failed("a.spec.ts", "Error: boom")])), []);
    assert.deepEqual(runFacts(report([]), { groups: 2, tests: 3 }), [
      { id: "groups-dropped", text: "2 more failure group(s) with 3 test(s) were over the limit and weren't investigated." },
    ]);
  });
});
