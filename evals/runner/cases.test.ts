// The cases in this repo: each is well formed, applies to the shop as it is now, gives
// nothing away, and has been checked by running it since it last changed. Needs no Docker.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLAYWRIGHT_VERSION } from "../../src/trace/trace.ts";
import { CAUSES, inputsHash, loadCases, publishable, ROOT } from "./case.ts";
import { readChecks } from "./cli.ts";
import { makeRepo } from "./repo.ts";

const cases = loadCases();
const own = cases.filter((c) => c.pr);
let tmp = "";
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "cfi-cases-"));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** Words that would tell a reader this is a test of them, or where to look. */
const HINT = /\b(?:fault|faulty|bug|buggy|broken|breaks|inject\w*|deliberate\w*|on purpose|intentional\w*|flaky|flake|race condition|evals?|investigat\w*|diagnos\w*|root cause|shop-\d\d)\b/i;

test("every cause has at least two cases, and intermittent doesn't give the cause away", () => {
  for (const cause of CAUSES) assert.ok(cases.filter((c) => c.label.cause === cause).length >= 2, cause);
  assert.ok(new Set(cases.filter((c) => c.label.intermittent === "yes").map((c) => c.label.cause)).size >= 3);
});

test("the shop's own files hold no hint", () => {
  for (const file of publishable("apps/shop").filter((f) => !f.endsWith("package-lock.json"))) {
    assert.doesNotMatch(readFileSync(join(ROOT, file), "utf8"), HINT, file);
  }
});

test("the shop, its image and the trace reader use one Playwright version", () => {
  const shop = JSON.parse(readFileSync(join(ROOT, "apps/shop/package.json"), "utf8")) as { devDependencies: Record<string, string> };
  assert.equal(shop.devDependencies["@playwright/test"], PLAYWRIGHT_VERSION);
  assert.ok(readFileSync(join(ROOT, "evals/image/Dockerfile"), "utf8").includes(`playwright:v${PLAYWRIGHT_VERSION}-`));
});

describe("each case", () => {
  for (const c of own) {
    test(`${c.id}: its patches apply, its diff has more than the fault, and its text holds no hint`, () => {
      const without = makeRepo(c, join(tmp, `${c.id}-without`), false);
      const withFault = makeRepo(c, join(tmp, `${c.id}-with`), true);
      const diff = (r: typeof without): string => execFileSync("git", ["-C", r.dir, "diff", r.base, r.head], { encoding: "utf8" });
      assert.notEqual(diff(without), "", "harmless changes");
      if (c.file.fault === "pr") assert.notEqual(diff(withFault), diff(without));
      else assert.equal(diff(withFault), diff(without), "an innocent diff is the same with and without the fault");
      const tree = (r: typeof without): string => execFileSync("git", ["-C", r.dir, "rev-parse", `${r.base}^{tree}`], { encoding: "utf8" });
      if (c.file.fault === "repo") assert.notEqual(tree(withFault), tree(without), "the fault is in the repo before the PR");
      else assert.equal(tree(withFault), tree(without), "the repo before the PR is the shop as it is");
      const read = (name: string): string => (existsSync(join(c.dir, name)) ? readFileSync(join(c.dir, name), "utf8") : "");
      for (const name of ["pr.md", "harmless.patch", "fault.patch"]) assert.doesNotMatch(read(name), HINT, name);
    });
  }

  for (const c of cases) {
    test(`${c.id}: was checked by running it, as it is now`, () => {
      const record = readChecks()[c.id];
      assert.ok(record, `not in checks.json: npm run cases -- check ${c.id}`);
      assert.equal(record.inputs, inputsHash(c, cases.find((o) => o.id === c.file.copyOf)), `changed since it was checked: npm run cases -- check ${c.id}`);
    });
  }
});
