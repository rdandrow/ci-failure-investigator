// End-to-end cases for scripts/hooks/pre-push and scripts/check.sh. Each run copies
// this repo's publishable files into a throwaway clone with a made-up terms file,
// installs the hooks, and pushes to local bare repos. Every term and path here is
// made up, and the path-like strings are built at runtime so this file doesn't trip
// the machine-path check itself.
//
// check.sh runs the test suite, and these tests run check.sh (through the hook), so
// the nested run skips this file (CFI_NESTED_CHECK).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const nested = process.env.CFI_NESTED_CHECK === "1";
// The clone's only forbidden term. Assembled at runtime: written out whole, it would
// appear in the copied repo and fail every push in the clone.
const TERM = ["glimmer", "wick"].join("");

const env: NodeJS.ProcessEnv = {
  ...process.env,
  CFI_NESTED_CHECK: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test Author",
  GIT_AUTHOR_EMAIL: "author@example.com",
  GIT_COMMITTER_NAME: "Test Committer",
  GIT_COMMITTER_EMAIL: "committer@example.com",
};
delete env.FORBIDDEN_TERMS_FILE;
delete env.GIT_DIR;
delete env.GIT_WORK_TREE;
delete env.GIT_INDEX_FILE;

function sh(cwd: string, cmd: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...env, ...extraEnv } });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function git(cwd: string, ...args: string[]) {
  const r = sh(cwd, "git", args);
  assert.equal(r.status, 0, `git ${args.join(" ")}\n${r.out}`);
  return r.out.trim();
}

function commitFile(cwd: string, path: string, content: string, message = `add ${path}`) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
  git(cwd, "add", path);
  git(cwd, "commit", "-q", "-m", message);
}

describe("pre-push hook and check.sh", { skip: nested ? "nested inside another check" : false }, () => {
  let base = "";
  let work = "";
  let origin = "";

  before(() => {
    base = mkdtempSync(join(tmpdir(), "cfi-hook-"));
    work = join(base, "work");
    origin = join(base, "origin.git");
    const files = spawnSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], {
      cwd: repoRoot,
      encoding: "utf8",
      env,
    }).stdout.split("\0").filter(Boolean);
    for (const f of files) {
      const src = join(repoRoot, f);
      const dest = join(work, f);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest);
      chmodSync(dest, statSync(src).mode);
    }
    for (const project of [".", "apps/shop"]) symlinkSync(join(repoRoot, project, "node_modules"), join(work, project, "node_modules"));
    writeFileSync(join(work, ".forbidden-terms"), `${TERM}\n`);
    git(work, "init", "-q", "-b", "main");
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "init");
    git(work, "tag", "init");
    const installed = sh(work, "scripts/install-hooks.sh", []);
    assert.equal(installed.status, 0, installed.out);
    git(base, "init", "-q", "--bare", origin);
    git(work, "remote", "add", "origin", origin);
  });

  after(() => {
    if (base) rmSync(base, { recursive: true, force: true });
  });

  function branchFromInit(name: string) {
    git(work, "switch", "-q", "-c", name, "init");
  }

  function originHas(branch: string): boolean {
    return sh(origin, "git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0;
  }

  test("a clean push passes, with node_modules linked into the temporary checkout", () => {
    branchFromInit("clean");
    commitFile(work, "docs/note.md", "an ordinary note\n");
    const r = sh(work, "git", ["push", "-q", "origin", "clean"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: 2 commit\(s\) scanned, check.sh passed/);
    assert.ok(originHas("clean"));
  });

  test("a term in an added line is refused, and nothing reaches the remote", () => {
    branchFromInit("leak-line");
    commitFile(work, "docs/leak.md", `we built this at ${TERM.toUpperCase()}\n`);
    const r = sh(work, "git", ["push", "-q", "origin", "leak-line"]);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /forbidden term found/);
    assert.match(r.out, /push refused/);
    assert.ok(!originHas("leak-line"));
  });

  test("a term in the commit author is refused", () => {
    branchFromInit("leak-author");
    mkdirSync(join(work, "docs"), { recursive: true });
    writeFileSync(join(work, "docs/author.md"), "fine content\n");
    git(work, "add", "docs/author.md");
    const c = sh(work, "git", ["commit", "-q", "-m", "fine message"], {
      GIT_AUTHOR_NAME: "Jane Doe",
      GIT_AUTHOR_EMAIL: `jane@${TERM}.example`,
    });
    assert.equal(c.status, 0, c.out);
    const r = sh(work, "git", ["push", "-q", "origin", "leak-author"]);
    assert.notEqual(r.status, 0);
    assert.match(r.out, new RegExp(`jane@${TERM}\\.example`));
    assert.ok(!originHas("leak-author"));
  });

  test("a commit another remote already has is still scanned before going to this one", () => {
    const mirror = join(base, "mirror.git");
    git(base, "init", "-q", "--bare", mirror);
    git(work, "remote", "add", "mirror", mirror);
    branchFromInit("mirrored");
    // The term is only in the commit message: check.sh scans files, so only the
    // hook's commit scan can catch it.
    commitFile(work, "docs/mirrored.md", "fine content\n", `notes from ${TERM}`);
    const toMirror = sh(work, "git", ["push", "-q", "--no-verify", "mirror", "mirrored"]);
    assert.equal(toMirror.status, 0, toMirror.out);
    const r = sh(work, "git", ["push", "-q", "origin", "mirrored"]);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /forbidden term found/);
    assert.ok(!originHas("mirrored"));
  });

  // Gives origin a tracking ref that holds the first commit, whatever ran before.
  function seedOrigin() {
    git(work, "push", "-q", "--no-verify", "origin", "init^{commit}:refs/heads/seed");
  }

  test("a push to a remote's URL scans only what that remote lacks", () => {
    seedOrigin();
    branchFromInit("by-url");
    commitFile(work, "docs/by-url.md", "fine content\n");
    const r = sh(work, "git", ["push", "-q", origin, "by-url"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: 1 commit\(s\) scanned/);
    assert.doesNotMatch(r.out, /no remote is configured/);
  });

  test("a push to a URL no remote has scans everything, a commit another remote has included", () => {
    seedOrigin();
    const stray = join(base, "stray.git");
    const vault = join(base, "vault.git");
    git(base, "init", "-q", "--bare", stray);
    git(base, "init", "-q", "--bare", vault);
    git(work, "remote", "add", "vault", vault);
    branchFromInit("to-stray");
    // The term is only in the commit message, so only the hook's commit scan sees it.
    commitFile(work, "docs/stray.md", "fine content\n", `notes from ${TERM}`);
    git(work, "push", "-q", "--no-verify", "vault", "to-stray");
    const r = sh(work, "git", ["push", "-q", stray, "to-stray"]);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /no remote is configured for .*stray\.git, so every commit sent there is scanned as new/);
    assert.match(r.out, /forbidden term found/);
    assert.equal(sh(stray, "git", ["rev-parse", "--verify", "--quiet", "refs/heads/to-stray"]).status, 1);
  });

  test("a named remote with no tracking refs is scanned from the root, and the hook says why", () => {
    seedOrigin();
    const fresh = join(base, "fresh.git");
    git(base, "init", "-q", "--bare", fresh);
    git(work, "remote", "add", "fresh", fresh);
    branchFromInit("to-fresh");
    commitFile(work, "docs/fresh.md", "fine content\n");
    const r = sh(work, "git", ["push", "-q", "fresh", "to-fresh"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /no tracking refs for fresh yet/);
    assert.match(r.out, /pre-push: 2 commit\(s\) scanned/);
  });

  test("cfi.publishedRemotes counts a named remote's commits as published", () => {
    const upstream = join(base, "upstream.git");
    git(base, "init", "-q", "--bare", upstream);
    git(work, "remote", "add", "upstream", upstream);
    branchFromInit("from-upstream");
    // The term is only in the commit message, so only the hook's commit scan sees it.
    commitFile(work, "docs/upstream.md", "fine content\n", `notes from ${TERM}`);
    git(work, "push", "-q", "--no-verify", "upstream", "from-upstream");
    git(work, "config", "--add", "cfi.publishedRemotes", "upstream");
    git(work, "config", "--add", "cfi.publishedRemotes", "nosuch");
    const r = sh(work, "git", ["push", "-q", "origin", "from-upstream"]);
    git(work, "config", "--unset-all", "cfi.publishedRemotes");
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /skipping commits upstream already has too \(cfi\.publishedRemotes\)/);
    assert.match(r.out, /cfi\.publishedRemotes names nosuch, which isn't a remote here/);
    assert.ok(originHas("from-upstream"));
  });

  test("a push from a linked worktree checks the pushed commit, not that worktree's index", () => {
    const linked = join(base, "linked");
    git(work, "worktree", "add", "-q", "-b", "linked", linked, "init");
    // A force-added, gitignored file with a machine path, committed and then removed
    // from the index. The pushed commit has it. Read through the pushing worktree's
    // index (GIT_DIR left set), it's neither tracked nor listed as untracked, because
    // it's ignored, so it would never be scanned. The path is built at runtime so
    // this file passes the path check.
    writeFileSync(join(linked, ".env.local"), `DATA_DIR=${"/ho"}me/alice/data\n`);
    git(linked, "add", "-f", ".env.local");
    git(linked, "commit", "-q", "-m", "add env");
    git(linked, "rm", "-q", "--cached", ".env.local");
    const r = sh(linked, "git", ["push", "-q", "origin", "linked"]);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /absolute machine paths found/);
    assert.ok(!originHas("linked"));
  });

  test("check.sh catches a Windows user path", () => {
    branchFromInit("windows");
    writeFileSync(join(work, "win.md"), `logs live in ${"C:"}\\Users\\bob\\AppData\n`);
    const r = sh(work, "scripts/check.sh", []);
    unlinkSync(join(work, "win.md"));
    assert.notEqual(r.status, 0);
    assert.match(r.out, /absolute machine paths found/);
  });

  test("check.sh catches a Windows user path written in lower case", () => {
    branchFromInit("windows-lower");
    writeFileSync(join(work, "win.md"), `logs live in ${"c:"}\\users\\bob\\AppData\n`);
    const r = sh(work, "scripts/check.sh", []);
    unlinkSync(join(work, "win.md"));
    assert.notEqual(r.status, 0);
    assert.match(r.out, /absolute machine paths found/);
  });

  test("check.sh doesn't take a URL whose host starts with Users for a machine path", () => {
    branchFromInit("users-url");
    writeFileSync(join(work, "url.md"), "see https://Users.example.com/guide\n");
    const r = sh(work, "scripts/check.sh", []);
    unlinkSync(join(work, "url.md"));
    assert.equal(r.status, 0, r.out);
  });

  const hasActionlint = spawnSync("actionlint", ["--version"]).status === 0;
  // With CI set, a missing actionlint fails the case instead of skipping it.
  const skipActionlint = !hasActionlint && !process.env.CI ? "actionlint isn't installed" : false;
  test("check.sh runs actionlint on the workflows", { skip: skipActionlint }, () => {
    branchFromInit("bad-workflow");
    const bad = join(work, ".github/workflows/bad.yml");
    writeFileSync(bad, "name: Bad\non: push\njobs:\n  broken:\n    steps:\n      - run: echo hi\n");
    const r = sh(work, "scripts/check.sh", []);
    unlinkSync(bad);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /actionlint found problems/);
  });

  test("check.sh passes with a tracked file deleted but not yet staged", () => {
    branchFromInit("deleted");
    commitFile(work, "docs/old.md", "soon gone\n");
    unlinkSync(join(work, "docs/old.md"));
    const r = sh(work, "scripts/check.sh", []);
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(r.out, /can't read listed file/);
  });
});
