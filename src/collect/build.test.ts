// From a saved run to a bundle on disk: the HTML report reader, the builder, and what
// opening the bundle gives back.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BundleError, BundlePathError, openBundle, resolveInside } from "../bundle/bundle.ts";
import { buildBundle, BuildError, findReport } from "./build.ts";
import { readHtmlReport, ReportError } from "./htmlReport.ts";
import { writeClone, writeSavedRun, type Clone } from "../testing/savedRun.ts";

let tmp = "";
let run = "";
let clone: Clone;
let n = 0;
const fresh = () => join(tmp, `out-${n++}`);

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "cfi-build-"));
  clone = writeClone(join(tmp, "clone"));
  run = join(tmp, "run");
  mkdirSync(run);
  writeSavedRun(run, { commit: clone.head, baseCommit: clone.base });
});
after(() => rmSync(tmp, { recursive: true, force: true }));

describe("readHtmlReport", () => {
  test("finds the report's folder, not the trace viewer's", () => {
    assert.equal(findReport(run), join(run, "artifact", "playwright-report"));
    assert.equal(findReport(join(tmp, "clone")), undefined);
  });

  test("returns only tests that failed, with every attempt", () => {
    const { report, ci } = readHtmlReport(join(findReport(run)!, "index.html"));
    assert.deepEqual(report.stats, { total: 5, expected: 2, unexpected: 2, flaky: 1, skipped: 0 });
    assert.deepEqual(
      report.tests.map((t) => [t.file, t.title, t.project, t.outcome, t.attempts.map((a) => a.status).join()]),
      [
        ["checkout.spec.ts", "shows the order total", "chromium", "flaky", "failed,passed"],
        ["visual.spec.ts", "matches its screenshot", "visual", "unexpected", "failed,failed,failed"],
        ["visual.spec.ts", "matches its screenshot", "visual", "unexpected", "failed,failed,failed"],
      ],
    );
    assert.deepEqual(ci, {
      commit: "c".repeat(40),
      baseCommit: clone.base,
      prNumber: 7,
      prTitle: "Round totals to cents",
      runUrl: "https://github.com/example-org/shop/actions/runs/1001",
    });
  });

  test("removes terminal color codes from errors and keeps steps, with the failed one marked", () => {
    const [flaky] = readHtmlReport(join(findReport(run)!, "index.html")).report.tests;
    const attempt = flaky!.attempts[0]!;
    assert.match(attempt.errors[0]!.message, /^Error: expect\(locator\)\.toHaveText\(expected\) failed\n/);
    assert.doesNotMatch(attempt.errors[0]!.message, /\u001b/);
    assert.deepEqual(
      attempt.steps.map((s) => [s.title, s.failed, s.location, s.steps.length]),
      [
        ["Before Hooks", false, undefined, 1],
        ["Click", false, "checkout.spec.ts:13:20", 0],
        ['Expect "toHaveText"', true, "checkout.spec.ts:14:38", 0],
      ],
    );
  });

  test("names only attachment files of the form data/<hash>.<ext>", () => {
    const html = readHtmlReport(join(findReport(run)!, "index.html"));
    assert.equal(html.attachmentFiles.length, 5);
    assert.ok(html.attachmentFiles.every((f) => /^data\/a+\d\.(zip|md|png)$/.test(f)));
    const sneaky = html.report.tests[0]!.attempts[0]!.attachments.find((a) => a.name === "sneaky");
    assert.deepEqual(sneaky, { name: "sneaky", contentType: "text/plain" });
  });

  test("says so when the page isn't a report", () => {
    const page = join(tmp, "plain.html");
    writeFileSync(page, "<html></html>");
    assert.throws(() => readHtmlReport(page), ReportError);
  });
});

describe("buildBundle", () => {
  test("writes the whole bundle from a saved run and a clone", () => {
    const out = fresh();
    const result = buildBundle({ savedRun: run, out, clone: clone.dir });
    assert.deepEqual(result.missing, []);
    assert.equal(result.failedTests, 3);
    assert.equal(result.attachments, 5);
    assert.deepEqual(readdirSync(out).sort(), ["attachments", "bundle.json", "diff.patch", "job.log", "pr.json", "report.json", "source"]);

    const bundle = openBundle(out);
    assert.deepEqual(bundle.manifest, {
      version: 1,
      repo: "example-org/shop",
      images: false,
      runId: "1001",
      runUrl: "https://github.com/example-org/shop/actions/runs/1001",
      runStartedAt: "2026-01-05T09:58:00Z",
      commit: clone.head,
      baseCommit: clone.base,
    });
    assert.deepEqual(bundle.pr, { number: 7, title: "Round totals to cents", body: "Totals were off by a cent." });
    assert.equal(bundle.report.tests.length, 3);
  });

  test("the source is the failing commit's tracked files, with no .git", () => {
    const out = fresh();
    buildBundle({ savedRun: run, out, clone: clone.dir });
    assert.deepEqual(readdirSync(join(out, "source")).sort(), ["README.md", "src", "tests"]);
    assert.match(readFileSync(join(out, "source", "src", "total.ts"), "utf8"), /Math\.round/);
    assert.ok(!existsSync(join(out, "source", ".git")));
  });

  test("the diff is what the PR changed since its base", () => {
    const out = fresh();
    buildBundle({ savedRun: run, out, clone: clone.dir });
    const diff = readFileSync(join(out, "diff.patch"), "utf8");
    assert.match(diff, /^diff --git a\/src\/cart\.ts b\/src\/cart\.ts$/m);
    assert.match(diff, /^\+export const total = \(cents: number\) => Math\.round\(cents\) \/ 100;$/m);
  });

  test("the clone's diff wins over the report's own, which is used when there's no clone", () => {
    const withDiff = join(tmp, "run-with-diff");
    mkdirSync(withDiff);
    writeSavedRun(withDiff, { commit: clone.head, baseCommit: clone.base, gitDiff: "diff --git a/x b/x\n+from the runner\n" });
    const both = fresh();
    buildBundle({ savedRun: withDiff, out: both, clone: clone.dir });
    assert.match(readFileSync(join(both, "diff.patch"), "utf8"), /^diff --git a\/src\/cart\.ts/);
    const only = fresh();
    const result = buildBundle({ savedRun: withDiff, out: only });
    assert.equal(readFileSync(join(only, "diff.patch"), "utf8"), "diff --git a/x b/x\n+from the runner\n");
    assert.deepEqual(result.missing, ["source (no clone given)"]);
  });

  test("says so when the report's diff was cut by Playwright and there's no clone for a whole one", () => {
    const cut = join(tmp, "run-cut-diff");
    mkdirSync(cut);
    writeSavedRun(cut, { gitDiff: "diff --git a/x b/x\n" + "+".repeat(100_000 - 19) });
    assert.match(buildBundle({ savedRun: cut, out: fresh() }).missing.join("\n"), /the end of the diff \(the report's own stops at 100000 characters/);
  });

  test("copies the attachments the report names and nothing else from the artifact", () => {
    const out = fresh();
    buildBundle({ savedRun: run, out, clone: clone.dir });
    assert.equal(readdirSync(join(out, "attachments")).length, 5);
    const attachments = openBundle(out).report.tests[0]!.attempts[0]!.attachments;
    assert.deepEqual(
      attachments.map((a) => a.file),
      ["attachments/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1.zip", "attachments/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2.md", undefined],
    );
  });

  test("says what a thin bundle lacks instead of failing", () => {
    const thin = join(tmp, "run-thin");
    mkdirSync(thin);
    writeSavedRun(thin, { log: false, pr: false });
    rmSync(join(thin, "artifact", "playwright-report", "data", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1.zip"));
    const out = fresh();
    const result = buildBundle({ savedRun: thin, out });
    assert.equal(result.missing.length, 5);
    assert.match(result.missing.join("\n"), /attachment data\/a+1\.zip/);
    assert.match(result.missing.join("\n"), /job log/);
    assert.match(result.missing.join("\n"), /PR description/);
    assert.match(result.missing.join("\n"), /^diff /m);
    assert.match(result.missing.join("\n"), /source \(no clone given\)/);
    const bundle = openBundle(out);
    assert.deepEqual(bundle.pr, { number: 7, title: "Round totals to cents", body: "" });
    assert.equal(bundle.report.tests[0]!.attempts[0]!.attachments[0]!.file, undefined);
    assert.ok(!bundle.has("source"));
  });

  test("refuses to write into a folder that already has files, or from a folder that isn't a saved run", () => {
    assert.throws(() => buildBundle({ savedRun: run, out: run }), BuildError);
    assert.throws(() => buildBundle({ savedRun: clone.dir, out: fresh() }), /no readable run\.json/);
  });

  test("a commit the clone doesn't have is an error, not an empty source", () => {
    const other = join(tmp, "run-other");
    mkdirSync(other);
    writeSavedRun(other, { commit: "d".repeat(40), baseCommit: clone.base });
    assert.throws(() => buildBundle({ savedRun: other, out: fresh(), clone: clone.dir }), /git (diff|archive) failed/);
  });
});

describe("paths inside a bundle", () => {
  let out = "";
  before(() => {
    out = fresh();
    buildBundle({ savedRun: run, out, clone: clone.dir });
    writeFileSync(join(tmp, "outside.txt"), "outside the bundle");
    symlinkSync(join(tmp, "outside.txt"), join(out, "source", "link-out"));
    symlinkSync(tmp, join(out, "source", "dir-out"));
    symlinkSync(join(out, "source", "README.md"), join(out, "source", "link-in"));
  });

  test("resolves files inside it, a symlink that stays inside included", () => {
    assert.equal(readFileSync(resolveInside(out, "source/README.md"), "utf8"), "# Shop\n");
    assert.equal(readFileSync(resolveInside(out, "source/src/../link-in"), "utf8"), "# Shop\n");
  });

  for (const path of [
    "../outside.txt",
    "source/../../outside.txt",
    "source/link-out",
    "source/dir-out/outside.txt",
    "/etc/hosts",
    "C:\\Windows\\win.ini",
    "source/\0README.md",
    "source/nope.txt",
  ]) {
    test(`refuses ${JSON.stringify(path)}`, () => {
      assert.throws(() => resolveInside(out, path), BundlePathError);
    });
  }

  test("refuses an absolute path even when it points inside the bundle: paths are relative to it", () => {
    assert.throws(() => resolveInside(out, join(out, "source", "README.md")), BundlePathError);
  });

  test("refuses a folder that isn't a bundle, and a bundle from a newer version", () => {
    assert.throws(() => openBundle(clone.dir), BundleError);
    const newer = fresh();
    buildBundle({ savedRun: run, out: newer });
    writeFileSync(join(newer, "bundle.json"), JSON.stringify({ version: 2, repo: "x", images: false }));
    assert.throws(() => openBundle(newer), /version 2 isn't supported/);
  });
});
