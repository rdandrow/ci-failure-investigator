// A labeled case: one known fault in the shop app, and what a correct diagnosis says.
// Each is a folder in evals/cases/ with:
//
//   case.json       where the fault is and what the machine does (CaseFile below)
//   label.json      the answer (LabelFile below). Never read by anything that builds a bundle
//   pr.md           the PR's title, a blank line, then its description
//   harmless.patch  changes that break nothing. Every case has some, so a diff alone
//                   never means "this is it"
//   fault.patch     the fault. Absent when it's in the machine
//
// A copy (`copyOf`) is another case's bundle with evidence taken out, so it has only
// case.json and label.json. Patches are relative to the shop's root.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "../../src/agent/tools.ts";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const CASES_DIR = join(ROOT, "evals", "cases");

export const CAUSES = ["product", "test", "outdated_test", "environment", "unknown"] as const;
export type Cause = (typeof CAUSES)[number];

/** What a copy can have taken out of its bundle. */
export const PARTS = ["trace", "page_state", "screenshot", "diff", "source", "pr_text", "log"] as const;
export type Part = (typeof PARTS)[number];

/** What a case changes about the machine it runs on (evals/image/run.sh). */
export interface Machine {
  database?: "stopped";
  carrierFailRate?: number;
}

export interface CaseFile {
  /**
   * Where the fault is: in what the PR changes, already in the repo before the PR, or in
   * the machine. The last two make the diff innocent.
   */
  fault?: "pr" | "repo" | "machine";
  machine?: Machine;
  copyOf?: string;
  remove?: Part[];
}

/** Something that settles the cause: text a tool returns when called on the case's bundle. */
export interface Evidence {
  tool: string;
  input: Record<string, unknown>;
  contains: string;
}

export interface LabelFile {
  cause: Cause;
  intermittent: "yes" | "no";
  /** The fault, in a sentence. */
  fault: string;
  /** Why this cause and not the next most likely one. */
  why: string;
  /** Titles of the tests the fault makes fail. No other test may fail. */
  fails: string[];
  /** At least one must be cited. For `unknown`: none, since nothing in the bundle settles it. */
  evidence: Evidence[];
  /** The date the owner approved this label, or null. No score counts before that. */
  approved: string | null;
}

export interface Case {
  id: string;
  dir: string;
  file: CaseFile;
  label: LabelFile;
  /** Absent for a copy: it has its original's. */
  pr?: { title: string; body: string };
}

export class CaseError extends Error {}

const ID = /^shop-\d\d$/;

function readJson(file: string, keys: readonly string[]): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new CaseError(`${file} can't be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new CaseError(`${file} isn't a JSON object`);
  for (const key of Object.keys(parsed)) {
    // A misspelled key would be ignored, and the case would quietly test something else.
    if (!keys.includes(key)) throw new CaseError(`${file} has an unknown key: ${key}`);
  }
  return parsed as Record<string, unknown>;
}

export function loadCase(id: string, casesDir = CASES_DIR): Case {
  if (!ID.test(id)) throw new CaseError(`not a case id: ${id}`);
  const dir = join(casesDir, id);
  if (!existsSync(dir)) throw new CaseError(`no such case: ${id}`);
  const file = readJson(join(dir, "case.json"), ["fault", "machine", "copyOf", "remove"]) as CaseFile;
  const label = readJson(join(dir, "label.json"), ["cause", "intermittent", "fault", "why", "fails", "evidence", "approved"]) as unknown as LabelFile;
  const problem = (text: string): never => {
    throw new CaseError(`${id}: ${text}`);
  };
  const has = (name: string): boolean => existsSync(join(dir, name));

  if (!CAUSES.includes(label.cause)) problem(`unknown cause ${JSON.stringify(label.cause)}`);
  if (label.intermittent !== "yes" && label.intermittent !== "no") problem('intermittent must be "yes" or "no"');
  for (const key of ["fault", "why"] as const) if (typeof label[key] !== "string" || label[key] === "") problem(`the label has no ${key}`);
  if (!Array.isArray(label.fails) || label.fails.length === 0) problem("the label names no failing test");
  if (!Array.isArray(label.evidence)) problem("the label has no evidence list");
  if ((label.cause === "unknown") !== (label.evidence.length === 0)) problem("a label needs evidence, except an unknown one, which has none");
  for (const e of label.evidence) {
    if (!TOOLS.some((t) => t.name === e.tool)) problem(`evidence names a tool that doesn't exist: ${e.tool}`);
    if (typeof e.contains !== "string" || e.contains.length < 4) problem("evidence needs a text to look for (contains)");
  }
  if (label.approved !== null && !/^\d{4}-\d\d-\d\d$/.test(label.approved)) problem("approved must be a date or null");

  if (file.copyOf !== undefined) {
    if (!file.remove || file.remove.length === 0) problem("a copy needs something to remove");
    for (const part of file.remove!) if (!PARTS.includes(part)) problem(`can't remove ${JSON.stringify(part)}`);
    if (file.fault || file.machine || has("fault.patch") || has("harmless.patch") || has("pr.md")) problem("a copy has only case.json and label.json");
    return { id, dir, file, label };
  }
  if (file.remove) problem("only a copy can remove evidence");
  if (!["pr", "repo", "machine"].includes(file.fault ?? "")) problem('fault must be "pr", "repo" or "machine"');
  if ((file.fault === "machine") !== (file.machine !== undefined)) problem("a machine fault needs `machine`, and no other fault has it");
  if ((file.fault === "machine") === has("fault.patch")) problem("a fault is either in fault.patch or in the machine");
  if (!has("harmless.patch")) problem("no harmless.patch: a diff with only the fault gives it away");
  if (!has("pr.md")) problem("no pr.md");
  const [title = "", blank, ...body] = readFileSync(join(dir, "pr.md"), "utf8").trimEnd().split("\n");
  if (title === "" || blank !== "" || body.length === 0) problem("pr.md needs a title, a blank line and a description");
  return { id, dir, file, label, pr: { title, body: body.join("\n") } };
}

export function caseIds(casesDir = CASES_DIR): string[] {
  return readdirSync(casesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

/** Every case, with each copy checked against its original. */
export function loadCases(casesDir = CASES_DIR): Case[] {
  const cases = caseIds(casesDir).map((id) => loadCase(id, casesDir));
  for (const c of cases) {
    if (c.file.copyOf === undefined) continue;
    const original = cases.find((o) => o.id === c.file.copyOf);
    if (!original || original.file.copyOf !== undefined) throw new CaseError(`${c.id}: copyOf must name a case that isn't a copy`);
    if (JSON.stringify(original.label.fails) !== JSON.stringify(c.label.fails) || original.label.intermittent !== c.label.intermittent) {
      throw new CaseError(`${c.id}: a copy fails the way its original does, so fails and intermittent must match ${original.id}'s`);
    }
  }
  return cases;
}

/** The files git has (or would add) under a folder of this repo, as paths from its root. */
export function publishable(folder: string): string[] {
  return execFileSync("git", ["-C", ROOT, "ls-files", "-z", "-co", "--exclude-standard", "--", folder], { encoding: "utf8" })
    .split("\0")
    .filter((f) => f !== "" && existsSync(join(ROOT, f)))
    .sort();
}

/**
 * What a check puts a case's run through: the code that builds the bundle and the code that
 * answers for the agent's tools, each with all it imports (the report reader, the grouping
 * of failures, redaction, the trace command). A change to any of it can change what a
 * label's evidence finds, so it counts as a change to every case.
 */
const CHECKED_WITH = ["src/agent/tools.ts", "src/collect/build.ts"];

type ReadFile = (file: string) => Buffer;
const fromRoot: ReadFile = (file) => readFileSync(join(ROOT, file));

/** Those files and every file of this repo they import, however far down, as paths from its root. */
export function checkedWith(entries: string[] = CHECKED_WITH, read: ReadFile = fromRoot): string[] {
  const found = new Set<string>();
  const todo = [...entries];
  for (let file = todo.pop(); file !== undefined; file = todo.pop()) {
    if (found.has(file)) continue;
    found.add(file);
    // Every import here names a file, with its ".ts": Node runs this code as it is.
    for (const [, to] of read(file).toString("utf8").matchAll(/\bfrom\s+["'](\.{1,2}\/[^"'\n]+)["']/g)) todo.push(posix.join(posix.dirname(file), to!));
  }
  return [...found].sort();
}

/**
 * A reader that keeps that code as it is now. A run of every case takes 20 minutes, and the
 * code that checks the last one was loaded at the start: an edit made meanwhile isn't what
 * checked it, and mustn't be what its record names.
 */
export function frozen(read: ReadFile = fromRoot): ReadFile {
  const kept = new Map(checkedWith(CHECKED_WITH, read).map((file) => [file, read(file)]));
  return (file) => kept.get(file) ?? read(file);
}
const asLoaded = frozen();

/**
 * A hash of everything a case's checks depend on: the shop, the machine, the case, what its
 * label expects to see, and the code that looks for it. If it differs from the one in
 * checks.json, the case has changed since it was checked. The label's cause, wording and
 * approval aren't in it: they change no run.
 */
export function inputsHash(c: Case, original?: Case, read: ReadFile = asLoaded): string {
  const hash = createHash("sha256");
  const add = (name: string, content: Buffer | string): void => {
    hash.update(`${name}\0${content.length}\0`).update(content);
  };
  for (const file of [...publishable("apps/shop"), ...publishable("evals/image"), ...checkedWith(CHECKED_WITH, read)]) add(file, read(file));
  for (const each of original ? [original, c] : [c]) {
    for (const name of ["case.json", "pr.md", "harmless.patch", "fault.patch"]) {
      const file = join(each.dir, name);
      if (existsSync(file)) add(`${each.id}/${name}`, readFileSync(file));
    }
    add(`${each.id}/label`, JSON.stringify([each.label.fails, each.label.intermittent, each.label.evidence]));
  }
  return hash.digest("hex");
}
