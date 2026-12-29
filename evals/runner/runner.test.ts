// The case runner, with made-up runs in place of Docker.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLE_FILES, openBundle } from "../../src/bundle/bundle.ts";
import { CASES_DIR, CaseError, checkedWith, frozen, inputsHash, loadCase, loadCases, ROOT, type Case } from "./case.ts";
import { checkCase, type CheckOptions } from "./check.ts";
import { checkEvidence, findLeaks } from "./evidence.ts";
import { writeFakeRun, type FakeTest } from "./fakeRun.ts";
import { machineEnv, type RunSuite } from "./machine.ts";
import { judgeWith, judgeWithout, readOutcome, type RunOutcome } from "./outcome.ts";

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
  test("refuses an unknown label that names evidence", () => {
    change("label.json", (v) => (v.cause = "unknown"));
    refused(/needs evidence, except an unknown one, which has none/);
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
  test("refuses a machine fault that changes nothing about the machine, and a machine change on any other fault", () => {
    change("case.json", (v) => (v.fault = "machine"));
    refused(/a machine fault needs `machine`/);
    change("case.json", (v) => Object.assign(v, { fault: "pr", machine: { database: "stopped" } }));
    refused(/no other fault has it/);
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

describe("what a case's check depends on", () => {
  const onDisk = (file: string): Buffer => readFileSync(join(ROOT, file));
  const changed = (file: string) => (name: string): Buffer => (name === file ? Buffer.concat([onDisk(name), Buffer.from("\n// changed\n")]) : onDisk(name));

  test("is the code that builds a bundle and answers for the tools, with everything it imports, and no test", () => {
    const files = checkedWith();
    for (const file of ["src/agent/tools.ts", "src/collect/build.ts", "src/collect/htmlReport.ts", "src/bundle/bundle.ts", "src/rules/group.ts", "src/trace/trace.ts", "src/redact/index.ts", "src/redact/redact.ts", "src/redact/rules.ts"]) {
      assert.ok(files.includes(file), `${file} is missing from ${files.join(", ")}`);
    }
    assert.deepEqual(files.filter((f) => !f.startsWith("src/") || /\.test\.ts$|^src\/testing\//.test(f) || !existsSync(join(ROOT, f))), []);
    assert.deepEqual(files, [...new Set(files)].sort());
  });

  test("covers every file of src/ that the runner itself imports", () => {
    const files = checkedWith();
    const imported = readdirSync(join(ROOT, "evals/runner"))
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "fakeRun.ts")
      .flatMap((name) => [...readFileSync(join(ROOT, "evals/runner", name), "utf8").matchAll(/from "\.\.\/\.\.\/(src\/[^"]+)"/g)].map((m) => m[1]!));
    assert.ok(imported.includes("src/agent/tools.ts"));
    assert.deepEqual(imported.filter((file) => !files.includes(file)), []);
  });

  test("follows an import from the file it's in, over several lines too", () => {
    const sources: Record<string, string> = {
      "src/a/one.ts": 'import {\n  two,\n} from "./two.ts";\nimport { readFileSync } from "node:fs";\nexport { three } from "../b/three.ts";\n',
      "src/a/two.ts": 'import type { One } from "./one.ts";\n',
      // The copied redaction engine quotes its imports this way.
      "src/b/three.ts": "export * from './four.ts'\n",
      "src/b/four.ts": "export const four = 4;\n",
    };
    assert.deepEqual(checkedWith(["src/a/one.ts"], (file) => Buffer.from(sources[file]!)), ["src/a/one.ts", "src/a/two.ts", "src/b/four.ts", "src/b/three.ts"]);
  });

  test("a change to a tool, or to code a tool imports, changes every case's hash", () => {
    const c = loadCase("shop-01");
    const before = inputsHash(c);
    assert.equal(inputsHash(c, undefined, onDisk), before);
    assert.notEqual(inputsHash(c, undefined, changed("src/agent/tools.ts")), before);
    assert.notEqual(inputsHash(c, undefined, changed("src/redact/rules.ts")), before);
    assert.notEqual(inputsHash(c, undefined, changed("src/collect/build.ts")), before);
    // A test of that code is no part of a check.
    assert.equal(inputsHash(c, undefined, changed("src/agent/tools.test.ts")), before);
  });

  test("the code is hashed as it was when the run began, not as it is when a later case is checked", () => {
    const c = loadCase("shop-01");
    let now = onDisk;
    const read = frozen((file) => now(file));
    const before = inputsHash(c, undefined, read);
    now = changed("src/agent/tools.ts");
    assert.equal(inputsHash(c, undefined, read), before, "a tool edited while the cases run was not the tool that checked them");
    // The shop is copied afresh for each case's runs, so it is read each time.
    now = changed("apps/shop/package.json");
    assert.notEqual(inputsHash(c, undefined, read), before);
  });
});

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
  test("with the fault too, a run of no tests or with an error outside them is a problem", () => {
    const steady = (last: RunOutcome): string => judgeWith("no", ["a"], [...times(4, run({ a: false })), last]).problems.join();
    assert.match(steady(run({ a: false }, { total: 0 })), /run 5 ran no tests/);
    assert.match(steady(run({ a: false }, { globalErrors: ["Error: no server"] })), /run 5 had an error outside any test: Error: no server/);
    const sometimes = judgeWith("yes", ["a"], [run(), run({ a: true }, { globalErrors: ["Error: no server"] })]);
    assert.match(sometimes.problems.join(), /run 2 had an error outside any test/);
    assert.equal(sometimes.use, undefined);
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
  test("an intermittent case's bundle comes from a run where every failed test passed on a retry", () => {
    // In the first run one test never passed: the rules would call that group "no".
    assert.equal(judgeWith("yes", ["a", "b"], [run({ a: true, b: false }), run(), run({ a: true, b: true })]).use, 2);
  });
  test("a run's outcome says which failed tests passed on a retry", () => {
    const out = fresh();
    writeFakeRun(out, [
      { title: "a", attempts: ["failed", "passed"] },
      { title: "b", attempts: ["failed", "failed", "failed"] },
      { title: "c", attempts: ["passed"] },
    ]);
    assert.deepEqual(readOutcome(out), { total: 15, failed: [{ title: "a", passedOnRetry: true }, { title: "b", passedOnRetry: false }], globalErrors: [] });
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

  test("the case's id, its fault and its why are each looked for, in every file the agent can read", async () => {
    const { bundle } = await check(c, options(suite(failing)));
    assert.deepEqual(findLeaks(bundle, c.id, c.label), []);
    for (const name of [BUNDLE_FILES.manifest, BUNDLE_FILES.report, BUNDLE_FILES.pr, BUNDLE_FILES.diff, BUNDLE_FILES.log]) {
      const file = join(bundle, name);
      const before = readFileSync(file, "utf8");
      for (const secret of [c.id, c.label.fault, c.label.why]) {
        // As each file would hold the words: a JSON file escapes their quotes.
        writeFileSync(file, `${before}\n${name.endsWith(".json") ? JSON.stringify(secret) : secret}\n`);
        assert.deepEqual(findLeaks(bundle, c.id, c.label), [`${name} holds ${JSON.stringify(secret)}`]);
      }
      writeFileSync(file, before);
    }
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

  test("a copy may keep the error its original's label quotes: the symptom alone settled nothing", async () => {
    const o = options(suite(() => failing()));
    const quoted: Case = { ...c, label: { ...c.label, evidence: [...c.label.evidence, { tool: "get_failure", input: {}, contains: "no such button" }] } };
    assert.deepEqual((await check(quoted, o)).problems, []);
    const copy: Case = { id: "shop-98", dir: fresh(), file: { copyOf: c.id, remove: ["page_state", "screenshot", "diff", "source", "pr_text", "log"] }, label: { ...c.label, cause: "unknown", evidence: [] } };
    assert.deepEqual((await check(copy, o, quoted)).problems, []);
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
