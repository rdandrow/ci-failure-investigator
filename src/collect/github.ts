// A PR's title and description as they were at a given time. A PR is often edited after
// its run fails (to explain the failure, or once it's fixed), and a bundle may hold
// nothing written after the failure (CLAUDE.md rule 4). GitHub keeps the history.
//
// Reads with the `gh` command, which must be signed in. Nothing is written to GitHub.
import { execFileSync } from "node:child_process";
import type { PullRequest } from "../bundle/bundle.ts";

export class GitHubError extends Error {}

type Gh = (args: string[]) => string;
const runGh: Gh = (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

/** Why gh failed, in gh's own words: what it wrote to stderr, not the command that ran. */
function reason(e: unknown): string {
  const stderr = typeof e === "object" && e !== null && "stderr" in e ? String(e.stderr).trim() : "";
  if (stderr) return stderr.split("\n").find((l) => l.trim() !== "")!.trim().slice(0, 300);
  if (typeof e === "object" && e !== null && "code" in e && e.code === "ENOENT") return "the gh command isn't installed";
  return e instanceof Error ? (e.message.split("\n")[0] ?? "").slice(0, 300) : String(e);
}

/** One saved version of a description: `body` took effect at `editedAt`. */
export interface BodyEdit {
  editedAt: string;
  body: string;
}

export interface TitleChange {
  at: string;
  previousTitle: string;
}

/**
 * The description at `at`. GitHub records an edit history only once a description has
 * been edited, and then the first entry is the original, dated when the PR was opened.
 * With no history the current description is the only one there has been.
 */
export function bodyAt(current: string, edits: readonly BodyEdit[], at: string): string {
  const time = Date.parse(at);
  if (edits.length === 0) return current;
  let best: BodyEdit | undefined;
  for (const edit of edits) {
    const edited = Date.parse(edit.editedAt);
    if (edited <= time && (!best || edited >= Date.parse(best.editedAt))) best = edit;
  }
  if (!best) throw new GitHubError(`the PR's description has no version from before ${at}`);
  return best.body;
}

/** The title at `at`: the one the first later rename replaced, or the current one. */
export function titleAt(current: string, changes: readonly TitleChange[], at: string): string {
  const time = Date.parse(at);
  const later = changes.filter((c) => Date.parse(c.at) > time).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return later[0]?.previousTitle ?? current;
}

/**
 * The parents of a commit, from GitHub. For the commit a PR's run tested (a merge GitHub
 * makes, which no clone has), they are the base branch as it was and the PR's head.
 */
export function fetchCommitParents(repo: string, sha: string, gh: Gh = runGh): string[] {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new GitHubError(`can't look up commit ${JSON.stringify(sha)} of ${JSON.stringify(repo)}`);
  }
  try {
    // The git-data endpoint: the other one builds the commit's whole diff to answer.
    const commit = JSON.parse(gh(["api", `repos/${repo}/git/commits/${sha}`])) as { parents?: { sha?: unknown }[] };
    const parents = (commit.parents ?? []).map((p) => p.sha).filter((p): p is string => typeof p === "string");
    if (parents.length === 0) throw new Error("it has no parents");
    return parents;
  } catch (e) {
    throw new GitHubError(`gh couldn't read commit ${sha.slice(0, 12)} of ${repo}: ${reason(e)}`);
  }
}

const QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
  title body createdAt
  userContentEdits(first:100){totalCount nodes{editedAt diff}}
  timelineItems(itemTypes:[RENAMED_TITLE_EVENT],first:100){filteredCount nodes{... on RenamedTitleEvent{createdAt previousTitle}}}
}}}`;


/** `repo` is `owner/name`. Throws GitHubError when the answer can't be trusted to be complete. */
export function fetchPullRequestAt(repo: string, number: number, at: string, gh: Gh = runGh): PullRequest {
  const [owner, name] = repo.split("/");
  if (!owner || !name || !Number.isInteger(number) || Number.isNaN(Date.parse(at))) {
    throw new GitHubError(`can't look up PR ${number} of ${JSON.stringify(repo)} at ${JSON.stringify(at)}`);
  }
  let pr;
  try {
    const out = gh(["api", "graphql", "-f", `query=${QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`]);
    pr = JSON.parse(out).data.repository.pullRequest;
  } catch (e) {
    throw new GitHubError(`gh couldn't read PR ${number} of ${repo}: ${reason(e)}`);
  }
  if (!pr) throw new GitHubError(`${repo} has no PR ${number}`);
  if (Date.parse(pr.createdAt) > Date.parse(at)) throw new GitHubError(`PR ${number} was opened after ${at}`);
  if (pr.userContentEdits.totalCount > pr.userContentEdits.nodes.length || pr.timelineItems.filteredCount > pr.timelineItems.nodes.length) {
    throw new GitHubError(`PR ${number} has more edits than one request returns; its history would be incomplete`);
  }
  const edits: BodyEdit[] = pr.userContentEdits.nodes
    .filter((e: { diff: unknown }) => typeof e.diff === "string")
    .map((e: { editedAt: string; diff: string }) => ({ editedAt: e.editedAt, body: e.diff }));
  if (edits.length !== pr.userContentEdits.nodes.length) {
    throw new GitHubError(`PR ${number} has an edit whose text GitHub no longer keeps; its history is incomplete`);
  }
  const changes: TitleChange[] = pr.timelineItems.nodes.map((c: { createdAt: string; previousTitle: string }) => ({
    at: c.createdAt,
    previousTitle: c.previousTitle,
  }));
  return { number, title: titleAt(pr.title, changes, at), body: bodyAt(pr.body, edits, at) };
}
