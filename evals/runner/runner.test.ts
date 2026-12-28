// The case runner, with made-up runs in place of Docker.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBundle } from "../../src/bundle/bundle.ts";
import { CASES_DIR, CaseError, loadCase, loadCases, type Case } from "./case.ts";
import { checkCase, type CheckOptions } from "./check.ts";
import { checkEvidence } from "./evidence.ts";
import { writeFakeRun, type FakeTest } from "./fakeRun.ts";
import { machineEnv, type RunSuite } from "./machine.ts";
import { judgeWith, judgeWithout, type RunOutcome } from "./outcome.ts";

let tmp = "";
let n = 0;
const fresh = (): string => {
  const dir = join(tmp, String(n++));
  mkdirSync(dir);
  return dir;
};
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "cfi-runner-"));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

describe("loadCase", () => {
  let dir = "";
  beforeEach(() => {
    dir = fresh();
    cpSync(join(CASES_DIR, "shop-07"), join(dir, "shop-07"), { recursive: true });
  });
  const change = (name: string, by: (value: Record<string, unknown>) => void): void => {
    const file = join(dir, "shop-07", name);
    const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    by(value);
    writeFileSync(file, JSON.stringify(value));
  };
  const refused = (message: RegExp): void => {
    assert.throws(() => loadCase("shop-07", dir), (e) => e instanceof CaseError && message.test(e.message));
  };

  test("reads a whole case", () => {
    const c = loadCase("shop-07", dir);
    assert.equal(c.label.cause, "outdated_test");
    assert.equal(c.pr!.title, "Clearer words at checkout");
    assert.match(c.pr!.body, /^People told us /);
  });
  test("refuses an id that isn't one", () => assert.throws(() => loadCase("../shop-07", dir), CaseError));
  test("refuses a misspelled key", () => {
    change("case.json", (v) => (v.machin = {}));
    refused(/unknown key: machin/);
  });
  test("refuses an unknown cause", () => {
    change("label.json", (v) => (v.cause = "flaky"));
    refused(/unknown cause "flaky"/);
  });
  test("refuses a label with no evidence, unless it's unknown", () => {
    change("label.json", (v) => (v.evidence = []));
    refused(/needs evidence/);
    change("label.json", (v) => (v.cause = "unknown"));
    assert.equal(loadCase("shop-07", dir).label.cause, "unknown");
  });
  test("refuses evidence from a tool the agent doesn't have", () => {
    change("label.json", (v) => (v.evidence = [{ tool: "get_log", input: {}, contains: "text" }]));
    refused(/get_log/);
  });
  test("refuses a case with no harmless change", () => {
    rmSync(join(dir, "shop-07", "harmless.patch"));
    refused(/harmless\.patch/);
  });
  test("refuses a fault that's both in a patch and in the machine", () => {
    change("case.json", (v) => Object.assign(v, { fault: "machine", machine: { database: "stopped" } }));
    refused(/either in fault\.patch or in the machine/);
  });
  test("refuses a copy with a patch of its own, or one that removes nothing", () => {
    change("case.json", (v) => { delete v.fault; v.copyOf = "shop-01"; });
    refused(/something to remove/);
    change("case.json", (v) => (v.remove = ["diff"]));
    refused(/only case\.json and label\.json/);
  });
  test("refuses a copy whose label doesn't fail as its original does", () => {
    for (const id of ["shop-01", "shop-11"]) cpSync(join(CASES_DIR, id), join(dir, id), { recursive: true });
    assert.equal(loadCases(dir).length, 3);
    const file = join(dir, "shop-11", "label.json");
    writeFileSync(file, readFileSync(file, "utf8").replace('"intermittent": "no"', '"intermittent": "yes"'));
    assert.throws(() => loadCases(dir), /must match shop-01's/);
    writeFileSync(file, readFileSync(file, "utf8").replace('"intermittent": "yes"', '"intermittent": "no"').replace("a coupon takes", "a voucher takes"));
    assert.throws(() => loadCases(dir), /must match shop-01's/);
  });
  test("refuses a copy of a copy, or of nothing", () => {
    for (const id of ["shop-01", "shop-11"]) cpSync(join(CASES_DIR, id), join(dir, id), { recursive: true });
    cpSync(join(dir, "shop-11"), join(dir, "shop-12"), { recursive: true });
    for (const copyOf of ["shop-11", "shop-55"]) {
      writeFileSync(join(dir, "shop-12", "case.json"), JSON.stringify({ copyOf, remove: ["diff"] }));
      assert.throws(() => loadCases(dir), /must name a case that isn't a copy/, copyOf);
    }
  });
});

const run = (failed: Record<string, boolean> = {}, more: Partial<RunOutcome> = {}): RunOutcome => ({
  total: 15,
  failed: Object.entries(failed).map(([title, passedOnRetry]) => ({ title, passedOnRetry })),
  globalErrors: [],
  ...more,
});
const times = (count: number, r: RunOutcome): RunOutcome[] => Array.from({ length: count }, () => r);

describe("judging a case's runs", () => {
  test("without the fault, five clean runs are needed", () => {
    assert.deepEqual(judgeWithout(times(5, run())).problems, []);
    assert.match(judgeWithout(times(4, run())).problems.join(), /only 4 of 5/);
    assert.match(judgeWithout([...times(4, run()), run({ a: true })]).problems.join(), /run 5 failed: a/);
  });
  test("a run of no tests, or one with an error outside them, is never a pass", () => {
    assert.match(judgeWithout([...times(4, run()), run({}, { total: 0 })]).problems.join(), /run 5 ran no tests/);
    assert.match(judgeWithout([...times(4, run()), run({}, { globalErrors: ["Error: no server\nmore"] })]).problems.join(), /outside any test: Error: no server$/);
  });
  test("a steady fault fails all five runs, on every attempt", () => {
    assert.deepEqual(judgeWith("no", ["a"], times(5, run({ a: false }))), { problems: [], use: 0, settled: true });
    assert.match(judgeWith("no", ["a"], [...times(4, run({ a: false })), run()]).problems.join(), /run 5 passed: a/);
    assert.match(judgeWith("no", ["a"], [...times(4, run({ a: false })), run({ a: true })]).problems.join(), /passed on a retry: a/);
    assert.match(judgeWith("no", ["a"], times(4, run({ a: false }))).problems.join(), /only 4 of 5/);
  });
  test("every test a steady label names has to fail", () => {
    assert.match(judgeWith("no", ["a", "b"], times(5, run({ a: false }))).problems.join(), /passed: b/);
  });
  test("a failure the label doesn't name is a problem", () => {
    for (const intermittent of ["yes", "no"] as const) {
      assert.match(judgeWith(intermittent, ["a"], times(5, run({ a: false, b: false }))).problems.join(), /doesn't name: b/);
    }
  });
  test("an intermittent fault needs a clean run, and one whose retry passed for the bundle", () => {
    assert.deepEqual(judgeWith("yes", ["a"], [run({ a: false }), run(), run({ a: true })]), { problems: [], use: 2, settled: true });
    assert.equal(judgeWith("yes", ["a"], [run(), run()]).settled, false);
    assert.equal(judgeWith("yes", ["a"], [run({ a: true })]).settled, false);
    assert.match(judgeWith("yes", ["a"], times(20, run())).problems.join(), /none failed and then passed/);
    assert.match(judgeWith("yes", ["a"], times(20, run({ a: true }))).problems.join(), /none passed/);
  });
});

test("only what the case changes about the machine is passed to it", () => {
  assert.deepEqual(machineEnv({}), []);
  assert.deepEqual(machineEnv({ database: "stopped", carrierFailRate: 0.2 }), ["--env", "DATABASE=stopped", "--env", "CARRIER_FAIL_RATE=0.2"]);
});

describe("checkCase", () => {
  const c = loadCase("shop-07");
  const failing = (page = '- button "Buy now"', error = "Error: no such button"): FakeTest[] =>
    c.label.fails.map((title) => ({ title, attempts: ["failed", "failed", "failed"], page, error }));
  /** Fails the label's tests on a commit that has the fault, and passes on one that hasn't. */
  const suite = (withFault: () => FakeTest[], without: () => FakeTest[] = () => []): RunSuite => async (repo, commit, _machine, out) => {
    const views = execFileSync("git", ["-C", repo, "show", `${commit}:src/views.ts`], { encoding: "utf8" });
    writeFakeRun(out, views.includes("Buy now") ? withFault() : without());
  };
  const options = (runSuite: RunSuite): CheckOptions => ({ runSuite, jobs: 2, bundlesDir: join(fresh(), "bundles"), now: new Date("2026-01-05T10:00:00Z") });
  const check = async (target: Case, o: CheckOptions, original?: Case) => ({ ...(await checkCase(target, original, o)), bundle: join(o.bundlesDir, target.id) });

  test("a good case gets a record and a bundle named after the shop, not the case", async () => {
    const { problems, record, bundle } = await check(c, options(suite(failing)));
    assert.deepEqual(problems, []);
    assert.deepEqual([record.withoutFault, record.withFault, record.checkedOn], [{ runs: 5, failed: 0 }, { runs: 5, failed: 5 }, "2026-01-05"]);
    const opened = openBundle(bundle);
    assert.equal(opened.manifest.repo, "shop");
    assert.equal(opened.manifest.images, true);
    assert.equal(opened.report.tests[0]!.file, "tests/checkout.spec.ts");
    assert.equal(opened.pr!.title, c.pr!.title);
    assert.ok(opened.has("source/src/views.ts") && !opened.has("source/.git"));
    // Rule 4: nothing of the label or the case is in what the agent can read.
    const files = readdirSync(bundle, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
    assert.ok(files.length > 20);
    for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /shop-07|outdated_test|harmless|label\.json/, file);
  });

  test("a PR that fails without the fault stops there, with no bundle", async () => {
    const { problems, record, bundle } = await check(c, options(suite(failing, () => [{ title: "other", attempts: ["failed", "passed"] }])));
    assert.match(problems.join(), /without the fault, run 1 failed: other/);
    assert.equal(record.withFault, undefined);
    assert.equal(existsSync(bundle), false);
    assert.ok(existsSync(join(`${bundle}.rejected`, "without-0", "playwright-report", "index.html")), "its report is kept to look at");
  });

  test("evidence the bundle doesn't show is a problem, and the bundle is set aside", async () => {
    const { problems, bundle } = await check(c, options(suite(() => failing("- main"))));
    assert.match(problems.join(), /the evidence isn't in the bundle: get_page_state/);
    assert.deepEqual([existsSync(bundle), existsSync(`${bundle}.rejected`)], [false, true]);
  });

  test("a bundle that lacks something is a problem", async () => {
    const elsewhere = (): FakeTest[] => failing().map((t) => ({ ...t, file: "gone.spec.ts" }));
    assert.match((await check(c, options(suite(elsewhere)))).problems.join(), /the bundle is missing: where the spec files are/);
  });

  test("a bundle with no failure group, or whose retries disagree with the label, is a problem", async () => {
    const { bundle } = await check(c, options(suite(failing)));
    const label = { ...c.label, evidence: [] };
    assert.deepEqual(checkEvidence(bundle, label, fresh()), []);
    assert.match(checkEvidence(bundle, { ...label, intermittent: "yes" }, fresh()).join(), /group 1 is intermittent: no, and the label says yes/);
    const file = join(bundle, "report.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), tests: [] }));
    assert.match(checkEvidence(bundle, label, fresh()).join(), /no failure group/);
  });

  test("a bundle that repeats the label's words is a problem", async () => {
    const { problems } = await check(c, options(suite(() => failing(undefined, `Error: ${c.label.fault}`))));
    assert.match(problems.join(), /report\.json holds /);
  });

  test("a copy loses what it says, and is refused while the evidence is still there", async () => {
    const o = options(suite(() => failing()));
    await check(c, o);
    const label = { ...c.label, cause: "unknown" as const, evidence: [] };
    const copy = (remove: Case["file"]["remove"]): Case => ({ id: "shop-98", dir: fresh(), file: { copyOf: c.id, remove: remove! }, label });
    const partly = await check(copy(["page_state"]), o, c);
    assert.match(partly.problems.join(), /still there: get_diff/);
    assert.doesNotMatch(partly.problems.join(), /get_page_state/);

    const whole = await check(copy(["page_state", "screenshot", "diff", "source", "pr_text", "log"]), o, c);
    assert.deepEqual(whole.problems, []);
    const opened = openBundle(whole.bundle);
    assert.deepEqual(opened.report.tests[0]!.attempts[0]!.attachments, []);
    for (const gone of ["diff.patch", "source", "pr.json", "job.log"]) assert.equal(opened.has(gone), false, gone);
    assert.deepEqual(execFileSync("ls", [join(whole.bundle, "attachments")], { encoding: "utf8" }), "");
  });

  test("a copy is refused when another tool still shows what was removed", async () => {
    const o = options(suite(() => failing(undefined, 'Error: waiting for button "Buy now"')));
    await check(c, o);
    const copy: Case = { id: "shop-98", dir: fresh(), file: { copyOf: c.id, remove: ["page_state", "diff"] }, label: { ...c.label, cause: "unknown", evidence: [] } };
    assert.match((await check(copy, o, c)).problems.join(), /still there: get_page_state/);
  });

  test("a copy needs its original's bundle first", async () => {
    const copy: Case = { id: "shop-98", dir: fresh(), file: { copyOf: c.id, remove: ["diff"] }, label: c.label };
    await assert.rejects(checkCase(copy, c, options(suite(() => []))), /check that first/);
    const o = options(suite(() => failing()));
    await check(c, o);
    // The original has changed since its bundle was built.
    const changed = { ...c, label: { ...c.label, fails: [...c.label.fails].reverse() } };
    await assert.rejects(checkCase(copy, changed, o), /check that first/);
  });
});
