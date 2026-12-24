// Cases for scripts/scan-terms.sh. Every term here is made up; the real list lives
// in the gitignored .forbidden-terms file and never appears in the repo.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./scan-terms.sh", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "cfi-scan-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function file(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

const terms = file("terms", "# comment line\n\n  zebrafoo   # inline comment\nQuux Labs\n");

function scan(args: string[], opts: { termsFile?: string; input?: string } = {}) {
  return spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    input: opts.input ?? "",
    env: { ...process.env, FORBIDDEN_TERMS_FILE: opts.termsFile ?? terms },
  });
}

test("a clean file passes (exit 0)", () => {
  const r = scan([file("clean.md", "nothing to see here\n")]);
  assert.equal(r.status, 0, r.stderr);
});

test("a term is found case-insensitively, with file and line (exit 1)", () => {
  const f = file("leak.md", "line one\nbuilt at ZebraFoo last year\n");
  const r = scan([f]);
  assert.equal(r.status, 1);
  assert.ok(r.stdout.includes(`${f}:2:built at ZebraFoo`), r.stdout);
  assert.match(r.stderr, /forbidden term found/);
});

test("a term with an inline comment still matches; multi-word terms match", () => {
  assert.equal(scan([file("a.md", "zebrafoo\n")]).status, 1);
  assert.equal(scan([file("b.md", "we used quux labs\n")]).status, 1);
});

test("matching is whole-word: a term inside a longer word passes", () => {
  const r = scan([file("word.md", "zebrafoos and xzebrafoo\n")]);
  assert.equal(r.status, 0, r.stdout);
});

test("stdin is scanned and labelled", () => {
  const r = scan(["-", "--label", "PR body"], { input: "fixes for zebrafoo\n" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^PR body:1:fixes for zebrafoo/m);
});

test("a missing terms file fails closed (exit 2)", () => {
  const r = scan([file("x.md", "hi\n")], { termsFile: join(dir, "nope") });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no .*nope\. Create it/);
  assert.match(r.stderr, /FORBIDDEN_TERMS_FILE/);
});

test("a terms file with only comments fails closed (exit 2)", () => {
  const r = scan([file("y.md", "hi\n")], { termsFile: file("empty-terms", "# only a comment\n\n") });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /has no terms/);
});

test("an unreadable file fails closed (exit 2)", () => {
  const r = scan([join(dir, "missing.md")]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /can't read/);
});

test("no arguments is a usage error (exit 2)", () => {
  const r = scan([]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage:/);
});
