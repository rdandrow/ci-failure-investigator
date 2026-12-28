// Whether a case's bundle can be diagnosed the way its label says: the evidence is there,
// seen through the agent's own tools, or for a copy with evidence removed, it isn't.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runTool } from "../../src/agent/tools.ts";
import { BUNDLE_FILES, openBundle } from "../../src/bundle/bundle.ts";
import type { Attachment, Report } from "../../src/bundle/report.ts";
import { groupFailures } from "../../src/rules/group.ts";
import type { Evidence, LabelFile, Part } from "./case.ts";

const ATTACHMENTS: Partial<Record<Part, (a: Attachment) => boolean>> = {
  trace: (a) => a.name === "trace",
  page_state: (a) => a.name === "error-context",
  screenshot: (a) => a.contentType.startsWith("image/"),
};

/** Takes parts out of a bundle, as if the run had never saved them. */
export function removeParts(bundleDir: string, parts: readonly Part[]): void {
  const reportFile = join(bundleDir, BUNDLE_FILES.report);
  const report = JSON.parse(readFileSync(reportFile, "utf8")) as Report;
  for (const attempt of report.tests.flatMap((t) => t.attempts)) {
    attempt.attachments = attempt.attachments.filter((a) => {
      if (!parts.some((part) => ATTACHMENTS[part]?.(a))) return true;
      if (a.file) rmSync(join(bundleDir, a.file), { force: true });
      return false;
    });
  }
  writeFileSync(reportFile, `${JSON.stringify(report, null, 1)}\n`);
  if (parts.includes("diff")) rmSync(join(bundleDir, BUNDLE_FILES.diff), { force: true });
  if (parts.includes("source")) rmSync(join(bundleDir, BUNDLE_FILES.source), { recursive: true, force: true });
  if (parts.includes("log")) rmSync(join(bundleDir, BUNDLE_FILES.log), { force: true });
  if (parts.includes("pr_text")) rmSync(join(bundleDir, BUNDLE_FILES.pr), { force: true });
}

/** Whether a tool call on some failure group of the bundle returns the evidence's text. */
function reachable(bundleDir: string, evidence: Evidence, workDir: string): boolean {
  const bundle = openBundle(bundleDir);
  return groupFailures(bundle.report).groups.some((group) => {
    const out = runTool({ bundle, group, workDir }, evidence.tool, evidence.input);
    return out.isError !== true && out.text.includes(evidence.contains);
  });
}

/**
 * Whether any tool that reports on the run itself shows the text, for any test and attempt.
 * The code and the diff aren't looked at: the words can be there as a template, which says
 * what could happen and not what did.
 */
function shownAnywhere(bundleDir: string, text: string, workDir: string): boolean {
  const bundle = openBundle(bundleDir);
  return groupFailures(bundle.report).groups.some((group) =>
    group.tests.some((t, i) =>
      t.attempts.some((_, n) =>
        ["get_failure", "list_actions", "get_console", "get_requests", "get_page_state"].some((tool) => {
          const out = runTool({ bundle, group, workDir }, tool, { test: i + 1, attempt: n + 1 });
          return out.isError !== true && out.text.includes(text);
        }),
      ),
    ),
  );
}

const describe = (e: Evidence): string => `${e.tool} ${JSON.stringify(e.input)}: ${JSON.stringify(e.contains)}`;

export function checkEvidence(bundleDir: string, label: LabelFile, workDir: string, original?: LabelFile): string[] {
  const problems: string[] = [];
  const groups = groupFailures(openBundle(bundleDir).report);
  if (groups.groups.length === 0) problems.push("the bundle has no failure group, so there is nothing to diagnose");
  for (const group of groups.groups) {
    if (group.intermittent !== label.intermittent) problems.push(`group ${group.id} is intermittent: ${group.intermittent}, and the label says ${label.intermittent}`);
  }
  for (const e of label.evidence) if (!reachable(bundleDir, e, workDir)) problems.push(`the evidence isn't in the bundle: ${describe(e)}`);
  // For a copy whose symptom is the same as its original's, get_failure still shows it: that
  // alone settled nothing, or the original's label wouldn't need the rest.
  for (const e of original?.evidence ?? []) if (e.tool !== "get_failure" && (reachable(bundleDir, e, workDir) || shownAnywhere(bundleDir, e.contains, workDir))) problems.push(`the evidence that settles it is still there: ${describe(e)}`);
  return problems;
}

/** The label's own words in anything the agent can read would hand it the answer. */
export function findLeaks(bundleDir: string, id: string, label: LabelFile): string[] {
  const problems: string[] = [];
  for (const name of [BUNDLE_FILES.manifest, BUNDLE_FILES.report, BUNDLE_FILES.pr, BUNDLE_FILES.diff, BUNDLE_FILES.log]) {
    const file = join(bundleDir, name);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    // In a JSON file the same words have their quotes escaped.
    const written = (words: string): string => (name.endsWith(".json") ? JSON.stringify(words).slice(1, -1) : words);
    for (const secret of [id, label.fault, label.why]) if (text.includes(written(secret))) problems.push(`${name} holds ${JSON.stringify(secret)}`);
  }
  return problems;
}
