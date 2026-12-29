# Kit candidates

<!--
General lessons from this repo that could improve the shared kit skills. The
work-step and wrap-up skills add them; the kit's harvest step reads them, brings each one into the
kit without project names, and reports the new status of each line it decided.
They live here, not in the project profile, so the skills that read the profile
don't read this list too.

Format, one lesson per entry:
  - KC-<n> [<status>] YYYY-MM-DD (<target>): <lesson>. Evidence: <commit/PR/what happened>
An entry that runs longer goes on over lines indented under it (a second paragraph
too, after a blank line, indented the same); an unindented line is read as a
malformed entry of its own. Two lessons are two entries, even from one incident:
an entry has one status, and the kit may take one lesson and decline the other.

<target> is the kit skill the lesson would change (kit-dev:run-locally). For a
procedure or guidance no kit skill holds, it is "new: <plugin>:<name>", the skill it
could become, and the lesson names the local skill it lives in here, if there is one
(.claude/skills/<name>/).

<n> counts up in this file: the next ID is one more than the highest here. Two
branches can pick the same number at once; the harvest renumbers the later line.
Status is one of:
  open               waiting for a harvest
  covered kit#<PR>   the kit took it in that PR
  deferred           the kit is waiting on a condition the harvest named (a
                     decision, a prototype, usage data). The harvest's report
                     says which, and the kit keeps the date it looks again
  declined           the kit won't take it; it stays a note for this repo
A covered line shrinks to
  - KC-<n> [covered kit#<PR>] YYYY-MM-DD (<target>): <one-line summary>
with no Evidence part: the kit now holds the lesson. If it named a local skill, the
summary keeps that path ("Local skill: .claude/skills/<name>/."), and the local
skill is deleted once this repo has the kit's. Deferred and declined lines keep
their evidence (a later harvest weighs it again, and a declined line stays this
repo's note). Never delete a line, so its ID isn't reused. Lines in the older
format (no ID) are still read; they get IDs when a harvest's report is applied.
-->

- KC-1 [open] 2026-12-23 (new: kit-dev:repo-bootstrap): A new repo that joins the kit needs the
  same scaffolding each time, and today it's copied by hand from the last repo: the checks
  script (machine paths, private names, ShellCheck, actionlint, types, tests), the
  private-name scan and its gitignored terms file, the pre-push hook and its installer, their
  tests, the CI workflow with pinned actions, Dependabot, and the settings that enable the
  plugins. A skill (or a template the kit ships) would start a repo with all of it under its
  own names. Evidence: this repo's step 0 copied eight files from a sibling repo and renamed
  five identifiers with `sed`; the copied terms file still named the repo before that one in
  its header, and forbade a public repo's name that this repo's plan uses on purpose, so the
  first check failed on seven lines of the plan until the list was edited.
- KC-2 [open] 2026-12-23 (kit-testing:playwright-debug): Three facts about what Playwright
  saves that matter when a script or an agent reads a report instead of a person. (1) The HTML
  report carries all its data as a base64 zip in `index.html` (`report.json` plus one JSON file
  per spec file), so a run with only the HTML reporter can still be read by code. (2) The
  `gitDiff` it records is cut at 100,000 characters with no marker. (3) `error-context.md`
  opens with instructions written for a model ("Explain why, be concise..."): hand a model
  only its YAML block. Evidence: this repo's step 1, on six real runs with Playwright 1.65.1.
  A real PR's recorded diff was exactly 100,000 characters and its true diff 309,685; the
  round number was the only sign.
- KC-3 [open] 2026-12-23 (kit-dev:work-step): `checking-tools.md` could name two GitHub API
  traps. A PR's description as it was at a past time is in GraphQL `userContentEdits` (each
  entry's `diff` is the whole text from its `editedAt`; the list is empty if it was never
  edited). And on `timelineItems(itemTypes: ...)`, `totalCount` counts every timeline event:
  the count of the filtered ones is `filteredCount`. Evidence: this repo's step 1. A
  completeness check on `totalCount` refused all six real PRs (11 events, 0 renames) until a
  query showed the two counts side by side.
- KC-4 [open] 2026-12-23 (kit-dev:work-step): Step 5's mutation check has a second use the
  skill doesn't name: a mutation that survives may mean the code is redundant, not that a
  test is missing. Decide which before adding a test. Evidence: this repo's step 1, 23
  mutations, 3 survivors. One was a missing test (a stored zip entry over the size limit).
  One was dead code (a symlink check after an `lstat` that already excluded symlinks), and
  was deleted. One guarded a case no test asked for (an absolute path that points inside the
  allowed folder), which needed a decision about the contract first.
- KC-5 [open] 2026-12-23 (kit-testing:review-tests): A stand-in for an external command (a
  fake CLI a test runs in place of the real one) should print what the real one prints,
  copied from a real run, and the review should ask where its output came from. Evidence:
  this repo's step 1. A fake `playwright trace console` printed a header row the real command
  doesn't have, so the code that skipped "the header" passed its tests and would have dropped
  the first two console messages from every filtered result. `/code-review` found it by
  reading the real command's source; a local-only test on real traces didn't, because none
  of those traces had a console message.
- KC-6 [open] 2026-12-23 (kit-dev:work-step): `server-boundaries.md`, or a file beside it,
  could carry one rule for code that redacts or escapes text before it leaves: transform
  first, then cut, search or filter. Cutting first leaves half a secret that no pattern
  matches; searching first lets the caller learn what was hidden from which queries match.
  Evidence: this repo's step 1. Tool output was redacted in one final step, after lines had
  been clipped at 300 characters and searched by the caller's text. `/code-review` showed a
  token that started at column 276 leaking its first 20 characters, and a search that
  confirmed a redacted key one character at a time. Both were fixed by redacting first.
- KC-7 [open] 2026-12-28 (kit-testing:playwright-debug): The page snapshot in a failed test's
  `error-context.md` is often not the page. When a web-first check fails
  (`expect(locator).toHaveText`), Playwright saves the accessibility tree of the element the
  check found, under "# Error details", and leaves out the "# Page snapshot" section; only
  an error of another kind, or a locator that matched nothing, gives the whole page. So "the
  snapshot shows no error message" proves nothing: look at the screenshot, or the requests in
  the trace. It adds to KC-2's third fact. Evidence: this repo's step 2, Playwright 1.65.1
  (`playwright/lib/errorContext.js` and `index.js`). A refused order's snapshot was one line,
  `- heading "Checkout" [level=1]`, while the page said why it was refused. A tool here had
  called that line "the page's accessibility tree" through a step whose six real runs all
  happened to have whole pages.
- KC-8 [open] 2026-12-28 (new: kit-testing:fault-cases): Building labeled cases for an eval (of
  an agent, a reviewer, a linter) by adding known faults to a small app: a procedure no kit
  skill holds. The parts that would carry over: the same change without the fault must pass
  every time; harmless changes in every case; a label with why it isn't the next most likely
  answer; and **the deciding evidence checked by code through the interface the system under
  test uses,** not by the author's reading of the files. Local skill:
  `.claude/skills/case-add/`. Evidence: this repo's step 2. That last check failed 3 of the
  first 8 cases: the author had seen evidence that the agent's tools redact in one and don't
  return in two, and one of those was a bug in the tool (KC-7).
- KC-9 [open] 2026-12-28 (kit-dev:run-locally): Never pipe a long run, or one that measures how
  often something fails, through `tail` or `head`: write it to a file and read that. The
  pipe prints nothing until the end, a stopped run loses all of it, and an intermittent
  failure may not come again. The same for what the run leaves behind: a runner that deletes
  a failed run's report deletes the only evidence. Evidence: this repo's step 2. One case
  failed in the first of its checks and never since; the reason went with the pipe, and the
  runner had removed the reports. It now keeps them.
