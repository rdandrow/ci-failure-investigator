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
command only (no browsers are installed). `apps/shop/` is a second npm project, not a
workspace: a small web shop (Node's HTTP server, Postgres) that the eval cases are built on.
The cases run in Docker. `docs/PLAN.md` lists what later build steps add (the Claude SDK,
OpenTelemetry).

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
  - An eval case, a folder in `evals/cases/`: described at the top of
    `evals/runner/case.ts`, and what `checks.json` records in `evals/runner/check.ts`
    (`CheckRecord`). No version
  - Planned in `docs/PLAN.md`: the verdict (JSON, checked against a schema) and scores
    under `evals/results/`

## Run

- **Start:** nothing to serve. The CLI runs and exits: `npm run -s cfi -- --help`. To see a
  change on real data: `npm run -s cfi -- groups work/bundles/<run>` and
  `npm run -s cfi -- tool work/bundles/<run> 1 <tool> '<json>'`, on bundles built from
  `private/real-runs/` (`.claude/skills/save-real-run/`, step 5)
- **Ready check:** n/a (no server)
- **Port:** n/a
- **Status / stop:** n/a (nothing stays running)
- **Services:** none to start by hand. The shop, its Postgres and a stand-in carrier all run
  inside one container per run, with no network and no published ports
- **Production build:** none: `tsc` only type-checks
- **Images:** `cfi-shop`, from `evals/image/Dockerfile` (context: the repo's root), built by
  `npm run cases -- check` and `-- shop`. Local only, never pushed. `npm run cases -- shop`
  tests inside it, as root, which is what Playwright's image runs as
- **Worktree setup:** `npm ci` and `npm ci --prefix apps/shop` are enough. `scripts/scan-terms.sh` reads the main clone's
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
- **E2E:** the shop's own Playwright tests, unchanged: `npm run cases -- shop` (needs Docker,
  about 15 seconds after the first image build). They test the eval cases' app, not `cfi`
- **Eval cases:** `npm run -s cases -- check <id>` or `--all` (`.claude/skills/case-add/`).
  Not in `scripts/check.sh`, which only fails if a case changed since it was checked
- **Types / lint / format:** `npm run typecheck` (`tsc -p .`, strict, with
  `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` and `erasableSyntaxOnly`).
  ShellCheck on `*.sh` and `scripts/hooks/*`, actionlint on the workflows, both through
  `scripts/check.sh`, which type-checks `apps/shop/` too. No linter or formatter for TypeScript, and no suppressions file
- **Generated code:** n/a
- **Mutation testing:** n/a (by hand, or `kit-testing:review-tests`' `mutate.sh`)
- **Test locations:** beside the code as `*.test.ts`, under `src/`, `scripts/` and `evals/`, on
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
  (the agent's tools), `.claude/skills/case-add/` (eval cases, the shop, its image),
  `.claude/skills/save-real-run/` (saving a real failed run and bundling it)

## Branching

- **Base branch:** `main`
- **Branch names:** `feature/<slug>`, `fix/<slug>`, `chore/<slug>`, `docs/<slug>`
- **Merge method:** merge commit
- **Stacked PRs:** allowed; say "Stacked on #<n>" at the top of the PR body
- **PR body:** the kit's default (`kit-dev:work-step`'s `pr-body.md`). Scan the title and
  body with `scripts/scan-terms.sh` before posting (`CLAUDE.md`, **Before opening a PR**)
- **Audit fixes:** the audited PR's own branch

## Browser

- **Harness:** n/a. The shop is the only UI, and its pages are test material: look at one in
  a case's screenshot (`view_screenshot`, or `attachments/` in its bundle)
- **URLs / accounts:** n/a
- **Viewports / themes:** n/a
- **Stale-build guard:** n/a
- **PR screenshots:** n/a
- **Tool quirks:** n/a

## CI

- **Workflows:** `.github/workflows/ci.yml`, on pull requests, pushes to `main` and manual
  runs. **`Checks`** runs `scripts/check.sh` on Ubuntu; **`Shop`** builds the cases' image
  and runs the shop's own tests in it once
- **Required checks:** `Checks` and `Shop`, as the ruleset "main: require CI" names them
  (since 2026-12-29). It also requires a pull request that's up to date with `main`,
  allows only merge commits, and blocks force pushes and deletion. The admin role can
  bypass it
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
- **Held packages:** everything the shop runs on (`apps/shop/package.json`, the base image
  in `evals/image/Dockerfile`), left out of Dependabot on purpose: any change there makes
  every case unchecked. Re-check them when `playwright-core` is bumped (all four places
  move together) and before plan step 5 adds the other cases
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
  - A case that changes what the shop does (`outdated_test` most of all): run the new
    behavior with each thing it reads left out, in the cases' container. (PR #3: a dialog
    said "undefined delivery" in a case whose label needs the app to be right)
  - What a recorded check leaves out: change each thing the check depends on and see whether
    the record goes stale. (PR #3: a changed tool left all 12 cases "checked")
- **Probes:** a scratch `.ts` file under `work/` that imports the module, run with
  `node work/<file>.ts`; `npm run -s cfi -- tool <bundle> <group> <tool> '<json>'` for one
  tool call on a real bundle
- **Report:** a comment on the PR, always, once the audit is done and any fix commits are
  pushed (the owner's standing instruction, 2026-12-29). No separate go-ahead to post it
