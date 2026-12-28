# CI Failure Investigator

[![CI](https://github.com/rdandrow/ci-failure-investigator/actions/workflows/ci.yml/badge.svg)](https://github.com/rdandrow/ci-failure-investigator/actions/workflows/ci.yml)

**Why did this Playwright run fail?** An agent that reads the evidence from a failed run
and answers with a cause and the lines that prove it, or says it can't tell.

> Status: **in development.** The evidence side is built: `cfi` turns a failed run into an
> evidence bundle, groups its failures, and runs the read-only tools the agent will use.
> The first 12 labeled cases it will be scored on exist too. The agent itself isn't built,
> no model has been called, and there are no results. The plan is in [docs/PLAN.md](docs/PLAN.md).

## What works today

```sh
cfi fetch-pr <saved-run>                       # the PR's text as it was, and the commits the run merged
cfi bundle <saved-run> --out <dir> --clone <repo clone>
cfi groups <bundle>                            # failure groups, and what rules can settle
cfi tool <bundle> 1 get_failure                # any of the agent's nine tools, on group 1
```

A saved run is a folder with `run.json`, `failed.log` and the Playwright HTML report from
a GitHub Actions run. The bundle holds only what existed when the run failed: the failed
tests, traces, the job log, the PR's text and diff, and the source at that commit. Every
tool reads only from the bundle, refuses paths that leave it, and redacts its output.

## The eval cases

Each case in [`evals/cases/`](evals/cases) is a small shop app with one known fault, in a
pull request that also has harmless changes. A case counts only once running it has shown
that the PR passes without the fault, fails with it, and leaves the evidence its label
points to where the agent's tools can see it.

```sh
npm run -s cases -- list            # the cases, and whether each is checked and approved
npm run -s cases -- check shop-01   # run one and build its bundle (needs Docker)
```

## Developing

Needs Node 26 (`.nvmrc`).

```sh
npm ci && npm ci --prefix apps/shop
scripts/install-hooks.sh   # once per clone: the pre-push hook
scripts/check.sh           # before every commit: what CI runs, plus the private-name scan
npm run -s cfi -- --help
```

`scripts/check.sh` also uses ShellCheck and actionlint. Locally a missing one is a
warning; CI requires both. The private-name scan reads a gitignored `.forbidden-terms`
file at the root of the clone, one name per line, and fails closed: create it before
running the checks. [CLAUDE.md](CLAUDE.md) has the rules every change follows.

## License

MIT
