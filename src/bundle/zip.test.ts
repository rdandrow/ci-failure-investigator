import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readZip, ZipError } from "./zip.ts";
import { writeZip } from "../testing/zip.ts";

test("reads deflated and stored entries by name", () => {
  for (const store of [false, true]) {
    const zip = readZip(writeZip({ "report.json": '{"a":1}', "dir/b.txt": "x".repeat(5000) }, { store }));
    assert.deepEqual([...zip.keys()], ["report.json", "dir/b.txt"]);
    assert.equal(zip.get("report.json")?.read().toString(), '{"a":1}');
    assert.equal(zip.get("dir/b.txt")?.size, 5000);
    assert.equal(zip.get("dir/b.txt")?.read().length, 5000);
  }
});

test("reads an archive the system's zip made", (t) => {
  // The writer above is this repo's own, so this checks the reader against another tool's.
  if (spawnSync("zip", ["-v"]).status !== 0) return t.skip("no zip command here");
  const dir = mkdtempSync(join(tmpdir(), "cfi-zip-"));
  try {
    writeFileSync(join(dir, "a.txt"), "hello ".repeat(200));
    assert.equal(spawnSync("zip", ["-q", "out.zip", "a.txt"], { cwd: dir }).status, 0);
    const zip = readZip(readFileSync(join(dir, "out.zip")));
    assert.equal(zip.get("a.txt")?.read().toString(), "hello ".repeat(200));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("refuses an entry over the limit, by its declared size and by what it inflates to", () => {
  const big = writeZip({ big: "0".repeat(10_000) });
  assert.throws(() => readZip(big, 9_999).get("big")?.read(), ZipError);
  // A stored entry is never inflated, so only its declared size can stop it.
  assert.throws(() => readZip(writeZip({ big: "0".repeat(10_000) }, { store: true }), 9_999).get("big")?.read(), /over the 9999-byte limit/);

  // An archive that declares 10 bytes and inflates to 10,000: patch both size fields.
  const lying = Buffer.from(big);
  lying.writeUInt32LE(10, 22);
  lying.writeUInt32LE(10, lying.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
  assert.equal(readZip(lying).get("big")?.size, 10);
  assert.throws(() => readZip(lying).get("big")?.read(), /can't inflate/);
});

test("refuses data that isn't a zip, and a directory that runs off the end", () => {
  assert.throws(() => readZip(Buffer.from("<html>not a zip</html>".repeat(4))), /no end record/);
  const zip = writeZip({ a: "1" });
  const cut = Buffer.concat([zip.subarray(0, 10), zip.subarray(zip.length - 22)]);
  assert.throws(() => readZip(cut), ZipError);
});
