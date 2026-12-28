// Makes the git repo a case's PR lives in: the shop as it was, then the PR on top.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CaseError, publishable, ROOT, type Case } from "./case.ts";

export interface CaseRepo {
  dir: string;
  base: string;
  head: string;
  /** What CI tests for a PR: its head merged into the base. */
  merge: string;
}

const SHOP = "apps/shop";

// Not the builder's git settings, nor the ones a hook running this passes down.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Shop",
  GIT_AUTHOR_EMAIL: "dev@shop.example",
  GIT_COMMITTER_NAME: "Shop",
  GIT_COMMITTER_EMAIL: "dev@shop.example",
};

function git(dir: string, ...args: string[]): string {
  try {
    return execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (e) {
    throw new CaseError(`git ${args[0]} failed: ${e instanceof Error && "stderr" in e ? String(e.stderr).trim() : String(e)}`);
  }
}

/**
 * Writes the repo. Without the fault it has the PR's harmless changes only: the same PR
 * from someone who made no mistake, which must pass.
 */
export function makeRepo(c: Pick<Case, "id" | "dir" | "file" | "pr">, dir: string, withFault: boolean): CaseRepo {
  if (!c.pr) throw new CaseError(`${c.id} is a copy: it has no repo of its own`);
  mkdirSync(dir, { recursive: true });
  for (const file of publishable(SHOP)) {
    const to = join(dir, file.slice(SHOP.length + 1));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(ROOT, file), to);
  }
  const apply = (name: string): void => {
    const patch = join(c.dir, name);
    if (existsSync(patch)) git(dir, "apply", "--whitespace=nowarn", patch);
  };
  const commit = (message: string): string => {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--allow-empty", "-m", message);
    return git(dir, "rev-parse", "HEAD");
  };
  git(dir, "init", "-q", "-b", "main");
  if (withFault && c.file.fault === "repo") apply("fault.patch");
  const base = commit("Shop");
  apply("harmless.patch");
  if (withFault && c.file.fault === "pr") apply("fault.patch");
  const head = commit(c.pr.title);
  const merge = git(dir, "commit-tree", `${head}^{tree}`, "-p", base, "-p", head, "-m", "Merge");
  return { dir, base, head, merge };
}

/** What GitHub and gh would have given for this run, for `cfi bundle` to read. */
export function writeRunFiles(savedRun: string, c: Case, repo: CaseRepo, startedAt: string): void {
  const json = (name: string, value: unknown): void => writeFileSync(join(savedRun, name), `${JSON.stringify(value, null, 1)}\n`);
  json("run.json", { createdAt: startedAt, event: "pull_request", headSha: repo.head });
  json("pr.json", c.pr);
  json("merge.json", { commit: repo.merge, parents: [repo.base, repo.head] });
}
