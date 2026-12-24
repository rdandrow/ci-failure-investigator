// The command as a user runs it: a child process, its output and its exit code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
  bin: Record<string, string>;
};

function run(...args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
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
