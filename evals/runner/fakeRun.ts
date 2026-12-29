// Test helper: writes what one run of the suite leaves behind (see machine.ts), with the
// outcomes a test asks for.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorContext } from "../../src/testing/savedRun.ts";
import { writeZip } from "../../src/testing/zip.ts";

export interface FakeTest {
  title: string;
  file?: string;
  /** Each attempt's status, in order. */
  attempts: ("failed" | "passed")[];
  error?: string;
  /** The page's accessibility tree at the failure. */
  page?: string;
}

/** One per test: the file holds the test's own error, as Playwright's does. */
const context = (t: FakeTest, tests: readonly FakeTest[]): string => `data/${(tests.indexOf(t) + 1).toString(16).padStart(40, "c")}.md`;
const message = (t: FakeTest): string => t.error ?? "Error: it failed";
const IMAGE = "data/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2.png";

export function writeFakeRun(out: string, tests: readonly FakeTest[], options: { total?: number; errors?: string[] } = {}): void {
  const dir = join(out, "playwright-report");
  mkdirSync(join(dir, "data"), { recursive: true });
  const outcome = (t: FakeTest): string => (!t.attempts.includes("failed") ? "expected" : t.attempts.includes("passed") ? "flaky" : "unexpected");
  const files = [...new Set(tests.map((t) => t.file ?? "checkout.spec.ts"))].map((fileName, i) => ({
    fileId: `f${i}`,
    fileName,
    tests: tests.filter((t) => (t.file ?? "checkout.spec.ts") === fileName).map((t, n) => ({
      testId: `f${i}-t${n}`,
      title: t.title,
      projectName: "chromium",
      location: { file: fileName, line: 1 + n, column: 1 },
      outcome: outcome(t),
      path: [],
      results: t.attempts.map((status, retry) => ({
        retry,
        status,
        duration: 100,
        startTime: "2026-01-05T10:00:00.000Z",
        errors: status === "failed" ? [{ message: message(t) }] : [],
        steps: [],
        attachments:
          status === "failed"
            ? [
                { name: "error-context", contentType: "text/markdown", path: context(t, tests) },
                { name: "screenshot", contentType: "image/png", path: IMAGE },
              ]
            : [],
      })),
    })),
  }));
  const report = {
    stats: { total: options.total ?? 15 },
    projectNames: ["chromium"],
    errors: (options.errors ?? []).map((message) => ({ message })),
    files,
  };
  const zip = writeZip({ "report.json": JSON.stringify(report), ...Object.fromEntries(files.map((f) => [`${f.fileId}.json`, JSON.stringify(f)])) });
  writeFileSync(join(dir, "index.html"), `<script id="playwrightReportBase64">data:application/zip;base64,${zip.toString("base64")}</script>`);
  const page = tests.find((t) => t.page)?.page ?? "- main";
  for (const t of tests) writeFileSync(join(dir, context(t, tests)), errorContext({ title: t.title, errors: [{ message: message(t) }], page }));
  writeFileSync(join(dir, IMAGE), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(out, "failed.log"), "Running the tests\n");
}
