// The command as a user runs it: a child process, its output and its exit code.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeClone, writeSavedRun } from "./testing/savedRun.ts";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
  bin: Record<string, string>;
};

function run(...args: string[]) {
  return runWith({}, ...args);
}
function runWith(env: Record<string, string>, ...args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("--help prints usage under the command's name and exits 0", () => {
  const r = run("--help");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^Usage: cfi /m);
  assert.equal(r.stderr, "");
});

test("no arguments prints the same usage and exits 0", () => {
  assert.deepEqual(run(), run("--help"));
});

test("--version prints package.json's version", () => {
  const r = run("--version");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `${pkg.version}\n`);
});

test("the usage names the command package.json installs", () => {
  assert.deepEqual(Object.keys(pkg.bin), ["cfi"]);
});

test("an unknown command exits 2, names it on stderr and prints nothing on stdout", () => {
  const r = run("diagnose-everything");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown command: diagnose-everything/);
  assert.match(r.stderr, /cfi --help/);
  assert.equal(r.stdout, "");
});

test("a word every JavaScript object has is an unknown command too", () => {
  for (const word of ["constructor", "toString", "__proto__"]) {
    const r = run(word);
    assert.equal(r.status, 2, word);
    assert.match(r.stderr, new RegExp(`^cfi: unknown command: ${word}\n`));
  }
});

describe("bundle, groups and tool", () => {
  let tmp = "";
  let saved = "";
  let clone = "";
  before(() => {
    tmp = mkdtempSync(join(tmpdir(), "cfi-cli-"));
    const made = writeClone(join(tmp, "clone"));
    clone = made.dir;
    saved = join(tmp, "run");
    mkdirSync(saved);
    writeSavedRun(saved, { commit: made.head, baseCommit: made.base });
  });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  test("bundle builds one from a saved run and says what it holds", () => {
    const r = run("bundle", saved, "--out", join(tmp, "b1"), "--clone", clone);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0);
    assert.equal(r.stdout, `${join(tmp, "b1")}: 3 failed test(s), 5 attachment(s), screenshots off\n`);
  });

  test("fetch-pr saves the PR's text and the parents of the commit the run tested", { skip: process.platform === "win32" }, () => {
    // A stand-in for gh, first on the PATH: it answers the two requests and records them.
    const bin = join(tmp, "bin");
    mkdirSync(bin);
    const log = join(tmp, "gh-calls.jsonl");
    const pr = { title: "Round totals", body: "As opened.", createdAt: "2026-01-05T09:00:00Z", userContentEdits: { totalCount: 0, nodes: [] }, timelineItems: { filteredCount: 0, nodes: [] } };
    const answers = {
      graphql: { data: { repository: { pullRequest: pr } } },
      commit: { sha: "c".repeat(40), parents: [{ sha: "b".repeat(40) }, { sha: "a".repeat(40) }] },
    };
    writeFileSync(
      join(bin, "gh"),
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const answers = ${JSON.stringify(answers)};
console.log(JSON.stringify(args[1] === "graphql" ? answers.graphql : answers.commit));
`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    const target = join(tmp, "run-fetch");
    mkdirSync(target);
    writeSavedRun(target, { pr: false, mergeParents: false });

    const r = runWith({ PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` }, "fetch-pr", target);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0);
    assert.equal(
      r.stdout,
      `PR 7 of example-org/shop as of 2026-01-05T09:58:00Z: "Round totals", 10 characters of description\nTested commit cccccccccccc: parents bbbbbbbbbbbb, aaaaaaaaaaaa\n`,
    );
    assert.deepEqual(JSON.parse(readFileSync(join(target, "pr.json"), "utf8")), { number: 7, title: "Round totals", body: "As opened." });
    assert.deepEqual(JSON.parse(readFileSync(join(target, "merge.json"), "utf8")), { commit: "c".repeat(40), parents: ["b".repeat(40), "a".repeat(40)] });
    const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], ["api", `repos/example-org/shop/git/commits/${"c".repeat(40)}`]);

    // A merge GitHub no longer has: the PR text is still saved, and that's a success.
    writeFileSync(
      join(bin, "gh"),
      `#!${process.execPath}
if (process.argv[3] === "graphql") console.log(${JSON.stringify(JSON.stringify(answers.graphql))});
else { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
`,
    );
    const later = join(tmp, "run-fetch-later");
    mkdirSync(later);
    writeSavedRun(later, { pr: false, mergeParents: false });
    const gone = runWith({ PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` }, "fetch-pr", later);
    assert.equal(gone.stderr, "");
    assert.equal(gone.status, 0);
    assert.match(gone.stdout, /\nmerge\.json isn't written: gh couldn't read commit cccccccccccc of example-org\/shop: gh: Not Found \(HTTP 404\)\n$/);
    assert.ok(existsSync(join(later, "pr.json")));
    assert.ok(!existsSync(join(later, "merge.json")));

    // A report that doesn't name the commit it tested: nothing to look up.
    const unnamed = join(tmp, "run-fetch-unnamed");
    mkdirSync(unnamed);
    writeSavedRun(unnamed, { pr: false, mergeParents: false, testedCommit: false });
    const r3 = runWith({ PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` }, "fetch-pr", unnamed);
    assert.equal(r3.status, 0);
    assert.match(r3.stdout, /\nThe report doesn't name the commit it tested, so merge\.json isn't written\.\n$/);
  });

  test("bundle lists what a thin bundle lacks, and --images turns screenshots on", () => {
    const r = run("bundle", saved, "--out", join(tmp, "b2"), "--images");
    assert.equal(r.status, 0);
    assert.match(r.stdout, /screenshots on\n {2}missing: diff .*\n {2}missing: source \(no clone given\)\n$/);
  });

  test("screenshots are on without --images only for the repos the owner turned on", () => {
    const listed = join(tmp, "run-listed");
    cpSync(saved, listed, { recursive: true });
    const file = join(listed, "run.json");
    const json = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    for (const [repo, state] of [["rdandrow/portfolio", "on"], ["rdandrow/portfolio-two", "off"]] as const) {
      writeFileSync(file, JSON.stringify({ ...json, url: `https://github.com/${repo}/actions/runs/1` }));
      assert.match(run("bundle", listed, "--out", join(tmp, `b-listed-${state}`)).stdout, new RegExp(`screenshots ${state}\\n`));
    }
  });

  test("groups prints each group with its facts", () => {
    const r = run("groups", join(tmp, "b1"));
    assert.equal(r.status, 0);
    assert.equal(
      r.stdout,
      [
        "example-org/shop run 1001: 5 tests, 2 failed, 1 flaky",
        "Group 1: 2 test(s) in tests/visual.spec.ts",
        "  Error: expect(page).toHaveScreenshot(expected) failed",
        "  fact: Attempts on the same commit. 2 test(s): failed, then failed, then failed.",
        "  fact: Intermittent: no (every test ran more than once and never passed).",
        "Group 2: 1 test(s) in tests/checkout.spec.ts",
        "  Error: expect(locator).toHaveText(expected) failed | Locator: getByRole('status')",
        "  fact: Attempts on the same commit. 1 test(s): failed, then passed.",
        "  fact: Intermittent: yes (at least one test failed and then passed on the same commit).",
        "",
      ].join("\n"),
    );
  });

  test("tool runs one of the agent's tools on a group", () => {
    const r = run("tool", join(tmp, "b1"), "2", "read_file", '{"path":"src/total.ts"}');
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "src/total.ts, lines 1-1 of 1:\n1 | export const total = (cents: number) => Math.round(cents) / 100;\n");
  });

  test("tool exits 1 with the tool's own error, and a path outside the bundle is one", () => {
    const r = run("tool", join(tmp, "b1"), "2", "read_file", '{"path":"../bundle.json"}');
    assert.equal(r.status, 1);
    assert.equal(r.stdout, 'Error: no such file in the repo: "../bundle.json"\n');
  });

  test("bad usage exits 2 and says what was wrong", () => {
    for (const [args, message] of [
      [["bundle", saved], /bundle needs --out <dir>/],
      [["bundle", saved, "--out"], /--out needs a value/],
      [["bundle", saved, "--force"], /unknown option: --force/],
      [["bundle", join(tmp, "nope"), "--out", join(tmp, "b3")], /no such folder/],
      [["groups"], /expected: <bundle>/],
      [["tool", join(tmp, "b1"), "9", "get_failure"], /has no group 9/],
      [["tool", join(tmp, "b1"), "1", "get_failure", "{not json"], /isn't valid JSON/],
    ] as const) {
      const r = run(...args);
      assert.equal(r.status, 2, args.join(" "));
      assert.match(r.stderr, message);
      assert.equal(r.stdout, "");
    }
  });

  test("a folder that isn't what the command needs exits 1 and says so", () => {
    assert.match(run("groups", clone).stderr, /cfi groups: not an evidence bundle/);
    assert.equal(run("groups", clone).status, 1);
    assert.match(run("bundle", clone, "--out", join(tmp, "b4")).stderr, /^cfi bundle: .* has no run\.json: it isn't a saved run\n$/);
    const fetched = run("fetch-pr", clone);
    assert.equal(fetched.status, 2);
    assert.match(fetched.stderr, /^cfi fetch-pr: .* has no readable run\.json: it isn't a saved run\n/);
    assert.match(run("bundle", saved, "--out", join(tmp, "b1")).stderr, /exists and isn't empty/);
  });
});
