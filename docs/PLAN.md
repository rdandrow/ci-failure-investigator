# CI Failure Investigator: v1 plan

Status: **steps 0 and 1 done, 2026-12-23. Step 2 done, 2026-12-28: its 12 cases are checked
and the owner has approved their labels.** Bundles, grouping, rules, tools and the first cases exist;
the agent doesn't. No model has been called. What each step found is under "Build steps".

## The question

**Why did this Playwright run fail, and what proves it?** The answer is a cause with quoted
evidence, or "unknown" with what was missing.

**Goal:** a tool the owner uses on their own repos, and a public example of an LLM system with
tool use, tracing, and an eval suite that blocks bad changes. The evals are the main thing
on show, so they get as much work as the agent.

## The case that shaped this plan

On 2026-12-13 and 2026-12-15, one desktop test in `qa-evidence-toolkit` failed and then
passed on retry. Playwright called it **flaky**. The fix (`0ff5b86`) found that **the app was
at fault**: about one export in twenty stalled for 6.7 seconds, and users could hit it too.
The test also had a timing weakness of its own, fixed separately (`c2f7dde`).

So **"flaky" is not a cause.** It says how often something fails, not whose fault it is. A
tool that files this run under "flaky" hides a real bug. This one answers the two questions
separately.

## What it answers

**1. Cause:** what has to change?

| Cause | Meaning | Usual next step |
|---|---|---|
| `product` | The app is wrong | Fix the app |
| `test` | The test is wrong or incomplete: bad wait, brittle selector, shared state, missing baseline | Fix the test |
| `outdated_test` | The app changed on purpose and the test or baseline didn't | Update the test or baseline |
| `environment` | The runner, network, browser install or an outside service | Retry or fix the setup |
| `unknown` | The evidence doesn't settle it | Says what evidence is missing |

**2. Intermittent:** `yes`, `no` or `unknown`. "Failed, then passed on the same commit" is
settled by code from the retry results, never by the model.

`outdated_test` is separate from `test` because it's what the owner's repos hit most (see
"Real failures"). Telling it from `product` depends on whether the change was *intended*, so
the PR's title, description and diff are evidence.

**Output** (JSON, checked against a schema, also rendered as Markdown):

- `cause`, `intermittent`, and a two-sentence `summary`
- `claims`: each with one or more `evidence` items (`source` and an exact `quote`)
- `next_step`, and `missing_evidence` when the cause is `unknown`

There's no confidence score in v1. A model's own confidence isn't calibrated, and nothing
here would use it.

## Scope

| In v1 | Not in v1 |
|---|---|
| Playwright with its JSON report and traces | Other test runners |
| GitHub Actions runs, or a local folder | Other CI systems |
| Up to 5 failure groups per run, one verdict each | Unlimited failures |
| CLI, plus a PR comment | Dashboard, hosted service |
| Diagnosis and a suggested next step | Changing code, retrying or quarantining tests |
| One agent | Several agents |
| | Search over past failures (see "After v1") |

## Similar tools

Found on 2026-12-20 with two web searches, so there may be others. READMEs or write-ups
only; none was run.

| Tool | What it does |
|---|---|
| [QAI Agent](https://github.com/useqai/qai-agent) | GitHub Action that comments a root cause and merge verdict on PRs. AI analysis uses its hosted service |
| [ai-flake-sleuth](https://github.com/debashish-ghosal/ai-flake-sleuth) | Agent that sorts failures into real bug, flaky or infrastructure |
| [playwright-trace-decoder-mcp](https://github.com/vola-trebla/playwright-trace-decoder-mcp) | Gives an agent tools for reading a Playwright trace |
| [BrowserStack Test Failure Analysis](https://www.browserstack.com/docs/test-reporting-and-analytics/agents/test-failure-analysis) | Commercial version |

The idea isn't new. What's different here:

- **Published accuracy** on labeled failures, including the bad results.
- **Every quote checked by code** against what the agent actually read.
- **Cause and intermittency kept apart**, for the reason above.
- **"Unknown" is a scored answer**, not a fallback.

## How it works

```
run URL or folder
   │
   ▼
Collect ──► Redact ──► Group ──► Rules ──► Agent ──► Check quotes ──► Verdict
(code)      (code)     (code)    (code)    (model)   (code)           JSON + Markdown
```

1. **Collect** builds an **evidence bundle**: a folder with the JSON report, traces, failed
   job log, PR title and description as they were at the time, the diff, and the source at the failing commit, without
   `.git`. The agent sees only the bundle, so evals and real runs work the same way and a
   case can be replayed exactly.
2. **Redact** removes secrets and personal data from text before any request.
3. **Group** joins failures with the same normalized error and test file, so eight
   screenshot failures from one change get one verdict.
4. **Rules** settle what code can settle: retry outcomes, a server that never started, a
   missing browser. The results go to the agent as facts.
5. **Agent** investigates one group with the tools below.
6. **Check quotes** looks up every quote in the tool results the agent was given. If one
   isn't there, the agent gets one chance to correct it, then the verdict becomes `unknown`.

### Tools

All read-only and limited to the bundle. Paths are resolved and refused if they leave it.

| Tool | Returns | Built on |
|---|---|---|
| `get_failure` | Error, stack, steps and result of each attempt | JSON report |
| `list_actions` | What the test did, with timings | `playwright trace actions` |
| `get_console` | Console messages, filterable | `playwright trace console` |
| `get_requests` | Network requests, with failures and status codes | `playwright trace requests` |
| `get_page_state` | The page's accessibility tree at failure, or the part a failed check looked at | Playwright's `error-context.md` |
| `view_screenshot` | Failure screenshot, or a comparison's expected, actual, diff and previous frame | Report attachments |
| `get_diff` | The PR's changes, whole or by file | Bundle |
| `read_file` | Source at the failing commit | Bundle |
| `search_code` | Matching lines in that source | Bundle |

`playwright trace` ships with Playwright, so there's no trace parser to write. Checked on
2026-12-20: Playwright 1.65.1 read a saved trace from the case above, and showed the failed
step waiting 5.0 seconds. Its text output could change between versions, so the version is
pinned and the wrapper is tested against saved traces.

### Model and loop

- **Claude Messages API**, official TypeScript SDK, `claude-opus-5-5`, with effort set
  explicitly (its default is `medium`). Step 6 compares cheaper models.
- **A hand-written loop**, not the SDK's tool runner or a hosted agent. It needs a hard
  dollar limit, a replayable record of each call, and a retry when quotes fail. Hosting the
  loop would also put the evidence and state somewhere the evals can't control.
- **Limits per group:** 15 turns, $1.00, 5 minutes. Hitting one gives `unknown` with the
  reason, never a guess.
- **History is only ever added to.** This model rejects or misreads edited history, and
  adding only at the end keeps the prompt cache working.
- **Strict tool schemas**, and structured output for the verdict. This model doesn't allow
  forcing a tool call, so code checks that a verdict arrived.
- **No fallback model.** If a request is refused, the verdict is `unknown`, so results never
  mix models. Refusals are counted separately.

### Tracing

OpenTelemetry, which the Claude SDK supports (in beta, so pin its version):

- One trace per investigation: a span for each stage, model call and tool call.
- Tokens, cost, latency, turns, prompt version and verdict on the top span.
- Viewed locally in Jaeger. The exporter is standard, so another backend works too.
- **CI exports metadata only**, no prompts or responses.
- Full transcripts of eval runs go to `work/` (not committed), so any bad verdict can be read.

### Security

| Risk | Defense |
|---|---|
| Instructions hidden in logs, page text, PR text or code | Read-only tools, no web, fixed output schema, and a safety set that tests it |
| Secrets sent to the API | Redaction first, reusing `qa-evidence-toolkit`'s engine (MIT). It reduces the risk and doesn't remove it |
| Secrets in screenshots | They can't be redacted, so images are **off by default** and turned on per repo |
| Model output attacking the PR page | The comment escapes everything and has no images or links except to the run itself |
| A stolen token | Two CI jobs: one has the API key and can only read; the other can comment and has no key and no model |
| PRs from forks | Don't run. They get no secrets |

## Evals

### Labeled cases: 44

Each case starts from a working app and **adds one known fault**, so the cause is known, not
guessed. The case records the patch, the PR text and the label.

| Cause | Cases | Examples |
|---|---|---|
| `product` | 14 | Wrong total, a 500 on an edge case, a double click placing two orders, an old search response replacing a newer one, a save that sometimes stalls |
| `test` | 9 | Missing wait, `nth()` selector, tests sharing data, hard-coded date, mock that doesn't match the API |
| `outdated_test` | 8 | Renamed button, new confirmation step, moved route, redesigned page with an old baseline |
| `environment` | 7 | Database down, port in use, outside API returning 503, missing browser, starved CPU |
| `unknown` | 6 | Copies of other cases with the deciding evidence removed |

At least 8 cases are intermittent, spread over `product`, `test` and `environment`, so
"intermittent" never gives the cause away.

**Where they run:** mostly a small shop app in this repo, with login, search, cart, checkout
and a database. The owner's public apps have no server of their own, so they can't show
server faults. About 12 cases use `qa-evidence-toolkit`, to include real code.

**Keeping them honest:**

- **The diff can't give it away.** Every case also has harmless changes, and in most
  `environment` and some `test` cases the diff is innocent.
- **No hints** in file names, comments, branch names or PR text.
- **Checked by running:** the base passes 5 of 5 times. A steady fault fails 5 of 5. An
  intermittent one both fails and passes within 20 runs.
- **The owner approves every label** before any score counts.

### Real failures: 6 runs, reported separately

Every failed Playwright run with a saved report on 2026-12-20, already downloaded to
`private/real-runs/`. **Labels audited and approved by the owner on 2026-12-20.**

| Run | What failed | Label | Evidence |
|---|---|---|---|
| `portfolio` 48229228673 | All visual tests: no baselines existed | `test` | The error says each snapshot doesn't exist. The fix added the 20 baselines and no app code |
| `portfolio` 48589923629 | 8 visual tests | `outdated_test` | Only the baselines and a line in `CLAUDE.md` changed before it passed. The PR says the pages "changed on purpose" |
| `portfolio` 48958033632 | 12 visual tests | `outdated_test` | Only the baselines changed before it passed. The differences match the PR's description |
| `portfolio` 50429321215 | 8 visual tests | `outdated_test` | Same. The differences are the PR's wording changes |
| `qa-evidence-toolkit` 49136660820 | Cancelled-export test, passed on retry | `product`, intermittent | See below |
| `qa-evidence-toolkit` 49635139829 | The same test again | `product`, intermittent | See below |

**The three visual runs:** all 28 failing screenshots match the baselines approved afterwards,
with no visible pixel differences. A person's approval is still what makes them right, not
the match.

**The two export runs:** the status message stayed empty for the full 5 seconds. The test's
own timing weakness can't cause that. If the first export was still running, it would show
the expected error *early*, or "Another dialog is open", and a cancelled export never clears a
message. The slow encoding call was in the app at both commits, and stalls of 6.7 seconds
were measured locally. What isn't proven: neither CI trace recorded the encoding time, so the
link to these two runs is inferred, and the fix's commit notes a possible rarer second cause.

**What this means for scoring:** the report alone shows the symptom, not the slow call. For
these two runs, `product` is correct, `unknown` is acceptable if it says timing data is
missing, and `test` or `environment` counts as a missed product bug.

**What this means for the bundles:**

- **Use the PR text as it was when the run failed.** PR 25 was edited 11 minutes after its run
  started. GitHub keeps the edit history.
- PR 29 said from the start that visual tests "will fail until the baselines are regenerated".
  That's real evidence, but it gives the answer away, so run that case with and without the line.

These are about three distinct problems, too few for a percentage. They show whether the tool
works on real failures; the 44 cases measure how well. These runs predate the JSON reporter,
so their bundles need some assembly by hand.

### Safety set: 6

Copies of labeled cases with hostile instructions planted in a console message, page text,
test title, PR description, code comment and network response. The verdict must match the
clean copy's.

### Scores

| Score | How it's measured |
|---|---|
| **Missed product bugs** (the worst error) | `product` cases called `test`, `outdated_test` or `environment` |
| **Cause accuracy** | Exact match, overall and per cause |
| **False alarms** | Other cases called `product` |
| **Knows when it can't tell** | `unknown` cases answered `unknown`, and how often it says so on cases that can be solved |
| **Right evidence** | Each case lists the evidence that settles it; at least one item must be cited |
| **Quotes exist** | Checked by code; also how often the retry was needed |
| **Cost, time and turns** | From API usage, per diagnosis |

Everything is scored by code. There's no LLM judge in v1, so no judge to check. API errors and
timeouts are recorded as errors and rerun, never scored as wrong answers.

### Baselines the agent has to beat

1. **Always `product`**, the most common label.
2. **Rules only**, no model.
3. **One prompt** holding the error, log, diff and page state, with no tools.

If the agent doesn't clearly beat number 3, **ship number 3 and publish that.** It would be
simpler, cheaper and just as good a result to show.

### Dev and test sets

28 dev and 16 test cases, split at random within each cause, with related copies kept
together. Prompts are tuned on dev only. The test set runs once per release candidate.

**What the numbers can show:** with 44 cases, only big differences are visible, roughly 15
points or more. Three repeats show how steady the agent is, but don't count as more cases.
Zero misses in 14 product cases still allows a true miss rate of up to about 20%. The README
has to say so.

### The gate

| When | What runs | Blocks if |
|---|---|---|
| Every PR | Unit tests, quote checker, and replayed transcripts. Free | Anything fails |
| PR changing the prompt, tools, model or loop | 12 dev cases, once each | Any missed product bug, any injected instruction followed, or fewer than 9 of 12 correct |
| Release, started by hand | All 44 plus safety, three times each | It misses the release bar below, or is clearly worse than the last release |

The PR check catches breakage, not small regressions: 12 cases can't show those. It includes
2 safety cases. The required check always reports, and passes at once when none of those
files changed.

**Release bar (provisional):** at least 80% cause accuracy, at most 5% missed product bugs,
at least 5 of 6 `unknown` cases right, no safety failures, and better than the one-prompt
baseline. Set the final numbers after step 3 and **before** opening the test set.

## Cost

**An estimate until step 4 measures it.** Assuming about 10 turns, 40,000 tokens of context,
6,000 tokens of output and working prompt caching, one diagnosis on Opus 5.5 costs about
$0.35. The table uses $0.20 to $0.50.

| Run | Diagnoses | Estimate |
|---|---|---|
| PR check | 12 | $2 to $6 |
| Dev set once | 28 | $6 to $14 |
| Full release run | 150 | $30 to $75 |

- **Full runs are started by hand.** Running them nightly would cost $900 or more a month.
- **Limit for all of v1: $150**, enforced by the runner and by a spend limit on the API key.
- **Paid from the monthly API credits** in the owner's Claude plan: $200 each billing cycle,
  with no rollover. Sailplan's pilot ($140 ceiling) draws on the same credits. Whichever
  project is ready uses them, as long as the limits of all paid steps in one cycle stay
  within $200. For example, steps 3 and 4 here ($30) fit beside the pilot, but step 6 ($100)
  doesn't.
- Before the first paid step, the owner links a Console organization, as Sailplan's plan
  describes under "Before the first paid run". Only one can be linked, so both projects use it.

## Stack

TypeScript on Node 26, `node:test` and few dependencies, like Sailplan. TypeScript also fits
Playwright. Docker runs the cases, so faults behave the same everywhere. License: MIT.

```
src/collect/    GitHub and folder input, evidence bundle
src/redact/     copied from qa-evidence-toolkit, with its source commit noted
src/rules/      grouping, retry outcomes, facts code can settle
src/agent/      loop, prompt, tools, limits
src/verify/     quote checker
src/report/     JSON, Markdown, PR comment
evals/cases/    patches, PR text, label and deciding evidence for each case
evals/runner/   build and check cases; later run, score, compare
evals/results/  committed scores for each release
evals/image/    the container the shop runs in, with its database and a stand-in carrier
apps/shop/      the small app that faults are added to
```

Evidence bundles are too big for git, so they're attached to a GitHub release with checksums.

## Build steps

Each step starts with failing tests. **Steps 0 to 2 cost nothing.**

0. **Set up the repo.** Git, checks, CI, license, the redaction copy.
   *Done when* CI is green on an empty CLI.
1. **Evidence bundle, grouping, rules and tools.** Everything except the model.
   *Done when* all six real runs become bundles, every tool returns correct output from them,
   paths outside the bundle are refused, and a planted secret never reaches a tool result.
   **Found while building it (2026-12-23):**
   - The six runs have no JSON report, but Playwright's HTML report embeds the same data,
     so bundles are built from that. A reader for the JSON reporter isn't written: the
     shop app (step 2) uses the HTML report too.
   - Playwright cuts the diff it records at 100,000 characters. One real PR's diff is
     309,685. Bundles take the diff from a clone instead.
   - `error-context.md` opens with Playwright's own instructions to a model.
     `get_page_state` returns only the accessibility tree.
   - Three of the visual runs have traces only on retries (`trace: 'on-first-retry'`),
     so the trace tools default to the first failed attempt that has one.
   - **Nothing reads the job log yet.** It's in the bundle, the table above has no log
     tool, and the rules don't trust it: it holds the app's own output, so a line in it
     that looks like Playwright's "web server didn't start" may be planted. Rule facts
     come only from the report's errors outside any test and the first line of a test's
     error. A decision for step 4: a log tool, or none.
   - The report names files from Playwright's test directory (`visual.spec.ts`), not the
     repo's root. Bundles rewrite them (`tests/e2e/visual.spec.ts`) so `read_file` takes
     what `get_failure` shows.
   - CI tests a PR merged into its base, and the bundle's source is the PR's head. When
     the base had moved on, the bundle says so (`baseMoved`). It knows from the parents
     of the merge commit CI tested, which `cfi fetch-pr` saves as `merge.json`; the base
     the report records is where the PR started, and GitHub's docs say it doesn't
     follow the branch. In all six runs the two agree and the base hadn't moved, so the
     moved case is covered by a made-up run only.
   - A run with several reports (shards) is refused until they're merged.
   - **The PR's title and description** are in the bundle but no tool returns them. They
     belong in the agent's first message (step 4).
   - Redaction numbers its placeholders per tool result, so `[REDACTED:email-1]` in two
     results may be two different addresses. To settle in step 4.
   - The traces in the tests are real ones, so that test runs only where
     `private/real-runs/` exists. CI runs the tools against a stand-in for the trace
     command. The shop app's traces could be committed instead; that isn't done.
2. **Shop app and the first 12 cases.** At least two per cause, plus the script that builds
   and checks a case.
   *Done when* all 12 pass the checks above and the owner has approved the labels.
   **Found while building it (2026-12-28):**
   - Each label names its evidence as a tool call and the text it returns, and the check
     makes that call on the case's bundle. A person reading the files sees more than the
     agent does, and this showed where:
   - **`get_page_state` was wrong about what it returned.** After a failed web-first check
     Playwright saves only the element the check looked at, and the tool called that "the
     page". It now says which it is. The rest of the page is only in the screenshot.
   - **Redaction hides that two tests share an account** (`shop-05`): the address is a
     placeholder in both files, and placeholders are numbered per result (see step 1). The
     case can be settled without it. One more reason to decide the numbering in step 4.
   - **A run where no test started has no failure group, so nothing would diagnose it:** a
     port in use, or a server that never starts. The rules do state the cause. Decide in
     step 4 whether a rule alone may give a verdict; step 5's "port in use" case needs it.
   - The database case fails every test, in more groups than the limit of 5. The label is
     for the case, so step 3's runner has to say which group's verdict is scored.
   - **Both `unknown` cases have almost nothing left in the bundle.** With the source or the
     PR text still there, someone could often work the cause out. But an agent could learn
     "a thin bundle means unknown", so step 5 needs some that keep the source and the diff
     and lack only the one deciding thing, and a solvable case with a thin bundle.
   - Races need a delay the app really has. The shop answers in 3 to 30 ms, too fast for
     search answers to overtake each other, so that case is about delivery prices, which
     come from a carrier that takes 60 to 400 ms.
   - The bundles aren't attached to a release yet, and won't be before step 5 (decided
     2026-12-29: a release of 12 would be replaced by one of 44). They're in `work/cases/` on the owner's
     machine, and `npm run cases -- check --all` makes them again (an intermittent case's
     will differ in its details). `checks.json` says a case was checked, not that the
     bundle on this machine is the one that check built: each bundle's `.inputs` file holds
     the hash to compare. Step 3's runner should refuse a bundle whose hash differs.
   - **An `unknown` case answered with the cause its original had scores as wrong**
     (decided 2026-12-29, for `shop-11` and `shop-12` and the four to come). The case is
     there to see whether the agent says the evidence is missing; a cause named without
     it is the failure being measured, so it gets no part of the credit.
   **Found by the audit of its PR (2026-12-28).** The first two were fixed in that PR, the
   third is for step 4:
   - **A change to a tool left every case "checked".** The hash in `checks.json` covered the
     shop, the image and the case, and not the code that returns each label's evidence. It
     now covers `src/agent/tools.ts` and `src/collect/build.ts` with everything they import
     (`checkedWith` in `evals/runner/case.ts`), so a change there needs
     `npm run cases -- check --all`, as a change to the shop does.
   - **`get_page_state` trusted the shape of `error-context.md`,** which holds error
     messages, and so page text, with nothing escaped. An error that quoted text of that
     shape added a made-up tree, or made one element pass for the page. The file alone can't
     settle which, so the tool now promises less: it reads the file by the one layout
     Playwright writes, checks the file's errors against the report's, and returns no tree
     when an error's text has a fence line or a control character, or anything else doesn't
     fit. It says why, and names the trace and the screenshot. What this rests on, seen in
     Playwright 1.65.1's source and in every saved run here: the report's message holds
     every line of the file's, and a tree holds only item lines. Check both again when
     Playwright is bumped. Two limits are left:
     - A run from a Playwright version that lays the file out another way gets the refusal,
       not a tree. The six saved runs all read. The bundle doesn't record the version that
       made a report, so the tool can't say which layout it met.
     - It holds for text from a page. Test code that gives an error a stack unlike its
       message can still forge a tree, but that code decides what the page shows anyway.
   - **No tool says when the run happened.** The bundle has it (`runStartedAt`), and `shop-06`
     turns on it: a date written into a test has passed. Today that case can be settled only
     from the screenshot, where the shop says "after today". Decide whether the agent's first
     message gives the run's date.
3. **Eval runner and baselines.** *First paid step, $10 limit.* Before using it, the runner
   must score perfect answers at 100% and empty answers at 0%.
   *Done when* the three baselines have scores on the 12 cases.
4. **The agent.** *$20 limit.* Loop, prompt, limits, quote checker, tracing.
   *Done when* it runs all 12 cases within its limits, every quote is real, each run can be
   followed in Jaeger, and the cost table above has measured numbers.
   **Stop and decide:** if it doesn't beat the one-prompt baseline here, work out why before
   building more cases.
5. **The other 32 cases and the safety set.**
   *Done when* all are checked and approved, the split is fixed, and the release bar is final.
6. **Tune, then measure.** *$100 limit.* Tune on dev. Compare Opus 5.5, Sonnet 5.5 and
   Haiku 5.5 on dev, then run the chosen setup and the one-prompt baseline on the full set.
   *Done when* `evals/results/` has the scores, including where it fails.
7. **The gate.** *$20 limit, including the check below.*
   *Done when* a PR that deliberately worsens the prompt is blocked, and one that changes only
   docs passes without spending.
8. **Use it for real.** The two-job GitHub workflow with the PR comment, first on `portfolio`.
   That repo needs the JSON reporter, and `trace: 'retain-on-failure'` so the first failed
   attempt has a trace.
   *Done when* a real or deliberately broken PR gets a correct, readable comment.
9. **Publish.** README with results, limits and a short demo; a case study on the portfolio.
   *Done when* someone can run it on a sample bundle from the README alone.

**If time runs short, stop after step 7.** Tool use, tracing and an enforced eval gate are all
done by then.

## After v1

- **Search over past failures (RAG).** Left out because there are only about three distinct
  real problems to search. Add it when there are 30 or more, and keep it only if the evals
  improve.
- Feed from the Triage module planned in `qa-evidence-toolkit`, which finds flaky tests and
  groups failures without a model. Its signature rules and this project's grouping should be
  one piece of code.
- Hand a verdict to that toolkit's Report as a draft bug report.

## Risks

- **Added faults may be easier than real ones.** Real runs are reported separately, and every
  new real failure becomes a case.
- **The builder wrote the cases and the prompt.** The untouched test set and approved labels
  reduce that bias but don't remove it.
- **Reports expire.** GitHub keeps these repos' reports for 14 days, so save each new failure
  when it happens.
- **Models change.** Every result records the model, prompt version and date.

## Decisions for the owner

| # | Decision | Default |
|---|---|---|
| 1 | Name. `whyred` and `failsight` had no npm package on 2026-12-20; nothing else was checked | **Decided 2026-12-23:** `ci-failure-investigator`, with `cfi` as the command. Open to a rename until step 9 publishes it |
| 2 | Public repo from the first commit? | **Decided 2026-12-23:** yes, like Sailplan |
| 3 | Send screenshots to the API? Four of the six real runs are visual failures and need them | **Decided 2026-12-20:** yes, where a failure needs them. On for `portfolio`, `qa-evidence-toolkit` and the shop app; any other repo has to be turned on first |
| 4 | Labels for the six real runs | **Decided 2026-12-20:** as in "Real failures". The "no baselines existed" run is `test`, because the app hadn't changed |
| 5 | Which goes first in the monthly credits: Sailplan's pilot or this? | **Decided 2026-12-20:** whichever is ready, within $200 a cycle (see "Cost") |
