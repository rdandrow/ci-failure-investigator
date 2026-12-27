---
name: save-real-run
description: Save a real failed Playwright run from GitHub Actions into private/real-runs/ before GitHub deletes it, and turn it into an evidence bundle. Use when a Playwright job fails on one of the owner's repos, when asked to "save this run" or "add this failure", or before relying on a run's artifacts that are more than a few days old.
---

GitHub keeps these repos' reports for 14 days. A failure that isn't saved by then can
never become a case, and real failures are the scarcest evidence this project has
(`docs/PLAN.md`, "Real failures" and "Risks"). Saving is free and calls no model.

`private/` is gitignored. **Never commit it, and never delete or overwrite anything in
it** (`CLAUDE.md` rule 8). Each run gets a new folder.

1. **Find the run.** `gh run list --repo <owner>/<repo> --status failure --limit 10`,
   or take the id from the URL the owner gives. Only runs of repos the owner names.
2. **Make its folder:** `private/real-runs/<repo>-<run id>/`. If it exists, stop: the
   run is already saved.
3. **Download three things into it** (flags checked against `gh` 2.x `--help`):

   ```sh
   gh run view <id> --repo <owner>/<repo> --json createdAt,databaseId,event,headBranch,headSha,jobs,url > run.json
   gh run view <id> --repo <owner>/<repo> --log-failed > failed.log
   gh run download <id> --repo <owner>/<repo> --name <report artifact> --dir <report artifact>
   ```

   The artifact is the Playwright **HTML report** (the folder with `index.html` and
   `data/`): `gh run view <id> --repo <owner>/<repo>` lists the run's artifacts. If the
   run has none, or it has expired, save `run.json` and `failed.log` anyway and tell
   the owner what's missing.
4. **Save the PR text as it was:** `npm run -s cfi -- fetch-pr private/real-runs/<folder>`
   writes `pr.json` with the title and description from when the run started, read
   from GitHub's edit history. Never write `pr.json` from `gh pr view`: that's the
   text as it is now, often edited after the failure to explain it.
   The same command writes `merge.json`: the two parents of the commit the run tested.
   For a PR that commit is a merge GitHub made of the head into the base branch, no
   clone has it, and GitHub may drop it once the PR closes (unverified: how long it
   keeps one), so run this while the run is fresh. If it's gone the command says so
   and still saves the PR text. Without it a bundle can't tell whether the base had moved on,
   and says so in what it lacks.
5. **Build the bundle** into `work/bundles/` (gitignored), from a clone of the repo
   beside this one that has the failing commit (`git -C ../<repo> fetch` first):

   ```sh
   npm run -s cfi -- bundle private/real-runs/<folder> --out work/bundles/<folder> --clone ../<repo>
   ```

   Read what it prints. Any `missing:` line means the bundle is thin: fix the cause
   (fetch the commit, download the artifact) or report it. Then
   `npm run -s cfi -- groups work/bundles/<folder>`.
6. **Add it to `RUNS` in `src/realRuns.test.ts`** with what the groups command showed,
   and run `node --test src/realRuns.test.ts`.
7. **Don't label it.** Say what failed and what the evidence shows, and ask the owner
   for the label: a score counts only for a label the owner approved. The label goes
   in the plan's table, never in the run's folder or its bundle (rule 4).
8. **Don't name anything private.** These folders hold the owner's public repos only.
   A run from any other repo needs the owner's say-so first, and its name never goes
   in a commit, a test or the plan (rule 7).
