# Project profile

<!--
Read by agent-skills-kit skills and agents (every kit plugin).
Facts about THIS repo only: commands, ports, paths, conventions. The workflows
and guidance live in the kit's skills. Keep the headings; write "n/a" for anything that doesn't apply
rather than deleting the section, so skills can tell "not applicable" from
"not filled in yet".
-->

## Stack

TypeScript on Node 26 (`.nvmrc`), run directly by stripping types, with no build step;
Bash for the repo scripts and the git hook. A command-line tool (`src/cli.ts`, installed
as `cfi`), one package, npm. One runtime dependency: `playwright-core`, for its `trace`
command only (no browsers are installed). `docs/PLAN.md` lists what later build steps add
(the Claude SDK, OpenTelemetry, Docker for the eval cases).

- **Published formats:** no schema files; the types are the definition
  - The evidence bundle, a folder: layout and `Manifest` in `src/bundle/bundle.ts`
    (`BUNDLE_VERSION`), its `report.json` as `Report` in `src/bundle/report.ts`
    (`REPORT_VERSION`). `cfi bundle` writes it (`src/collect/build.ts`) and `openBundle`
    reads it back, refusing any other version. Bump a version when a field or file changes
    meaning or goes away; adding an optional one doesn't. Tests: `src/collect/build.test.ts`
  - A saved run, the folder `cfi bundle` reads (`run.json`, `failed.log`, `pr.json`,
    `merge.json`, the HTML report): described at the top of `src/collect/build.ts`, no version
  - The tools' names, inputs and output text (`src/agent/tools.ts`) are what a model
    reads: a change there is a prompt change once the agent exists
    (`.claude/skills/tool-change/`)
  - Planned in `docs/PLAN.md`: the verdict (JSON, checked against a schema), eval cases
    under `evals/cases/` and scores under `evals/results/`

## Run

- **Start:** nothing to serve. The CLI runs and exits: `npm run -s cfi -- --help`. To see a
  change on real data: `npm run -s cfi -- groups work/bundles/<run>` and
  `npm run -s cfi -- tool work/bundles/<run> 1 <tool> '<json>'`, on bundles built from
  `private/real-runs/` (`.claude/skills/save-real-run/`, step 5)
- **Ready check:** n/a (no server)
- **Port:** n/a
- **Status / stop:** n/a (nothing stays running)
- **Services:** n/a until step 2 of the plan (the shop app and its database, in Docker)
- **Production build:** none: `tsc` only type-checks
- **Images:** n/a until step 2
- **Worktree setup:** `npm ci` is enough. `scripts/scan-terms.sh` reads the main clone's
  `.forbidden-terms`, so don't copy it; the git hooks are shared by every worktree.
  `private/` (downloaded CI reports) and `work/` (transcripts, scratch output) are
  gitignored and exist only in the main clone: read them there, never copy or delete them
- **Quirks:** code may use only syntax Node can erase: no `enum`, `namespace` or
  parameter properties (the type check refuses them). `src/redact/` is a copy: fix the
  engine in its source repo and copy again (`src/redact/README.md`). `playwright trace
  open` unpacks into `.playwright-cli/` under the current directory (gitignored here):
  the wrapper gives each trace its own directory outside the bundle. `scripts/check.sh`
  refuses any file with a home-directory path in it, made-up ones in test data included

## Test

- **Baseline (all gates):** `scripts/check.sh` (machine paths, private names, ShellCheck,
  actionlint, type check, tests). It calls no model and costs nothing
- **Unit / one test:** `npm test`; one file: `node --test src/cli.test.ts`; one name:
  `node --test --test-name-pattern '<text>' src/cli.test.ts`
- **Scoped runs:** n/a (single package)
- **E2E:** n/a until step 2 (Playwright tests of the shop app)
- **Types / lint / format:** `npm run typecheck` (`tsc -p .`, strict, with
  `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` and `erasableSyntaxOnly`).
  ShellCheck on `*.sh` and `scripts/hooks/*`, actionlint on the workflows, both through
  `scripts/check.sh`. No linter or formatter for TypeScript, and no suppressions file
- **Generated code:** n/a
- **Mutation testing:** n/a (by hand, or `kit-testing:review-tests`' `mutate.sh`)
- **Test locations:** beside the code as `*.test.ts`, under `src/` and `scripts/`, on
  `node:test`. `scripts/pre-push.test.ts` builds throwaway clones and takes about 10
  seconds. `src/testing/` holds helpers that write a made-up saved run, clone and zip.
  `src/realRuns.test.ts` runs the six real runs in `private/real-runs/` through the real
  trace command: it needs those downloads and clones of their two repos beside this one,
  so it's skipped in CI and in the pre-push hook's checkout. Node counts a
  skipped suite as no tests, so that run still ends with `skipped 0`: the real runs were
  checked only if `the six real runs` has a ✔, not a `﹣`

## Plan

- **Source of work:** `docs/PLAN.md`, under **Build steps**. Its status line and
  `CLAUDE.md`'s **Status** say where the work stands
- **Picking the next item:** the lowest-numbered step that isn't done. Steps 3, 4, 6 and
  7 call a paid model: none starts without the owner's go-ahead for that step
  (`CLAUDE.md` rule 1)
- **Done when:** each step's *Done when* line in `docs/PLAN.md`
- **Conventions skill:** n/a. Local skills for kinds of change: `.claude/skills/tool-change/`
  (the agent's tools), `.claude/skills/save-real-run/` (saving a real failed run and
  bundling it)

## Branching

- **Base branch:** `main`
- **Branch names:** `feature/<slug>`, `fix/<slug>`, `chore/<slug>`, `docs/<slug>`
- **Merge method:** merge commit
- **Stacked PRs:** allowed; say "Stacked on #<n>" at the top of the PR body
- **PR body:** the kit's default (`kit-dev:work-step`'s `pr-body.md`). Scan the title and
  body with `scripts/scan-terms.sh` before posting (`CLAUDE.md`, **Before opening a PR**)
- **Audit fixes:** the audited PR's own branch

## Browser

- **Harness:** n/a until step 2 (the shop app is the only UI)
- **URLs / accounts:** n/a
- **Viewports / themes:** n/a
- **Stale-build guard:** n/a
- **PR screenshots:** n/a
- **Tool quirks:** n/a

## CI

- **Workflows:** `.github/workflows/ci.yml`: one job, **`Checks`**, runs
  `scripts/check.sh` on Ubuntu for pull requests, pushes to `main` and manual runs.
  About a minute
- **Required checks:** `Checks`. No ruleset on `main` enforces it yet
- **Artifacts:** n/a
- **Lighthouse / perf budgets:** n/a
- **CI quirks:** GitHub Actions has no `.forbidden-terms`, so the private-name scan runs
  only locally and in the pre-push hook. With `CI` set, a missing tool (ShellCheck,
  actionlint) fails the check instead of warning. actionlint is pinned by version and
  SHA-256 in the workflow: Dependabot doesn't bump it

## Dependencies

- **Package managers / lockfiles:** npm (`package-lock.json`). Versions are pinned
  exactly in `package.json`
- **Upgrade policy:** Dependabot monthly (`.github/dependabot.yml`): GitHub Actions
  grouped; npm dev minors and patches grouped, majors as their own PRs. Keep
  dependencies few: each new one needs a reason in its PR
- **Held packages:** none
- **Tooling traps:** `playwright-core` is pinned twice, in `package.json` and as
  `PLAYWRIGHT_VERSION` in `src/trace/trace.ts`: a test fails if they differ. Its `trace`
  command's text output can change between versions, so after a bump run
  `node --test src/realRuns.test.ts` locally (CI skips it) and read a tool's output on a
  real bundle. The plan also pins the Claude SDK's OpenTelemetry support (beta)

## Audit

<!-- For kit-dev:audit-pr: auditing a PR or branch another session wrote. -->

- **Gates:** `scripts/check.sh` only, until later steps add e2e and eval gates. No audit
  runs a command that calls a model
- **Lenses:**
  - What a tool's result says it left out: give each tool a file, a line and a match over
    every limit, and something it skips, then read the note at the end. (PR #2: a cut
    diff said "55 more characters" with 680,000 gone, and a search that skipped a
    lockfile said "No lines contain")
  - What Playwright really prints: run a small failing spec (a click and a `waitForURL`
    that time out, a page that never settles, a port in use) and put its report through
    `cfi`. The six saved runs hold only two kinds of failure
- **Probes:** a scratch `.ts` file under `work/` that imports the module, run with
  `node work/<file>.ts`; `npm run -s cfi -- tool <bundle> <group> <tool> '<json>'` for one
  tool call on a real bundle
- **Report:** chat only, unless the owner asks for it on the PR
