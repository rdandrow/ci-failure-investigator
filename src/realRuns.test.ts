// The six real failed runs in private/real-runs/ (docs/PLAN.md, "Real failures"), end to
// end: each becomes a bundle, and every tool returns correct output from it, with
// Playwright's real trace command. It needs those downloads and local clones of the two
// repos beside this one, so it runs only on the owner's machine: elsewhere (CI included)
// every test here is skipped, and says so.
//
// Nothing here looks at a label: a run's expected cause is not part of its bundle.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runTool, type ToolContext } from "./agent/tools.ts";
import { openBundle } from "./bundle/bundle.ts";
import { buildBundle } from "./collect/build.ts";
import { groupFacts, runFacts } from "./rules/facts.ts";
import { groupFailures } from "./rules/group.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const runsDir = join(root, "private", "real-runs");

interface Expected {
  run: string;
  tests: number;
  intermittent: "yes" | "no";
  signature: string;
  /** A line the failed action has in the trace's action list. */
  failedAction: RegExp;
  /** Which screenshots the first test has: none, or a visual comparison's three. */
  screenshots: boolean;
  specFile: string;
}

const visual = "Error: expect(page).toHaveScreenshot(expected) failed";
const exportTest = "Error: expect(locator).toContainText(expected) failed | Locator: getByRole('status')";
const RUNS: Expected[] = [
  { run: "portfolio-48229228673", tests: 20, intermittent: "no", signature: "Error: A snapshot doesn't exist at <path>", failedAction: /Expect "toHaveScreenshot\(home-light-desktop\.png\)" .* ✗$/m, screenshots: false, specFile: "tests/e2e/visual.spec.ts" },
  { run: "portfolio-48589923629", tests: 8, intermittent: "no", signature: visual, failedAction: /Expect "toHaveScreenshot\(home-light-desktop\.png\)" .* ✗$/m, screenshots: true, specFile: "tests/e2e/visual.spec.ts" },
  { run: "portfolio-48958033632", tests: 12, intermittent: "no", signature: visual, failedAction: /Expect "toHaveScreenshot\(home-light-desktop\.png\)" .* ✗$/m, screenshots: true, specFile: "tests/e2e/visual.spec.ts" },
  { run: "portfolio-50429321215", tests: 8, intermittent: "no", signature: visual, failedAction: /Expect "toHaveScreenshot\(home-light-desktop\.png\)" .* ✗$/m, screenshots: true, specFile: "tests/e2e/visual.spec.ts" },
  { run: "qa-evidence-toolkit-49136660820", tests: 1, intermittent: "yes", signature: exportTest, failedAction: /Expect "toContainText" +5\.0s {2}✗$/m, screenshots: false, specFile: "apps/desktop/e2e-desktop/shell.spec.ts" },
  { run: "qa-evidence-toolkit-49635139829", tests: 1, intermittent: "yes", signature: exportTest, failedAction: /Expect "toContainText" +5\.0s {2}✗$/m, screenshots: false, specFile: "apps/desktop/e2e-desktop/shell.spec.ts" },
];

const cloneOf = (run: string): string => join(root, "..", run.replace(/-\d+$/, ""));
const missing = !existsSync(runsDir)
  ? "private/real-runs/ isn't here"
  : RUNS.map((r) => cloneOf(r.run)).find((c) => !existsSync(c)) !== undefined
    ? "a clone of the run's repo isn't beside this one"
    : false;

describe("the six real runs", { skip: missing }, () => {
  let tmp = "";
  before(() => {
    tmp = mkdtempSync(join(tmpdir(), "cfi-real-"));
  });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  test("the list above is every saved run", () => {
    assert.deepEqual(readdirSync(runsDir).filter((n) => !n.startsWith(".")).sort(), RUNS.map((r) => r.run).sort());
  });

  for (const expected of RUNS) {
    describe(expected.run, () => {
      let ctx: ToolContext;
      const text = (name: string, input: unknown = {}): string => {
        const out = runTool(ctx, name, input);
        assert.equal(out.isError, undefined, `${name}: ${out.text}`);
        return out.text;
      };

      before(() => {
        const out = join(tmp, expected.run);
        const result = buildBundle({ savedRun: join(runsDir, expected.run), out, clone: cloneOf(expected.run), images: true });
        assert.deepEqual(result.missing, [], "the bundle is complete");
        const bundle = openBundle(out);
        ctx = { bundle, group: groupFailures(bundle.report).groups[0]!, workDir: join(tmp, "work") };
      });

      test("becomes a whole bundle: one failure group, the PR text of the time, the source with no .git", () => {
        const { groups, dropped } = groupFailures(ctx.bundle.report);
        assert.deepEqual(dropped, { groups: 0, tests: 0 });
        assert.deepEqual(
          groups.map((g) => [g.tests.length, g.intermittent, g.signature]),
          [[expected.tests, expected.intermittent, expected.signature]],
        );
        assert.match(ctx.bundle.manifest.repo, /^[\w-]+\/[\w-]+$/);
        assert.ok(ctx.bundle.pr && ctx.bundle.pr.body.length > 100, "the PR has a description");
        assert.ok(ctx.bundle.has("source") && !ctx.bundle.has("source/.git"));
        assert.ok(ctx.bundle.has(`source/${expected.specFile}`));
        const saved = JSON.parse(readFileSync(join(runsDir, expected.run, "pr.json"), "utf8")) as { body: string };
        assert.equal(ctx.bundle.pr.body, saved.body);
      });

      test("the rules settle the retries, and find no setup fault in a run that had none", () => {
        assert.deepEqual(runFacts(ctx.bundle.report), []);
        const [retries, intermittent] = groupFacts(ctx.group);
        assert.match(retries!.text, expected.intermittent === "yes" ? /1 test\(s\): failed, then passed\.$/ : /test\(s\): failed, then failed, then failed\.$/);
        assert.match(intermittent!.text, new RegExp(`^Intermittent: ${expected.intermittent} `));
      });

      test("get_failure shows the error, the steps and every test of the group", () => {
        const out = text("get_failure");
        assert.match(out, new RegExp(`^Failure group 1: ${expected.tests} test\\(s\\) in `));
        assert.match(out, /^Test 1, attempt 1 \(failed\)/m);
        // Every file it names is a path read_file takes: from the repo's root.
        assert.match(out, new RegExp(`^ {2}1\\. .* \\(${expected.specFile.replace(/[.]/g, "\\.")}:\\d+\\) attempts: `, "m"));
        const named = [...out.matchAll(/ {2}(\S+\.ts):\d+:\d+$/gm)].map((m) => m[1]!);
        assert.ok(named.length > 0);
        for (const file of new Set(named)) assert.equal(runTool(ctx, "read_file", { path: file, end_line: 1 }).isError, undefined, file);
        assert.match(out, /\n {2}✗ Expect "to/);
        assert.doesNotMatch(out, /\u001b/);
      });

      test("the trace tools read the real trace: actions with the failed one marked, console and requests", () => {
        assert.match(text("list_actions"), /^ {5}# Time {7}Action +Duration$/m);
        assert.match(text("list_actions", { errors_only: true }), expected.failedAction);
        assert.match(text("get_console"), /No console entries|# Time/);
        const requests = text("get_requests");
        assert.match(requests, /^ {5}# Start {5}Method {3}Status {3}Name/m);
        assert.match(requests, / GET {6}200 /);
        assert.match(text("get_requests", { failed_only: true }), /No network requests|Status/);
      });

      test("get_page_state is the accessibility tree, without the file's instructions to a model", () => {
        const out = text("get_page_state");
        assert.match(out, /^Test 1, attempt \d \(failed\), the (?:page's accessibility tree|accessibility tree saved with the failed check\. .*):\n- /);
        assert.doesNotMatch(out, /# Instructions|Explain why|best practices/);
      });

      test("view_screenshot returns the comparison's images where the run has them", () => {
        if (!expected.screenshots) {
          assert.match(runTool(ctx, "view_screenshot", {}).text, /^Error: no screenshot was saved for test 1/);
          return;
        }
        for (const which of ["diff", "expected", "actual"]) {
          const out = runTool(ctx, "view_screenshot", { which });
          assert.match(out.text, new RegExp(`home-light-desktop-${which}\\.png \\(${which}\\)`));
          assert.equal(out.image?.mediaType, "image/png");
          assert.equal(readFileSync(out.image!.file).readUInt32BE(0), 0x89504e47);
        }
      });

      test("get_diff, read_file and search_code read the PR's changes and the source at the failing commit", () => {
        const diff = text("get_diff");
        assert.match(diff, /^diff --git a\/|changed file\(s\):\n/);
        const spec = text("read_file", { path: expected.specFile, start_line: 1, end_line: 5 });
        assert.match(spec, new RegExp(`^${expected.specFile.replace(/[.]/g, "\\.")}, lines 1-5 of \\d+:\\n1 \\| `));
        assert.match(text("search_code", { query: "toHaveScreenshot(" }) + text("search_code", { query: "toContainText(" }), new RegExp(`${expected.specFile.split("/").pop()!.replace(/[.]/g, "\\.")}:\\d+: `));
      });
    });
  }
});
