// From a saved run to a bundle on disk: the HTML report reader, the builder, and what
// opening the bundle gives back.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BundleError, BundlePathError, openBundle, resolveInside } from "../bundle/bundle.ts";
import { buildBundle, BuildError, findReport, findTestDir } from "./build.ts";
import { readHtmlReport, ReportError } from "./htmlReport.ts";
import { gitIn, writeClone, writeSavedRun, type Clone } from "../testing/savedRun.ts";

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
        ["Click", false, "pages/CheckoutPage.ts:13:20", 0],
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
    assert.throws(() => buildBundle({ savedRun: clone.dir, out: fresh() }), /has no run\.json: it isn't a saved run/);
  });

  test("a damaged report, run.json or pr.json is a BuildError that names it, not a crash", () => {
    const copy = (name: string): string => {
      const dir = join(tmp, name);
      cpSync(run, dir, { recursive: true });
      return dir;
    };
    const cut = copy("run-cut-report");
    const index = join(cut, "artifact", "playwright-report", "index.html");
    writeFileSync(index, readFileSync(index, "utf8").slice(0, 400));
    assert.throws(() => buildBundle({ savedRun: cut, out: fresh() }), (e) => e instanceof BuildError && /embedded data is damaged .*cut short/.test(e.message));
    const badRun = copy("run-bad-run-json");
    writeFileSync(join(badRun, "run.json"), "[1, 2");
    assert.throws(() => buildBundle({ savedRun: badRun, out: fresh() }), (e) => e instanceof BuildError && /run\.json isn't a readable JSON object/.test(e.message));
    const badPr = copy("run-bad-pr-json");
    writeFileSync(join(badPr, "pr.json"), "<html>rate limited</html>");
    assert.throws(() => buildBundle({ savedRun: badPr, out: fresh() }), (e) => e instanceof BuildError && /pr\.json isn't a readable JSON object/.test(e.message));
  });

  test("a run with more than one report is refused, since the failures may be in any of them", () => {
    const sharded = join(tmp, "run-sharded");
    cpSync(run, sharded, { recursive: true });
    cpSync(join(sharded, "artifact"), join(sharded, "artifact-2"), { recursive: true });
    assert.throws(() => buildBundle({ savedRun: sharded, out: fresh() }), /has 2 Playwright reports.*merge-reports.*artifact\/playwright-report, .*artifact-2\/playwright-report/);
  });

  test("names the report's files from the repo's root, so they can be read from the source", () => {
    const out = fresh();
    buildBundle({ savedRun: run, out, clone: clone.dir });
    const { tests } = openBundle(out).report;
    assert.deepEqual(tests.map((t) => t.file), ["tests/checkout.spec.ts", "tests/visual.spec.ts", "tests/visual.spec.ts"]);
    assert.deepEqual(tests[0]!.attempts[0]!.steps.map((s) => s.location), [undefined, "tests/pages/CheckoutPage.ts:13:20", "tests/checkout.spec.ts:14:38"]);
    for (const file of ["tests/checkout.spec.ts", "tests/pages/CheckoutPage.ts"]) assert.ok(existsSync(join(out, "source", file)));
    // Without the source there's nothing to find them in: the names stay the report's.
    const bare = fresh();
    buildBundle({ savedRun: run, out: bare });
    assert.equal(openBundle(bare).report.tests[0]!.file, "checkout.spec.ts");
  });

  test("findTestDir is the one folder that has every failed spec file, or nothing", () => {
    const tracked = new Set(["README.md", "tests/e2e/a.spec.ts", "tests/e2e/b.spec.ts", "tests/unit/a.spec.ts", "c.spec.ts"]);
    assert.equal(findTestDir(tracked, ["a.spec.ts", "b.spec.ts"]), "tests/e2e/");
    assert.equal(findTestDir(tracked, ["a.spec.ts"]), undefined, "two folders have it");
    assert.equal(findTestDir(tracked, ["c.spec.ts"]), "");
    assert.equal(findTestDir(tracked, ["e2e/a.spec.ts", "unit/a.spec.ts"]), "tests/");
    assert.equal(findTestDir(tracked, ["zzz.spec.ts"]), undefined);
    assert.equal(findTestDir(tracked, []), undefined);
    assert.equal(findTestDir(new Set(["xa.spec.ts"]), ["a.spec.ts"]), undefined, "a longer file name isn't a folder");
  });

  test("says so when it can't tell where the spec files are", () => {
    const elsewhere = join(tmp, "run-elsewhere");
    mkdirSync(elsewhere);
    writeSavedRun(elsewhere, {
      commit: clone.head,
      baseCommit: clone.base,
      extraTests: [{ testId: "x", title: "t", outcome: "unexpected", location: { file: "gone.spec.ts", line: 1, column: 1 }, results: [] }],
    });
    const out = fresh();
    assert.match(buildBundle({ savedRun: elsewhere, out, clone: clone.dir }).missing.join("\n"), /^where the spec files are in the source/);
    assert.equal(openBundle(out).report.tests[0]!.file, "checkout.spec.ts");
  });

  test("says so when the repo's export rules leave tracked files out of the source", () => {
    const withRules = writeClone(join(tmp, "clone-export-ignore"), {
      ".gitattributes": "fixtures/ export-ignore\n",
      "fixtures/data.json": "{}\n",
    });
    const saved = join(tmp, "run-export-ignore");
    mkdirSync(saved);
    writeSavedRun(saved, { commit: withRules.head, baseCommit: withRules.base });
    const out = fresh();
    const result = buildBundle({ savedRun: saved, out, clone: withRules.dir });
    assert.deepEqual(result.missing, ["1 source file(s) the repo's export rules leave out of an archive, such as fixtures/data.json"]);
    assert.ok(!existsSync(join(out, "source", "fixtures")));
  });

  test("says so when the PR was tested merged into a base that had moved on", () => {
    const moved = writeClone(join(tmp, "clone-moved"));
    gitIn(moved.dir, "checkout", "-q", "-b", "newer-base", moved.base);
    writeFileSync(join(moved.dir, "README.md"), "# Shop, renamed on the base\n");
    gitIn(moved.dir, "commit", "-q", "-am", "base moves on");
    const newBase = gitIn(moved.dir, "rev-parse", "HEAD");
    const saved = join(tmp, "run-moved");
    mkdirSync(saved);
    // The report still names the base the PR started from. Only the tested merge's
    // parents show where the base branch really was.
    writeSavedRun(saved, { commit: moved.head, baseCommit: moved.base, mergeParents: [newBase, moved.head] });
    const out = fresh();
    const result = buildBundle({ savedRun: saved, out, clone: moved.dir });
    assert.deepEqual(result.missing, ["the base branch's newer changes (the PR was tested merged into a base that had moved on; the source and the diff are the PR's own)"]);
    assert.equal(openBundle(out).manifest.baseMoved, true);
    assert.equal(openBundle(out).manifest.baseCommit, newBase);
    // The diff is still only what the PR changed: not the base's change, reversed.
    assert.doesNotMatch(readFileSync(join(out, "diff.patch"), "utf8"), /README/);
    // And a base the PR was cut from directly isn't flagged.
    const plain = fresh();
    buildBundle({ savedRun: run, out: plain, clone: clone.dir });
    assert.equal(openBundle(plain).manifest.baseMoved, undefined);
  });

  test("a tested base the clone doesn't have still builds, from where the PR started, and says so", () => {
    const absent = "d".repeat(40);
    const saved = join(tmp, "run-base-absent");
    mkdirSync(saved);
    writeSavedRun(saved, { commit: clone.head, baseCommit: clone.base, mergeParents: [absent, clone.head] });
    const out = fresh();
    const result = buildBundle({ savedRun: saved, out, clone: clone.dir });
    assert.deepEqual(result.missing, ["the base branch's newer changes (the PR was tested merged into dddddddddddd, which the clone doesn't have; fetch the base branch and build again)"]);
    const { manifest } = openBundle(out);
    assert.equal(manifest.baseCommit, clone.base);
    assert.equal(manifest.baseMoved, true);
    assert.match(readFileSync(join(out, "diff.patch"), "utf8"), /^diff --git a\/src\/cart\.ts/m);
  });

  test("a rename, and a file name outside ASCII, read the same whatever the builder's git config", () => {
    const made = writeClone(join(tmp, "clone-config"));
    gitIn(made.dir, "mv", "README.md", "LISEZ-MOI.md");
    writeFileSync(join(made.dir, "café.txt"), "au lait\n");
    gitIn(made.dir, "add", "-A");
    gitIn(made.dir, "commit", "-q", "-m", "rename and add");
    const head = gitIn(made.dir, "rev-parse", "HEAD");
    for (const [key, value] of [["diff.renames", "false"], ["core.quotePath", "false"], ["diff.interHunkContext", "50"], ["diff.submodule", "log"], ["diff.suppressBlankEmpty", "true"]] as const) {
      gitIn(made.dir, "config", key, value);
    }
    const saved = join(tmp, "run-config");
    mkdirSync(saved);
    writeSavedRun(saved, { commit: head, baseCommit: made.base });
    const out = fresh();
    buildBundle({ savedRun: saved, out, clone: made.dir });
    const diff = readFileSync(join(out, "diff.patch"), "utf8");
    assert.match(diff, /^diff --git a\/README\.md b\/LISEZ-MOI\.md\nsimilarity index 100%\nrename from README\.md\nrename to LISEZ-MOI\.md$/m);
    assert.match(diff, /^diff --git "a\/caf\\303\\251\.txt" "b\/caf\\303\\251\.txt"$/m);
  });

  test("a run that checked out the PR's head itself had no merge to miss", () => {
    const saved = join(tmp, "run-head-itself");
    mkdirSync(saved);
    writeSavedRun(saved, { commit: clone.head, baseCommit: clone.base, testedCommit: clone.head, mergeParents: [clone.base] });
    const out = fresh();
    assert.deepEqual(buildBundle({ savedRun: saved, out, clone: clone.dir }).missing, []);
    assert.equal(openBundle(out).manifest.baseCommit, clone.base);
  });

  test("the source has the commit's own line endings, whatever the clone's git config says", () => {
    const made = writeClone(join(tmp, "clone-crlf"));
    gitIn(made.dir, "config", "core.autocrlf", "true");
    const saved = join(tmp, "run-crlf");
    mkdirSync(saved);
    writeSavedRun(saved, { commit: made.head, baseCommit: made.base });
    const out = fresh();
    buildBundle({ savedRun: saved, out, clone: made.dir });
    assert.equal(readFileSync(join(out, "source", "README.md"), "utf8"), "# Shop\n");
  });

  test("a step's file outside the repo keeps the report's name for it", () => {
    const saved = join(tmp, "run-outside-step");
    mkdirSync(saved);
    const steps = ["../../shared/login.ts", "../src/total.ts"].map((file) => ({ title: "s", duration: 1, steps: [], location: { file, line: 1, column: 2 } }));
    writeSavedRun(saved, {
      commit: clone.head,
      baseCommit: clone.base,
      extraTests: [{ testId: "x", title: "t", outcome: "unexpected", location: { file: "checkout.spec.ts", line: 1, column: 1 }, results: [{ status: "failed", steps }] }],
    });
    const out = fresh();
    buildBundle({ savedRun: saved, out, clone: clone.dir });
    const added = openBundle(out).report.tests.find((t) => t.id === "x")!;
    assert.deepEqual(added.attempts[0]!.steps.map((s) => s.location), ["../../shared/login.ts:1:2", "src/total.ts:1:2"]);
  });

  test("without the tested merge it can't tell whether the base moved, and says so", () => {
    const saved = join(tmp, "run-no-merge");
    mkdirSync(saved);
    writeSavedRun(saved, { commit: clone.head, baseCommit: clone.base, mergeParents: false });
    assert.deepEqual(buildBundle({ savedRun: saved, out: fresh(), clone: clone.dir }).missing, [
      "whether the base branch had moved on (no merge.json for the commit CI tested; `cfi fetch-pr` saves it)",
    ]);
    // Parents that don't include the run's head say nothing about it either.
    const other = join(tmp, "run-other-merge");
    mkdirSync(other);
    writeSavedRun(other, { commit: clone.head, baseCommit: clone.base, mergeParents: ["e".repeat(40), "f".repeat(40)] });
    assert.match(buildBundle({ savedRun: other, out: fresh(), clone: clone.dir }).missing.join("\n"), /^whether the base branch had moved on/);
  });

  test("the diff has a/ and b/ prefixes whatever the clone's git config says", () => {
    const configured = writeClone(join(tmp, "clone-noprefix"));
    gitIn(configured.dir, "config", "diff.noprefix", "true");
    gitIn(configured.dir, "config", "diff.mnemonicPrefix", "true");
    const saved = join(tmp, "run-noprefix");
    mkdirSync(saved);
    writeSavedRun(saved, { commit: configured.head, baseCommit: configured.base });
    const out = fresh();
    buildBundle({ savedRun: saved, out, clone: configured.dir });
    assert.match(readFileSync(join(out, "diff.patch"), "utf8"), /^diff --git a\/src\/cart\.ts b\/src\/cart\.ts\n[\s\S]*\n\+\+\+ b\/src\/cart\.ts$/m);
  });

  test("a commit the clone doesn't have is an error, not an empty source", () => {
    const other = join(tmp, "run-other");
    mkdirSync(other);
    writeSavedRun(other, { commit: "d".repeat(40), baseCommit: clone.base });
    assert.throws(() => buildBundle({ savedRun: other, out: fresh(), clone: clone.dir }), /git (diff|archive) failed/);
  });

  test("a build that fails leaves nothing behind, so the same command works once the cause is fixed", () => {
    const saved = join(tmp, "run-retry");
    mkdirSync(saved);
    writeSavedRun(saved, { commit: "d".repeat(40), baseCommit: clone.base });
    const absent = fresh();
    assert.throws(() => buildBundle({ savedRun: saved, out: absent, clone: clone.dir }), BuildError);
    assert.ok(!existsSync(absent));
    // A folder that was there already stays, empty as it was.
    const empty = fresh();
    mkdirSync(empty);
    assert.throws(() => buildBundle({ savedRun: saved, out: empty, clone: clone.dir }), BuildError);
    assert.deepEqual(readdirSync(empty), []);
    // One with files in it is refused before anything is written, and keeps them.
    const used = fresh();
    mkdirSync(used);
    writeFileSync(join(used, "notes.txt"), "mine");
    assert.throws(() => buildBundle({ savedRun: saved, out: used, clone: clone.dir }), /exists and isn't empty/);
    assert.equal(readFileSync(join(used, "notes.txt"), "utf8"), "mine");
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
    const newReport = fresh();
    buildBundle({ savedRun: run, out: newReport });
    writeFileSync(join(newReport, "report.json"), JSON.stringify({ version: 2, tests: [] }));
    assert.throws(() => openBundle(newReport), /report version 2 isn't supported/);
  });

  test("screenshots are on only for a manifest that says exactly true", () => {
    const edited = fresh();
    buildBundle({ savedRun: run, out: edited, images: true });
    assert.equal(openBundle(edited).manifest.images, true);
    for (const value of ["false", "true", 1, {}, null]) {
      writeFileSync(join(edited, "bundle.json"), JSON.stringify({ version: 1, repo: "x", images: value }));
      assert.equal(openBundle(edited).manifest.images, false, JSON.stringify(value));
    }
  });
});
