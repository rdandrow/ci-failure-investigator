// The agent's tools. All of them only read, and only from one evidence bundle: paths are
// resolved and refused if they leave it (CLAUDE.md rule 2). Their input comes from a
// model and their output goes to one, so every input is checked against its schema here,
// and every piece of text goes through redaction on the way out: that one place is what
// keeps a secret in a log, a diff or a source file out of a request. Text is redacted
// BEFORE it is cut or searched: half a secret no longer looks like one, and a search over
// the original text would answer questions about what the redaction hid.
//
// What a tool returns is evidence, and may hold instructions planted in a page, a log or
// a comment (rule 3). Nothing here acts on it.
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { BUNDLE_FILES, BundlePathError, type Bundle } from "../bundle/bundle.ts";
import { type Attachment, type Attempt, type FailedTest, type Step } from "../bundle/report.ts";
import { redact, redactTexts, type RedactOptions } from "../redact/index.ts";
import type { FailureGroup } from "../rules/group.ts";
import { TraceError, traceText, type TraceView } from "../trace/trace.ts";

export interface ToolContext {
  bundle: Bundle;
  /** The failure group under investigation. Tools see this group's tests only. */
  group: FailureGroup;
  /** A directory outside the bundle that traces are unpacked into. */
  workDir: string;
  /** Playwright's cli.js, if not the installed one. */
  traceCli?: string;
}

export interface ToolImage {
  mediaType: "image/png" | "image/jpeg";
  /** The real path of the file, inside the bundle. */
  file: string;
}

export interface ToolOutput {
  /** Already redacted. */
  text: string;
  image?: ToolImage;
  /** The call didn't work: bad input, or nothing to return. The text says why. */
  isError?: boolean;
}

type Property =
  | { type: "integer"; minimum: number; description: string }
  | { type: "string"; description: string; enum?: readonly string[] }
  | { type: "boolean"; description: string };

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, Property>;
    required: readonly string[];
    additionalProperties: false;
  };
}

/** Limits on one result, so a huge log or file can't fill the model's context. */
export const LIMITS = {
  resultChars: 30_000,
  errorChars: 6_000,
  fileLines: 400,
  lineChars: 300,
  searchMatches: 100,
  searchFileBytes: 1024 * 1024,
  /** Text read for one search, over all the files that hold the query. */
  searchBytes: 16 * 1024 * 1024,
  imageBytes: 5 * 1024 * 1024,
  testsListed: 30,
  /** Stack lines of one error message tried as the place its report cut it. */
  stackCuts: 20,
} as const;

const TEST: Property = { type: "integer", minimum: 1, description: "Which test of the group, by its number in get_failure's list. Default 1." };
const attemptProperty = (what: string): Property => ({
  type: "integer",
  minimum: 1,
  description: `Which attempt of that test, counting from 1. Default: the first failed attempt${what}.`,
});
const CONTAINS: Property = { type: "string", description: "Keep only lines containing this text (case doesn't matter)." };

/** What Playwright's request table shows of a URL (traceRequests.ts, 1.65.1). */
const REQUEST_NAME = "Name is the last part of a URL's path and its query, or the host if the path ends in /, at most 45 characters, and <cut> where it was longer";
/** How `playwright trace console` starts a message. One that spans lines has no mark on the rest. */
const CONSOLE_ENTRY = /^ {2}\d+:\d\d\.\d{3} {2}\[/;

function define(name: string, description: string, properties: Record<string, Property>, required: readonly string[] = []): ToolDefinition {
  return { name, description, input_schema: { type: "object", properties, required, additionalProperties: false } };
}

export const TOOLS: readonly ToolDefinition[] = [
  define("get_failure", "The group's tests, and for one test attempt: the error, the steps it ran with timings, and how its other attempts ended.", {
    test: TEST,
    attempt: attemptProperty(""),
  }),
  define("list_actions", "What the test did in the browser, in order, with timings, from its trace.", {
    test: TEST,
    attempt: attemptProperty(" that has a trace"),
    errors_only: { type: "boolean", description: "Only the actions that failed." },
  }),
  define("get_console", "The page's console messages, from the trace.", {
    test: TEST,
    attempt: attemptProperty(" that has a trace"),
    level: { type: "string", enum: ["all", "warnings", "errors"], description: "all (default), warnings and errors, or errors only." },
    contains: CONTAINS,
  }),
  define("get_requests", `The page's network requests with status codes, from the trace. ${REQUEST_NAME}.`, {
    test: TEST,
    attempt: attemptProperty(" that has a trace"),
    failed_only: { type: "boolean", description: "Only requests that failed: status 400 or higher, or no response (shown as ERR)." },
    contains: { type: "string", description: "Keep only lines containing this text in any column (case doesn't matter). For a request, it sees only the part of its URL in Name." },
  }),
  define("get_page_state", "The page's accessibility tree when the test failed, or only the part of it that a failed check looked at: the result says which.", {
    test: TEST,
    attempt: attemptProperty(" that has a page snapshot"),
  }),
  define("view_screenshot", "A screenshot from the failure: for a visual comparison, the expected, actual or diff image.", {
    test: TEST,
    attempt: attemptProperty(" that has a screenshot"),
    which: {
      type: "string",
      enum: ["diff", "expected", "actual", "previous", "failure"],
      description: "diff, expected or actual for a visual comparison; previous for the frame before actual, saved when the page kept changing; failure for the page as it was when the test ended. Default: diff if there is one, else failure.",
    },
  }),
  define("get_diff", "What the PR changed. Without a file: the whole diff, or the list of changed files if it's long.", {
    file: { type: "string", description: "A changed file's path, to get only its part of the diff." },
    start_line: { type: "integer", minimum: 1, description: "With file: the first line of its diff to return, to go on after a cut. Default 1." },
  }),
  define(
    "read_file",
    `A file from the repo at the failing commit, with line numbers. At most ${LIMITS.fileLines} lines a call.`,
    {
      path: { type: "string", description: "Path from the repo's root, such as src/cart.ts." },
      start_line: { type: "integer", minimum: 1, description: "First line to return. Default 1." },
      end_line: { type: "integer", minimum: 1, description: "Last line to return." },
    },
    ["path"],
  ),
  define(
    "search_code",
    `Lines in the repo at the failing commit that contain the exact text. At most ${LIMITS.searchMatches} matches. node_modules is left out.`,
    {
      query: { type: "string", description: "The text to find. Matched exactly, including case." },
      path: { type: "string", description: "Only search under this folder or file, from the repo's root." },
    },
    ["query"],
  ),
];

/** A problem the model can fix by calling again, shown to it as the result. */
class ToolProblem extends Error {}

type Input = Record<string, string | number | boolean | undefined>;

function checkInput(tool: ToolDefinition, input: unknown): Input {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ToolProblem("the input must be an object");
  const { properties, required } = tool.input_schema;
  const out: Input = {};
  for (const [key, value] of Object.entries(input)) {
    const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (!property) throw new ToolProblem(`unknown input ${JSON.stringify(key)}; ${tool.name} takes: ${Object.keys(properties).join(", ")}`);
    if (property.type === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < property.minimum) {
        throw new ToolProblem(`${key} must be a whole number, ${property.minimum} or more`);
      }
    } else if (property.type === "boolean") {
      if (typeof value !== "boolean") throw new ToolProblem(`${key} must be true or false`);
    } else {
      if (typeof value !== "string") throw new ToolProblem(`${key} must be text`);
      if (property.enum && !property.enum.includes(value)) throw new ToolProblem(`${key} must be one of: ${property.enum.join(", ")}`);
    }
    out[key] = value as string | number | boolean;
  }
  for (const key of required) {
    if (out[key] === undefined || out[key] === "") throw new ToolProblem(`${key} is required`);
  }
  return out;
}

function cap(text: string, limit: number = LIMITS.resultChars): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n[cut: ${text.length - limit} more characters. Ask for a smaller part.]`;
}

const failedAttempt = (a: Attempt): boolean => a.status !== "passed" && a.status !== "skipped" && a.status !== "interrupted";

function pickTest(ctx: ToolContext, input: Input): { test: FailedTest; number: number } {
  const number = (input.test as number | undefined) ?? 1;
  const test = ctx.group.tests[number - 1];
  if (!test) throw new ToolProblem(`this group has ${ctx.group.tests.length} test(s); there is no test ${number}`);
  return { test, number };
}

/** The attempt asked for, or the first failed one that `has` what the tool needs. */
function pickAttempt(ctx: ToolContext, input: Input, what: string, has: (a: Attempt) => boolean): { test: FailedTest; attempt: Attempt; label: string } {
  const { test, number } = pickTest(ctx, input);
  const withIt = test.attempts.flatMap((a, i) => (has(a) ? [i + 1] : []));
  const none = withIt.length === 0 ? `No attempt of test ${number} has one.` : `Attempts of test ${number} that have one: ${withIt.join(", ")}.`;
  let index: number;
  if (input.attempt !== undefined) {
    index = (input.attempt as number) - 1;
    const asked = test.attempts[index];
    if (!asked) throw new ToolProblem(`test ${number} has ${test.attempts.length} attempt(s); there is no attempt ${input.attempt}`);
    if (!has(asked)) throw new ToolProblem(`no ${what} was saved for test ${number}, attempt ${input.attempt}. ${none}`);
  } else {
    index = test.attempts.findIndex((a) => failedAttempt(a) && has(a));
    if (index < 0) index = test.attempts.findIndex(has);
    if (index < 0) throw new ToolProblem(`no ${what} was saved for test ${number}. ${none}`);
  }
  return { test, attempt: test.attempts[index]!, label: `Test ${number}, attempt ${index + 1} (${test.attempts[index]!.status})` };
}

const testName = (t: FailedTest): string => [...t.path, t.title].join(" › ") + (t.project ? ` [${t.project}]` : "");

function stepLines(steps: readonly Step[], indent = "  "): string[] {
  return steps.flatMap((s) => [
    `${indent}${s.failed ? "✗ " : ""}${s.title}  ${s.durationMs}ms${s.location ? `  ${s.location}` : ""}`,
    ...stepLines(s.steps, `${indent}  `),
  ]);
}

function getFailure(ctx: ToolContext, input: Input): string {
  const { group } = ctx;
  const { test, attempt, label } = pickAttempt(ctx, input, "attempt", () => true);
  const listed = group.tests.slice(0, LIMITS.testsListed);
  const head = [
    `Failure group ${group.id}: ${group.tests.length} test(s) in ${group.file} with the same error.`,
    "Tests:",
    ...listed.map((t, i) => `  ${i + 1}. ${testName(t)} (${t.file}:${t.line}) attempts: ${t.attempts.map((a) => a.status).join(", ")}`),
    ...(group.tests.length > listed.length ? [`  ... and ${group.tests.length - listed.length} more`] : []),
    "",
    `${label}, ${attempt.durationMs}ms: ${testName(test)}`,
    ...(attempt.errors.length === 0 ? ["No error: this attempt didn't fail."] : []),
  ].join("\n");
  const tail = [
    "",
    "Steps:",
    ...(attempt.steps.length === 0 ? ["  (none recorded)"] : stepLines(attempt.steps)),
    "",
    `Saved for this attempt: ${attempt.attachments.filter((a) => a.file).map((a) => a.name).join(", ") || "nothing"}`,
  ].join("\n");
  // Redacted together, so one value has one placeholder across the whole result, and
  // before each error is cut to its limit.
  const [cleanHead = "", cleanTail = "", ...errors] = redactTexts([head, tail, ...attempt.errors.map((e) => e.message)].map(hideCutText)).map((r) => r.text);
  const shown = errors.flatMap((message, i) => [errors.length > 1 ? `Error ${i + 1}:` : "Error:", cap(message, LIMITS.errorChars)]);
  return [cleanHead, ...shown, cleanTail].join("\n");
}

const isTrace = (a: Attachment): boolean => a.name === "trace" && a.file !== undefined;
const isSnapshot = (a: Attachment): boolean => a.name === "error-context" && a.file !== undefined;
const isImage = (a: Attachment): boolean => a.file !== undefined && (a.contentType === "image/png" || a.contentType === "image/jpeg");

const CUT = "<cut>";

/**
 * Playwright shortens some of what it prints before this code sees it, and half a secret no
 * longer matches its rule. Nor does what's left say where the secret began: an address, a
 * key or an IP can hold dots and dashes. So everything in one piece with the cut goes, back
 * to a space, a quote or a tag. Run on the text as it came, before redaction. (The marker
 * has no form a rule would take for a value.)
 *
 * This one is for text it marks with "…", or "..." at a line's end: a URL in a call's log
 * keeps its host. A short word, or one of letters only, stays: that's a page's "Loading…".
 */
function hideCutText(text: string): string {
  return text.replace(/(?<![^\s"'`<>…])[^\s"'`<>…]+(?:…|(?<=\.\.\.)$)/gm, (piece) => {
    const shown = piece.replace(/(?:…|\.\.\.)$/, "");
    if (shown.length < 8 || /^[A-Za-z]+$/.test(shown)) return piece;
    return `${/^https?:\/\/[^/@?#]+\//.exec(shown)?.[0] ?? ""}${CUT}`;
  });
}

/** The same for the request table, whose Name is cut to 42 characters and "...". */
function hideCutNames(table: string): string {
  return table.split("\n").map((row) =>
    row.replace(/^( *\d+\. +\S+ +\S+ +\S+ +)(\S.{41})\.\.\.(?= )/, (_, before: string, name: string) =>
      `${before}${`${/^[^?]*\?/.exec(name)?.[0] ?? ""}${CUT}`.padEnd(45)}`),
  ).join("\n");
}

function fromTrace(ctx: ToolContext, input: Input, view: TraceView, flags: string[]): string {
  const { attempt, label } = pickAttempt(ctx, input, "trace", (a) => a.attachments.some(isTrace));
  const file = ctx.bundle.path(attempt.attachments.find(isTrace)!.file!);
  const options = ctx.traceCli ? { workDir: ctx.workDir, cli: ctx.traceCli } : { workDir: ctx.workDir };
  const raw = traceText(file, view, flags, options);
  // The console view prints messages whole.
  const shown = view === "requests" ? hideCutNames(raw) : view === "actions" ? hideCutText(raw) : raw;
  // Trimmed line by line: a pattern for trailing space over the whole text can take
  // minutes on a long run of spaces, and this text comes from the page under test.
  const lines = redact(shown).text.split("\n").map((line) => line.trimEnd());
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  const contains = typeof input.contains === "string" ? input.contains.toLowerCase() : "";
  if (contains === "") return `${label}:\n${lines.join("\n")}`;
  // `actions` and `requests` print a header and a rule first; `console` prints neither.
  const header = lines[1]?.trimStart().startsWith("──") ? lines.slice(0, 2) : [];
  const rows = lines.slice(header.length);
  // A console message that spans lines is kept or left whole.
  const entries: string[] = [];
  for (const row of rows) {
    if (view === "console" && entries.length > 0 && !CONSOLE_ENTRY.test(row)) entries.push(`${entries.pop()}\n${row}`);
    else entries.push(row);
  }
  const kept = entries.filter((entry) => entry.toLowerCase().includes(contains));
  const note = view === "requests" ? `[${REQUEST_NAME}. The filter looks at every column, but at only that much of a URL: other requests may have this text in the rest of theirs.]\n` : "";
  if (kept.length === 0) return `${label}:\n${note}No lines contain ${JSON.stringify(input.contains)} (${rows.length} line(s) without the filter).`;
  return `${label}:\n${note}${[...header, ...kept].join("\n")}`;
}

/**
 * The trees in the error-context.md that Playwright saved, and nothing else from it.
 *
 * Playwright writes that file as a prompt for a model (errorContext.js, 1.65.1): its own
 * instructions, the test's title, each error's message, the tree a failed web-first check
 * was looking at, the page's tree, the test's source. It escapes none of it, and a title or
 * a message can hold a page's text. So a message with a fence and a heading of its own would
 * read as one more tree, or as the page's. The file alone can't settle which: this reads it
 * by the one layout Playwright writes, checks its errors against the report's (which hold
 * every line of the same messages), and refuses whatever doesn't fit.
 *
 * That holds for a page's text. It doesn't for test code that gives an error a stack unlike
 * its message: the report is made from the stack. Such code can show any page it likes anyway.
 */
function savedTrees(markdown: string, messages: string[]): { checks: string[]; page?: string } {
  const unsafe = (why: string): never => {
    throw new ToolProblem(`the saved page snapshot can't be read safely: ${why}. list_actions and view_screenshot show the page another way.`);
  };
  const layout = "it isn't laid out the way Playwright 1.65.1 writes it, the one layout this tool reads";
  // A fence line in a message is where a tree of the page's own making would start.
  // Playwright takes escape sequences out of the file's copy with a wider pattern than
  // stripAnsi's, one that also takes a run ending in a BEL: what's left of such a run here
  // has a control character in it, and may have stood in front of a fence there.
  if (messages.some((m) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(m))) unsafe("the error's text has a control character in it, which the file's copy may not have");
  if (messages.some((m) => m.split("\n").some((line) => line.startsWith("```")))) {
    unsafe("the error's text has a line that starts with ```, and the file doesn't tell such a line from the end of the error");
  }
  const lines = markdown.split("\n");
  // Only Playwright's own instructions come before this heading.
  let i = lines.indexOf("# Test info");
  if (i === -1 || lines[i + 1] !== "" || !lines[i + 2]?.startsWith("- Name: ") || !lines[i + 3]?.startsWith("- Location: ")) unsafe(layout);
  i += 4;
  const at = (line: string): boolean => lines[i] === "" && lines[i + 1] === line;
  /** The lines between the fence that opens at `i + 1` and the next line that closes one. */
  const block = (fits: (line: string) => boolean): string => {
    const end = lines.indexOf("```", i + 2);
    const body = lines.slice(i + 2, Math.max(end, i + 2));
    if (end === -1 || !body.every(fits)) unsafe(layout);
    i = end + 1;
    return body.join("\n");
  };
  // Every line of a tree is an item: Playwright quotes a page's text and escapes its line
  // breaks (yamlEscapeValueIfNeeded; probed on 1.65.1), so no text can close a tree's fence.
  const tree = (): string => block((line) => /^ *- /.test(line));
  const inFile: string[] = [];
  const checks: string[] = [];
  let page: string | undefined;
  if (at("# Error details")) {
    i += 2;
    while (at("```")) {
      inFile.push(block(() => true));
      if (at("```yaml")) checks.push(tree());
    }
  }
  if (at("# Page snapshot")) {
    i += 2;
    if (!at("```yaml")) unsafe(layout);
    page = tree();
  }
  if (at("# Test source")) {
    i += 2;
    if (!at("```ts")) unsafe(layout);
    // Each line has its number in front, so this block can't take in the rest of a file.
    block((line) => /^(?:[> ] \d+ *| +) \|(?: |$)/.test(line));
  }
  if (i !== lines.length) unsafe(layout);
  // The report can hold errors the file doesn't: a thrown value that isn't an Error, one
  // from after the file was written. The file's have to be some of them, in order.
  let next = 0;
  for (const message of inFile) {
    while (next < messages.length && !reportHolds(messages[next]!, message)) next++;
    if (next++ >= messages.length) unsafe("its errors aren't the ones the report has for this attempt");
  }
  return page === undefined ? { checks } : { checks, page };
}

/**
 * Whether a report's message is the one Playwright's reporter makes from this message of the
 * file's (formatError and parseErrorStack, 1.65.1): the message up to its first stack line,
 * a code frame, then the rest of it with the stack. Every line of the file's has to be
 * there: one the report lacks was never looked at for a fence.
 */
function reportHolds(report: string, message: string): boolean {
  const endsLine = (at: number): boolean => at === report.length || report[at] === "\n";
  // With no stack line, or nothing before the first, the reporter keeps the message whole.
  if (report.startsWith(message) && endsLine(message.length)) return true;
  // It cuts at the first stack line of the message as it was before its colours were taken
  // out, which may not be the first one here. So each is tried, up to a limit: this text
  // comes from the page under test, and a message can be nothing but stack lines.
  let same = 0;
  while (same < message.length && message[same] === report[same]) same++;
  let tried = 0;
  // `head` is where the part before a cut ends: the line break in front of a stack line.
  for (let head = message.indexOf("\n    at "); head !== -1 && head <= same && tried < LIMITS.stackCuts; head = message.indexOf("\n    at ", head + 1)) {
    if (head === 0 || !endsLine(head)) continue;
    tried++;
    const rest = message.slice(head);
    const at = report.indexOf(rest, head);
    if (at !== -1 && endsLine(at + rest.length)) return true;
  }
  return false;
}

function getPageState(ctx: ToolContext, input: Input): string {
  const { attempt, label } = pickAttempt(ctx, input, "page snapshot", (a) => a.attachments.some(isSnapshot));
  const markdown = readFileSync(ctx.bundle.path(attempt.attachments.find(isSnapshot)!.file!), "utf8");
  const { checks, page } = savedTrees(markdown, attempt.errors.map((e) => e.message).filter((m) => m !== ""));
  if (checks.length === 0 && page === undefined) throw new ToolProblem("the saved page snapshot has no accessibility tree in it");
  // When a web-first check fails, Playwright saves the tree of what the check was looking at
  // in place of the page's. Called "the page", one heading would mean that the page showed
  // no error message.
  const parts: string[] = [];
  if (checks.length > 0) {
    parts.push(`the accessibility tree saved with the failed check. It holds only the element the failed check looked at, or the page if it found no such element: the page may show more than this:\n${checks.join("\n")}`);
  }
  if (page !== undefined) parts.push(`the page's accessibility tree:\n${page}`);
  return `${label}, ${parts.join("\nAnd ")}`;
}

function viewScreenshot(ctx: ToolContext, input: Input): ToolOutput {
  if (!ctx.bundle.manifest.images) {
    throw new ToolProblem("screenshots are turned off for this repo: they can't be checked for secrets. Use get_page_state for what the page showed.");
  }
  const kind = (a: Attachment): string => /-(expected|actual|diff|previous)\.(?:png|jpe?g)$/.exec(a.name)?.[1] ?? "failure";
  const which = input.which as string | undefined;
  const wanted = (a: Attachment): boolean => isImage(a) && (which === undefined || kind(a) === which);
  const { attempt, label } = pickAttempt(ctx, input, which ? `${which} screenshot` : "screenshot", (a) => a.attachments.some(wanted));
  const images = attempt.attachments.filter(wanted);
  const image = images.find((a) => kind(a) === "diff") ?? images.find((a) => kind(a) === "failure") ?? images[0]!;
  const file = ctx.bundle.path(image.file!);
  const bytes = statSync(file).size;
  if (bytes > LIMITS.imageBytes) throw new ToolProblem(`${image.name} is ${bytes} bytes, over the ${LIMITS.imageBytes}-byte limit`);
  const head = Buffer.alloc(4);
  const fd = openSync(file, "r");
  try {
    readSync(fd, head, 0, 4, 0);
  } finally {
    closeSync(fd);
  }
  // A file cut short reads as zeros here, and is refused like any other non-image.
  const mediaType = head.readUInt32BE(0) === 0x89504e47 ? "image/png" : head.readUInt16BE(0) === 0xffd8 ? "image/jpeg" : undefined;
  if (!mediaType) throw new ToolProblem(`${image.name} isn't a PNG or JPEG image`);
  const others = attempt.attachments.filter(isImage).map(kind).filter((k) => k !== kind(image));
  return {
    text: `${label}: ${image.name} (${kind(image)})${others.length > 0 ? `. Also saved: ${[...new Set(others)].join(", ")}` : ""}`,
    image: { mediaType, file },
  };
}

interface DiffFile {
  path: string;
  text: string;
  added: number;
  removed: number;
}

/** A name as git prints it in a diff: quoted, with bytes as octal, when it isn't plain ASCII. */
function unquote(name: string): string {
  if (!name.startsWith('"') || !name.endsWith('"') || name.length < 2) return name;
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  const bytes: Buffer[] = [];
  for (const [part, octal, letter] of name.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|[^\\]+/g)) {
    if (octal !== undefined) bytes.push(Buffer.from([parseInt(octal, 8) & 0xff]));
    else if (letter !== undefined) bytes.push(letter in escapes ? Buffer.from([escapes[letter]!]) : Buffer.from(letter));
    else bytes.push(Buffer.from(part));
  }
  const plain = Buffer.concat(bytes).toString("utf8");
  // A line break or the like in a name would break the list it's shown in: leave it quoted.
  return /[\u0000-\u001f]/.test(plain) ? name : plain;
}

/**
 * The file one part of a diff changes, by its new name (its old one if it was deleted). The
 * `diff --git` line alone can't say where a name with a space ends, so it's the last resort,
 * for a file with no `+++` line: an empty or binary one, or a change of mode.
 */
function diffPath(lines: readonly string[]): string {
  const field = (start: string): string | undefined => {
    // Git puts a tab after a name that has a space in it.
    const line = lines.find((l) => l.startsWith(start))?.slice(start.length).replace(/\t$/, "");
    return line === undefined || line === "/dev/null" ? undefined : unquote(line);
  };
  const renamed = field("rename to ") ?? field("copy to ");
  if (renamed !== undefined) return renamed;
  const after = field("+++ ");
  if (after !== undefined) return after.replace(/^b\//, "");
  const before = field("--- ");
  if (before !== undefined) return before.replace(/^a\//, "");
  const names = (lines[0] ?? "").slice("diff --git ".length);
  const quoted = /^"a\/(?:[^"\\]|\\.)*" ("b\/(?:[^"\\]|\\.)*")$/.exec(names)?.[1];
  if (quoted) return unquote(quoted).replace(/^b\//, "");
  // Both names are the same here: "a/<name> b/<name>".
  const name = names.slice(2, 2 + (names.length - 5) / 2);
  return names === `a/${name} b/${name}` ? name : "(unknown)";
}

export function splitDiff(diff: string): DiffFile[] {
  return diff
    .split(/^(?=diff --git )/m)
    .filter((part) => part.startsWith("diff --git "))
    .map((text) => {
      const lines = text.split("\n");
      const hunk = lines.findIndex((l) => l.startsWith("@@"));
      // Past the +++ line, every + or - is a change: a changed line may itself start with ++.
      const body = lines.slice(Math.max(lines.findIndex((l) => l.startsWith("+++ ")), 0) + 1);
      return {
        path: diffPath(hunk < 0 ? lines : lines.slice(0, hunk)),
        text,
        added: body.filter((l) => l.startsWith("+")).length,
        removed: body.filter((l) => l.startsWith("-")).length,
      };
    });
}

/**
 * As many whole lines from `start` as fit in one result, and where to go on from. The note
 * is inside the limit, so `forModel` has nothing left to cut: a second cut would replace
 * the note with a wrong one.
 */
function linesThatFit(lines: readonly string[], start: number): string {
  const room = LIMITS.resultChars - 200;
  let end = start - 1;
  let used = 0;
  while (end < lines.length && used + lines[end]!.length + 1 <= room) used += lines[end++]!.length + 1;
  let body = lines.slice(start - 1, end).join("\n");
  if (end < start) {
    const line = lines[start - 1]!;
    body = `${line.slice(0, room)}\n[this line is ${line.length} characters: only its start is shown]`;
    end = start;
  }
  return end < lines.length ? `${body}\n[cut: lines ${start}-${end} of ${lines.length}. Call again with start_line ${end + 1}.]` : body;
}

function getDiff(ctx: ToolContext, input: Input): string {
  if (!ctx.bundle.has(BUNDLE_FILES.diff)) throw new ToolProblem("this bundle has no diff");
  const diff = readFileSync(ctx.bundle.path(BUNDLE_FILES.diff), "utf8");
  const files = splitDiff(diff);
  const list = files.map((f) => `  ${f.path}  +${f.added} -${f.removed}`).join("\n");
  if (typeof input.file === "string") {
    const wanted = input.file.replace(/^\.?\//, "");
    const file = files.find((f) => f.path === wanted);
    if (!file) throw new ToolProblem(`the diff doesn't change ${JSON.stringify(input.file)}. Changed files:\n${list}`);
    const lines = redact(file.text).text.replace(/\n$/, "").split("\n");
    const start = (input.start_line as number | undefined) ?? 1;
    if (start > lines.length) throw new ToolProblem(`the diff of ${JSON.stringify(input.file)} has ${lines.length} line(s)`);
    return linesThatFit(lines, start);
  }
  if (input.start_line !== undefined) throw new ToolProblem("start_line needs a file: it counts the lines of one file's diff");
  const clean = redact(diff).text;
  if (clean.length <= LIMITS.resultChars) return clean;
  return `The diff is ${diff.length} characters, too long to return whole. Ask for one file. ${files.length} changed file(s):\n${list}`;
}

/** The real path of a file or folder under source/. */
function sourcePath(ctx: ToolContext, path: string): string {
  if (!ctx.bundle.has(BUNDLE_FILES.source)) throw new ToolProblem("this bundle has no source");
  const root = ctx.bundle.path(BUNDLE_FILES.source);
  try {
    const real = ctx.bundle.path(join(BUNDLE_FILES.source, path));
    if (real !== root && !real.startsWith(root + sep)) throw new BundlePathError("outside the source");
    return real;
  } catch (e) {
    if (e instanceof BundlePathError) throw new ToolProblem(`no such file in the repo: ${JSON.stringify(path)}`);
    throw e;
  }
}

/** A file's first bytes, or all of a shorter one. */
function readHead(file: string, bytes: number): Buffer {
  const head = Buffer.alloc(bytes);
  const fd = openSync(file, "r");
  try {
    return head.subarray(0, readSync(fd, head, 0, bytes, 0));
  } finally {
    closeSync(fd);
  }
}

const isBinary = (buf: Buffer): boolean => buf.subarray(0, 8000).includes(0);

/**
 * Redacts a file's text without moving its lines: a secret that ran over several lines
 * leaves as many line breaks after its placeholder, so line numbers still match the
 * source and a stack trace.
 */
export function redactKeepingLines(text: string, options: RedactOptions = {}): string {
  return redactAllKeepingLines([text], options)[0]!;
}

/** The same for several files at once, so one value has one placeholder in all of them. */
export function redactAllKeepingLines(texts: readonly string[], options: RedactOptions = {}): string[] {
  return redactTexts(texts, options).map(({ text: redacted, matches }, i) => {
    if (!matches.some((m) => m.value.includes("\n"))) return redacted;
    const text = texts[i]!;
    let out = "";
    let at = 0;
    for (const m of matches) {
      if (m.start < at) continue; // inside the match before it, which already covers it
      out += text.slice(at, m.start) + m.placeholder + "\n".repeat(m.value.split("\n").length - 1);
      at = m.end;
    }
    return out + text.slice(at);
  });
}
const clip = (line: string): string => (line.length > LIMITS.lineChars ? `${line.slice(0, LIMITS.lineChars)}…` : line);

function readFile(ctx: ToolContext, input: Input): string {
  const file = sourcePath(ctx, input.path as string);
  if (!statSync(file).isFile()) throw new ToolProblem(`${JSON.stringify(input.path)} is a folder: ${readdirSync(file).slice(0, 50).join(", ")}`);
  const buf = readFileSync(file);
  if (isBinary(buf)) throw new ToolProblem(`${JSON.stringify(input.path)} isn't a text file (${buf.length} bytes)`);
  const lines = redactKeepingLines(buf.toString("utf8")).replace(/\n$/, "").split("\n");
  const start = (input.start_line as number | undefined) ?? 1;
  if (start > lines.length) throw new ToolProblem(`${JSON.stringify(input.path)} has ${lines.length} line(s)`);
  const asked = (input.end_line as number | undefined) ?? lines.length;
  if (asked < start) throw new ToolProblem("end_line is before start_line");
  const end = Math.min(asked, lines.length, start + LIMITS.fileLines - 1);
  const width = String(end).length;
  const body = lines.slice(start - 1, end).map((line, i) => `${String(start + i).padStart(width)} | ${clip(line)}`);
  const more = end < Math.min(asked, lines.length) ? `\n[cut at ${LIMITS.fileLines} lines. Call again with start_line ${end + 1}.]` : "";
  return `${input.path}, lines ${start}-${end} of ${lines.length}:\n${body.join("\n")}${more}`;
}

function searchCode(ctx: ToolContext, input: Input): string {
  const root = sourcePath(ctx, "");
  const query = input.query as string;
  const files: { name: string; text: string }[] = [];
  const named = (path: string): string => relative(root, path).split(sep).join("/");
  let bytes = 0;
  let stoppedAt: string | undefined;
  const tooBig: string[] = [];
  const visit = (path: string): void => {
    if (stoppedAt !== undefined) return;
    // lstat, so a symlink is neither a folder nor a file here and is never followed: where
    // one leads isn't part of the repo's text.
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        if (name !== "node_modules" && name !== ".git") visit(join(path, name));
      }
      return;
    }
    if (!stat.isFile()) return;
    if (bytes > LIMITS.searchBytes) {
      stoppedAt = named(path);
      return;
    }
    if (stat.size > LIMITS.searchFileBytes) {
      // Said whatever it holds: "it has the text" would answer a query about a secret.
      if (!isBinary(readHead(path, 8000))) tooBig.push(named(path));
      return;
    }
    const buf = readFileSync(path);
    // A file without the text can't have a matching line, so most files stop here.
    if (isBinary(buf) || !buf.includes(query)) return;
    bytes += buf.length;
    files.push({ name: named(path), text: buf.toString("utf8") });
  };
  visit(typeof input.path === "string" ? sourcePath(ctx, input.path) : root);

  // The match itself is on the redacted lines, so a query can't probe for what was
  // hidden; and the files are redacted together, so a placeholder means one value
  // wherever it shows up in the result.
  const matches: string[] = [];
  let over = false;
  // Room for the notes below: past the limit `forModel` would cut them off the end.
  const room = LIMITS.resultChars - 1500;
  let used = 0;
  redactAllKeepingLines(files.map((f) => f.text)).forEach((text, n) => {
    text.split("\n").forEach((line, i) => {
      if (!line.includes(query)) return;
      const match = `${files[n]!.name}:${i + 1}: ${clip(line.trim())}`;
      if (matches.length < LIMITS.searchMatches && used + match.length <= room) {
        matches.push(match);
        used += match.length + 1;
      } else over = true;
    });
  });
  // A search that skipped something must say so, or "no lines" reads as "it isn't there".
  const notes = [
    ...(over ? [`[cut: there are more matches than these ${matches.length}. Narrow the query or give a path.]`] : []),
    ...(tooBig.length > 0 ? [`[not searched: ${tooBig.length} file(s) over ${LIMITS.searchFileBytes} bytes, such as ${clip(tooBig[0]!)}. read_file can read them.]`] : []),
    ...(stoppedAt !== undefined ? [`[stopped before ${clip(stoppedAt)}: the files so far hold too much text. Give a path to search the rest.]`] : []),
  ];
  const partial = tooBig.length > 0 || stoppedAt !== undefined;
  const found = matches.length > 0 ? matches : [`No lines contain ${JSON.stringify(query)}${partial ? " in the files searched" : ""}.`];
  return [...found, ...notes].join("\n");
}

const consoleFlags = (level: unknown): string[] => (level === "errors" ? ["--errors-only"] : level === "warnings" ? ["--warnings"] : []);

const HANDLERS: Record<string, (ctx: ToolContext, input: Input) => string | ToolOutput> = {
  get_failure: getFailure,
  list_actions: (ctx, input) => fromTrace(ctx, input, "actions", input.errors_only === true ? ["--errors-only"] : []),
  get_console: (ctx, input) => fromTrace(ctx, input, "console", consoleFlags(input.level)),
  get_requests: (ctx, input) => fromTrace(ctx, input, "requests", input.failed_only === true ? ["--failed"] : []),
  get_page_state: getPageState,
  view_screenshot: viewScreenshot,
  get_diff: getDiff,
  read_file: readFile,
  search_code: searchCode,
};

/** Text on its way to a model: secrets and personal data replaced, then cut to the limit. */
export function forModel(text: string): string {
  return cap(redact(text).text);
}

/**
 * Runs one tool call. Never throws for anything a model can cause: a bad name, bad
 * input, a path outside the bundle or a missing file comes back as an error result.
 */
export function runTool(ctx: ToolContext, name: string, input: unknown): ToolOutput {
  const tool = TOOLS.find((t) => t.name === name);
  const handler = HANDLERS[name];
  if (!tool || !handler) return { text: `Error: there is no tool named ${forModel(JSON.stringify(name))}`, isError: true };
  try {
    const out = handler(ctx, checkInput(tool, input));
    return typeof out === "string" ? { text: forModel(out) } : { ...out, text: forModel(out.text) };
  } catch (e) {
    if (e instanceof ToolProblem || e instanceof TraceError || e instanceof BundlePathError) {
      return { text: forModel(`Error: ${e.message}`), isError: true };
    }
    throw e;
  }
}
