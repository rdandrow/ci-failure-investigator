// Reads a Playwright HTML report (the folder with index.html and data/). The page embeds
// its data as a base64 zip: report.json, and one JSON file per spec file with every
// attempt's errors, steps and attachments.
//
// Everything in a report is untrusted, so each value is checked for its type as it's read
// and a missing or wrong one becomes an empty default instead of a crash.
import { readFileSync } from "node:fs";
import { readZip, ZipError } from "../bundle/zip.ts";
import {
  REPORT_VERSION,
  stripAnsi,
  type Attachment,
  type Attempt,
  type FailedTest,
  type Report,
  type Step,
} from "../bundle/report.ts";

export class ReportError extends Error {}

/** What the report says about the run it came from. Absent outside CI. */
export interface ReportCi {
  commit?: string;
  baseCommit?: string;
  prNumber?: number;
  prTitle?: string;
  runUrl?: string;
}

export interface HtmlReport {
  report: Report;
  ci: ReportCi;
  /** The diff Playwright recorded, when its git metadata was turned on. */
  gitDiff?: string;
  /**
   * For each attachment of a failed test, the file it names in the report's folder
   * (`data/<hash>.<ext>`). Names that aren't of that form are left out.
   */
  attachmentFiles: string[];
}

const MARKER = "data:application/zip;base64,";
const DATA_FILE = /^data\/[0-9a-f]{8,64}\.[a-z0-9]{1,8}$/;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** The zip a report page embeds. */
export function embeddedZip(html: string): Buffer {
  const start = html.indexOf(MARKER);
  if (start < 0) throw new ReportError("not a Playwright HTML report: it has no embedded data");
  let end = start + MARKER.length;
  while (end < html.length && /[A-Za-z0-9+/=]/.test(html.charAt(end))) end++;
  return Buffer.from(html.slice(start + MARKER.length, end), "base64");
}

export function readHtmlReport(indexHtml: string): HtmlReport {
  let zip: ReturnType<typeof readZip>;
  try {
    zip = readZip(embeddedZip(readFileSync(indexHtml, "utf8")));
  } catch (e) {
    if (e instanceof ZipError) throw new ReportError(`the report's embedded data is damaged (${e.message}); was the download cut short?`);
    throw e;
  }
  const json = (name: string): Json => {
    const entry = zip.get(name);
    if (!entry) throw new ReportError(`the report's data has no ${name}`);
    try {
      return obj(JSON.parse(entry.read().toString("utf8")));
    } catch (e) {
      throw new ReportError(`the report's ${name} can't be read (${e instanceof Error ? e.message : String(e)})`);
    }
  };

  const top = json("report.json");
  const stats = obj(top.stats);
  const attachmentFiles = new Set<string>();
  const tests: FailedTest[] = [];
  for (const f of arr(top.files)) {
    const summary = obj(f);
    const failed = arr(summary.tests).some((t) => isFailure(obj(t).outcome));
    const fileId = str(summary.fileId);
    if (!failed || !/^[0-9a-f]+$/.test(fileId)) continue;
    for (const t of arr(json(`${fileId}.json`).tests)) {
      const test = obj(t);
      if (isFailure(test.outcome)) tests.push(readTest(test, str(summary.fileName), attachmentFiles));
    }
  }

  const metadata = obj(top.metadata);
  const ci = obj(metadata.ci);
  const pr = /\/pull\/(\d+)$/.exec(str(ci.prHref));
  const reportCi: ReportCi = {};
  if (optStr(ci.commitHash)) reportCi.commit = str(ci.commitHash);
  if (optStr(ci.prBaseHash)) reportCi.baseCommit = str(ci.prBaseHash);
  if (pr?.[1]) reportCi.prNumber = Number(pr[1]);
  if (optStr(ci.prTitle)) reportCi.prTitle = str(ci.prTitle);
  if (optStr(ci.buildHref)) reportCi.runUrl = str(ci.buildHref);

  const result: HtmlReport = {
    report: {
      version: REPORT_VERSION,
      stats: {
        total: num(stats.total),
        expected: num(stats.expected),
        unexpected: num(stats.unexpected),
        flaky: num(stats.flaky),
        skipped: num(stats.skipped),
      },
      projects: arr(top.projectNames).map(str),
      globalErrors: arr(top.errors).map((e) => stripAnsi(str(obj(e).message) || str(e))).filter((m) => m !== ""),
      tests,
    },
    ci: reportCi,
    attachmentFiles: [...attachmentFiles],
  };
  const gitDiff = optStr(metadata.gitDiff);
  if (gitDiff) result.gitDiff = gitDiff;
  return result;
}

const isFailure = (outcome: unknown): outcome is "unexpected" | "flaky" => outcome === "unexpected" || outcome === "flaky";

function readTest(test: Json, fileName: string, attachmentFiles: Set<string>): FailedTest {
  const location = obj(test.location);
  return {
    id: str(test.testId),
    file: str(location.file) || fileName,
    line: num(location.line),
    column: num(location.column),
    title: str(test.title),
    path: arr(test.path).map(str),
    project: str(test.projectName),
    outcome: test.outcome === "flaky" ? "flaky" : "unexpected",
    attempts: arr(test.results).map((r): Attempt => {
      const result = obj(r);
      return {
        retry: num(result.retry),
        status: str(result.status),
        durationMs: num(result.duration),
        startTime: str(result.startTime),
        errors: arr(result.errors).map((e) => ({ message: stripAnsi(str(obj(e).message) || str(e)) })),
        steps: arr(result.steps).map(readStep),
        attachments: arr(result.attachments).map((a): Attachment => {
          const attachment = obj(a);
          const path = str(attachment.path);
          const out: Attachment = { name: str(attachment.name), contentType: str(attachment.contentType) };
          if (DATA_FILE.test(path)) {
            attachmentFiles.add(path);
            out.file = `attachments/${path.slice("data/".length)}`;
          }
          return out;
        }),
      };
    }),
  };
}

function readStep(s: unknown): Step {
  const step = obj(s);
  const location = obj(step.location);
  const out: Step = {
    title: str(step.title),
    durationMs: num(step.duration),
    failed: step.error !== undefined && step.error !== null,
    steps: arr(step.steps).map(readStep),
  };
  if (optStr(location.file)) out.location = `${str(location.file)}:${num(location.line)}:${num(location.column)}`;
  return out;
}
