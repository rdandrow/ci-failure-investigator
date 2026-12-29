// Test helper: writes a made-up saved run (see src/collect/build.ts for the layout) and a
// small git clone to go with it. Every name, URL and value here is invented.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeZip } from "./zip.ts";

const RED = "\u001b[31m";
const RESET = "\u001b[39m";

export const TRACE_FILE = "data/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1.zip";
export const CONTEXT_FILE = "data/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2.md";
export const EXPECTED_PNG = "data/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3.png";
export const ACTUAL_PNG = "data/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa4.png";
export const DIFF_PNG = "data/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa5.png";
/** A PNG's first bytes: enough for code that only checks what kind of file it is. */
export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const TREE = ['- main:', '  - heading "Checkout" [level=1]', '  - status: "Total: $41.00"', '  - button "Place order"'].join("\n");
const CHECK_TREE = '- heading "Checkout" [level=1]';
const FAILED = "Error: expect(locator).toHaveText(expected) failed";

export interface ErrorContextParts {
  /** Each error's message, and the tree a failed web-first check saved with it. */
  errors?: { message: string; check?: string }[];
  /** The whole page's tree. Playwright leaves it out when any error has a check's tree. */
  page?: string;
  title?: string;
  /** False leaves out the test's source, as when the error has no place in a file. */
  source?: boolean;
}

/**
 * error-context.md, put together the way Playwright 1.65.1 does (buildErrorContext in its
 * errorContext.js): nothing in it is escaped, so a message or a title can hold text shaped
 * like the file's own headings and fences.
 */
export function errorContext(parts: ErrorContextParts = {}): string {
  const errors = parts.errors ?? [{ message: FAILED }];
  const lines = [
    "# Instructions",
    "",
    "- Following Playwright test failed.",
    "- Explain why, be concise, respect Playwright best practices.",
    "- Provide a snippet of code with the fix, if possible.",
    "",
    "# Test info",
    "",
    `- Name: ${parts.title ?? "checkout.spec.ts >> shows the order total"}`,
    "- Location: tests/checkout.spec.ts:12:1",
  ];
  if (errors.length > 0) lines.push("", "# Error details");
  for (const error of errors) {
    lines.push("", "```", error.message, "```");
    if (error.check !== undefined) lines.push("", "```yaml", error.check, "```");
  }
  if (parts.page !== undefined) lines.push("", "# Page snapshot", "", "```yaml", parts.page, "```");
  if (parts.source !== false) {
    lines.push(
      "",
      "# Test source",
      "",
      "```ts",
      '  12 | test("shows the order total", async ({ page }) => {',
      "  13 |   ",
      "> 14 |   await expect(page.getByRole('status')).toHaveText(\"Total: $42.00\");",
      `     |                                      ^ ${(errors.at(-1)?.message ?? "").split("\n")[0]}`,
      "  15 | });",
      "```",
    );
  }
  return lines.join("\n");
}

/** The file when the test failed outside a web-first check: the whole page's tree. */
export const ERROR_CONTEXT = errorContext({ page: TREE });

/**
 * The same file when a web-first check failed (a real one's shape, Playwright 1.65.1): the
 * tree is under the error and holds only what the check was looking at.
 */
export const CHECK_CONTEXT = errorContext({ errors: [{ message: FAILED, check: CHECK_TREE }] });

function step(title: string, duration: number, extra: Record<string, unknown> = {}) {
  return { title, duration, startTime: "2026-01-05T10:00:01.000Z", steps: [], attachments: [], count: 1, ...extra };
}

function toHaveTextError(received: string): string {
  return [
    `Error: expect(${RED}locator${RESET}).toHaveText(expected) failed`,
    "",
    "Locator: getByRole('status')",
    'Expected string: "Total: $42.00"',
    `Received string: ${RED}"${received}"${RESET}`,
    "Timeout: 5000ms",
    "",
    "Call log:",
    "  - waiting for getByRole('status')",
    "",
    "    at /builds/shop/tests/checkout.spec.ts:14:38",
  ].join("\n");
}

function screenshotError(name: string, pixels: number): string {
  return [
    "Error: expect(page).toHaveScreenshot(expected) failed",
    "",
    `  ${pixels} pixels (ratio 0.03 of all image pixels) are different.`,
    "",
    `  Snapshot: ${name}.png`,
    "",
    "Call log:",
    `  - Expect "toHaveScreenshot(${name}.png)" with timeout 5000ms`,
  ].join("\n");
}

export interface SavedRunOptions {
  /** Replaces the flaky test's error message on its failed attempt. */
  errorMessage?: string;
  /** More errors on that attempt, after the first. */
  extraErrors?: string[];
  /** Replaces the failed attempt's error-context.md. */
  errorContext?: string;
  /** The head commit for run.json and the base commit for the report's metadata. */
  commit?: string;
  baseCommit?: string;
  /** Text for the report's own diff. Left out by default, so the diff comes from the clone. */
  gitDiff?: string;
  log?: string | false;
  pr?: { number?: number; title?: string; body?: string } | false;
  /** The parents of the commit CI tested. Default: the base and the head, a plain PR merge. */
  mergeParents?: string[] | false;
  /** The commit the report says CI tested. Default: a made-up merge commit. */
  testedCommit?: string | false;
  /** Extra tests added to checkout.spec.ts, already in the report's shape. */
  extraTests?: unknown[];
}

/**
 * A run with three failed tests in two groups: "shows the order total" failed and then
 * passed on a retry (with a trace and a page snapshot), and two visual tests in
 * visual.spec.ts failed all three attempts each.
 */
export function writeSavedRun(dir: string, options: SavedRunOptions = {}): void {
  const flaky = {
    testId: "f1-t1",
    title: "shows the order total",
    projectName: "chromium",
    location: { file: "checkout.spec.ts", line: 12, column: 1 },
    duration: 9000,
    outcome: "flaky",
    path: ["checkout"],
    ok: true,
    results: [
      {
        retry: 0,
        status: "failed",
        duration: 6200,
        startTime: "2026-01-05T10:00:00.000Z",
        errors: [options.errorMessage ?? toHaveTextError("Total: $41.00"), ...(options.extraErrors ?? [])].map((message) => ({ message, codeframe: "ignored" })),
        steps: [
          step("Before Hooks", 300, { steps: [step('Fixture "page"', 280)] }),
          step("Click", 90, { location: { file: "pages/CheckoutPage.ts", line: 13, column: 20 } }),
          step('Expect "toHaveText"', 5004, {
            location: { file: "checkout.spec.ts", line: 14, column: 38 },
            error: { message: "failed" },
          }),
        ],
        attachments: [
          { name: "trace", contentType: "application/zip", path: TRACE_FILE },
          { name: "error-context", contentType: "text/markdown", path: CONTEXT_FILE },
          { name: "sneaky", contentType: "text/plain", path: "../../../etc/passwd" },
        ],
      },
      { retry: 1, status: "passed", duration: 2100, startTime: "2026-01-05T10:00:07.000Z", errors: [], steps: [], attachments: [] },
    ],
  };
  const visual = (id: string, title: string, snapshot: string, pixels: number) => ({
    testId: id,
    title: "matches its screenshot",
    projectName: "visual",
    location: { file: "visual.spec.ts", line: 30, column: 5 },
    duration: 4000,
    outcome: "unexpected",
    path: [title],
    ok: false,
    results: [0, 1, 2].map((retry) => ({
      retry,
      status: "failed",
      duration: 1300,
      startTime: "2026-01-05T10:01:00.000Z",
      errors: [{ message: screenshotError(snapshot, pixels + retry) }],
      steps: [step(`Expect "toHaveScreenshot(${snapshot}.png)"`, 900, { error: { message: "failed" } })],
      attachments: [
        { name: `${snapshot}-expected.png`, contentType: "image/png", path: EXPECTED_PNG },
        { name: `${snapshot}-actual.png`, contentType: "image/png", path: ACTUAL_PNG },
        { name: `${snapshot}-diff.png`, contentType: "image/png", path: DIFF_PNG },
      ],
    })),
  });
  const passing = { testId: "f1-t0", title: "adds to the cart", outcome: "expected", results: [{ status: "passed" }] };

  const files = {
    f1: { fileId: "f1", fileName: "checkout.spec.ts", tests: [passing, flaky, ...(options.extraTests ?? [])] },
    f2: {
      fileId: "f2",
      fileName: "visual.spec.ts",
      tests: [visual("f2-t1", "light, desktop", "home-light-desktop", 5120), visual("f2-t2", "dark, phone", "home-dark-phone", 880)],
    },
    f3: { fileId: "f3", fileName: "search.spec.ts", tests: [{ ...passing, testId: "f3-t1" }] },
  };
  const metadata: Record<string, unknown> = {
    ci: {
      ...(options.testedCommit === false ? {} : { commitHash: options.testedCommit ?? "c".repeat(40) }),
      prHref: "https://github.com/example-org/shop/pull/7",
      prTitle: "Round totals to cents",
      prBaseHash: options.baseCommit ?? "b".repeat(40),
      buildHref: "https://github.com/example-org/shop/actions/runs/1001",
    },
  };
  if (options.gitDiff !== undefined) metadata.gitDiff = options.gitDiff;
  const report = {
    metadata,
    stats: { total: 5, expected: 2, unexpected: 2, flaky: 1, skipped: 0, ok: false },
    projectNames: ["chromium", "visual"],
    errors: [],
    files: Object.values(files).map((f) => ({
      fileId: f.fileId,
      fileName: f.fileName,
      tests: f.tests.map((t) => ({ ...(t as object), results: [] })),
    })),
  };
  const zip = writeZip({
    "report.json": JSON.stringify(report),
    "f1.json": JSON.stringify(files.f1),
    "f2.json": JSON.stringify(files.f2),
    // f3 has no failures, so nothing should read it: invalid JSON proves that.
    "f3.json": "{ not json",
  });

  const reportDir = join(dir, "artifact", "playwright-report");
  mkdirSync(join(reportDir, "data"), { recursive: true });
  mkdirSync(join(reportDir, "trace"), { recursive: true });
  writeFileSync(join(reportDir, "trace", "index.html"), "<html>the trace viewer, not a report</html>");
  writeFileSync(
    join(reportDir, "index.html"),
    `<!DOCTYPE html><html><body><div id="root"></div>\n<script id="playwrightReportBase64" type="application/zip">data:application/zip;base64,${zip.toString("base64")}</script></body></html>`,
  );
  writeFileSync(join(reportDir, TRACE_FILE), writeZip({ "trace.trace": "{}" }));
  writeFileSync(join(reportDir, CONTEXT_FILE), options.errorContext ?? ERROR_CONTEXT);
  for (const png of [EXPECTED_PNG, ACTUAL_PNG, DIFF_PNG]) writeFileSync(join(reportDir, png), PNG_BYTES);

  writeFileSync(
    join(dir, "run.json"),
    JSON.stringify({
      createdAt: "2026-01-05T09:58:00Z",
      databaseId: 1001,
      event: "pull_request",
      headBranch: "fix/rounding",
      headSha: options.commit ?? "a".repeat(40),
      jobs: [],
      url: "https://github.com/example-org/shop/actions/runs/1001",
    }),
  );
  if (options.log !== false) {
    writeFileSync(join(dir, "failed.log"), options.log ?? "e2e\tRun tests\t2026-01-05T10:00:00Z Running 5 tests using 1 worker\n");
  }
  if (options.mergeParents !== false) {
    const parents = options.mergeParents ?? [options.baseCommit ?? "b".repeat(40), options.commit ?? "a".repeat(40)];
    writeFileSync(join(dir, "merge.json"), JSON.stringify({ commit: "c".repeat(40), parents }));
  }
  if (options.pr !== false) {
    writeFileSync(
      join(dir, "pr.json"),
      JSON.stringify({ number: 7, title: "Round totals to cents", body: "Totals were off by a cent.", ...options.pr }),
    );
  }
}

export interface Clone {
  dir: string;
  base: string;
  head: string;
}

/** Runs git in a test clone, with no config but the clone's own and a made-up author. */
export function gitIn(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "author@example.com",
      GIT_COMMITTER_NAME: "Test Author",
      GIT_COMMITTER_EMAIL: "author@example.com",
    },
  }).trim();
}

/** A clone with a base commit and a head commit that changes `src/total.ts`. */
export function writeClone(dir: string, headFiles: Record<string, string> = {}): Clone {
  const git = (...args: string[]) => gitIn(dir, ...args);
  const write = (files: Record<string, string>) => {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), content);
    }
  };
  mkdirSync(dir, { recursive: true });
  git("init", "-q", "-b", "main");
  write({
    "src/total.ts": "export const total = (cents: number) => cents / 100;\n",
    "tests/checkout.spec.ts": "test('shows the order total', async () => {});\n",
    "tests/visual.spec.ts": "test('matches its screenshot', async () => {});\n",
    "tests/pages/CheckoutPage.ts": "export class CheckoutPage {}\n",
    "README.md": "# Shop\n",
  });
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  write({
    "src/total.ts": "export const total = (cents: number) => Math.round(cents) / 100;\n",
    "src/cart.ts": "export const items: string[] = [];\n",
    ...headFiles,
  });
  git("add", "-A");
  git("commit", "-q", "-m", "head");
  return { dir, base, head: git("rev-parse", "HEAD") };
}
