import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLAYWRIGHT_VERSION, playwrightCli, TraceError, traceText } from "./trace.ts";

// A stand-in for Playwright's cli.js: it logs each call, "unpacks" on open the way the
// real one does, and refuses to answer before an open.
const FAKE_CLI = `
const fs = require("node:fs");
const [, , , sub, ...rest] = process.argv;
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), sub, rest }) + "\\n");
if (sub === "open") {
  const content = fs.readFileSync(rest[0], "utf8");
  if (content.startsWith("broken")) { console.error("Error: not a zip file\\n  at somewhere"); process.exit(1); }
  // The real command makes its folder before it unpacks. "slow" stops part-way, once.
  if (content.startsWith("slow") && !fs.existsSync(rest[0] + ".tried")) {
    fs.writeFileSync(rest[0] + ".tried", "");
    fs.mkdirSync(".playwright-cli/trace", { recursive: true });
    fs.writeFileSync(".playwright-cli/trace/half", "");
    console.error("Error: timed out");
    process.exit(1);
  }
  if (fs.existsSync(".playwright-cli/trace/half")) { console.error("Error: opened over a half-unpacked trace"); process.exit(1); }
  fs.mkdirSync(".playwright-cli/trace", { recursive: true });
  console.log("Actions: 2");
} else if (!fs.existsSync(".playwright-cli/trace")) { console.error("Error: Cannot find .trace file"); process.exit(1); }
else console.log(sub + " of " + process.env.NO_COLOR + " " + rest.join(" "));
`;

describe("traceText", () => {
  let tmp = "";
  let cli = "";
  let log = "";
  const calls = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { cwd: string; sub: string; rest: string[] });

  before(() => {
    tmp = mkdtempSync(join(tmpdir(), "cfi-trace-"));
    cli = join(tmp, "fake-cli.cjs");
    log = join(tmp, "calls.log");
    writeFileSync(cli, FAKE_CLI);
    writeFileSync(log, "");
    writeFileSync(join(tmp, "a.zip"), "trace a");
    writeFileSync(join(tmp, "b.zip"), "trace b");
    writeFileSync(join(tmp, "broken.zip"), "broken");
    writeFileSync(join(tmp, "slow.zip"), "slow");
    process.env.FAKE_LOG = log;
  });
  after(() => {
    delete process.env.FAKE_LOG;
    rmSync(tmp, { recursive: true, force: true });
  });

  test("opens a trace once, in a work directory of its own, and keeps each answer", () => {
    const options = { workDir: join(tmp, "work"), cli };
    assert.equal(traceText(join(tmp, "a.zip"), "actions", [], options), "actions of 1 \n");
    assert.equal(traceText(join(tmp, "a.zip"), "console", ["--errors-only"], options), "console of 1 --errors-only\n");
    assert.equal(traceText(join(tmp, "a.zip"), "actions", [], options), "actions of 1 \n");
    traceText(join(tmp, "b.zip"), "actions", [], options);

    const seen = calls();
    assert.deepEqual(seen.map((c) => c.sub), ["open", "actions", "console", "open", "actions"]);
    assert.equal(seen[0]!.cwd, seen[1]!.cwd);
    assert.notEqual(seen[0]!.cwd, seen[3]!.cwd);
    assert.ok(seen.every((c) => c.cwd.includes(join("work", ""))));
  });

  test("passes only the flags a view is known to take", () => {
    const options = { workDir: join(tmp, "work"), cli };
    assert.throws(() => traceText(join(tmp, "a.zip"), "actions", ["--grep", "x"], options), TraceError);
    assert.throws(() => traceText(join(tmp, "a.zip"), "requests", ["--errors-only"], options), TraceError);
    assert.throws(() => traceText(join(tmp, "a.zip"), "open" as never, [], options), TraceError);
    assert.equal(traceText(join(tmp, "a.zip"), "requests", ["--failed"], options), "requests of 1 --failed\n");
  });

  test("after an open that stopped part-way, the next call unpacks again from nothing", () => {
    const options = { workDir: join(tmp, "work"), cli };
    assert.throws(() => traceText(join(tmp, "slow.zip"), "actions", [], options), /playwright trace open failed: Error: timed out/);
    const before = calls().length;
    assert.equal(traceText(join(tmp, "slow.zip"), "actions", [], options), "actions of 1 \n");
    assert.deepEqual(calls().slice(before).map((c) => c.sub), ["open", "actions"]);
  });

  test("a trace that can't be opened is an error with the command's first line", () => {
    assert.throws(
      () => traceText(join(tmp, "broken.zip"), "actions", [], { workDir: join(tmp, "work"), cli }),
      /playwright trace open failed: Error: not a zip file$/,
    );
  });
});

test("the installed playwright-core is the pinned version, and has the trace command", () => {
  const require = createRequire(import.meta.url);
  assert.equal(require("playwright-core/package.json").version, PLAYWRIGHT_VERSION);
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.dependencies["playwright-core"], PLAYWRIGHT_VERSION);
  assert.match(readFileSync(playwrightCli(), "utf8"), /^#!/);
});
