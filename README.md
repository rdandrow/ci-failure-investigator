# CI Failure Investigator

[![CI](https://github.com/rdandrow/ci-failure-investigator/actions/workflows/ci.yml/badge.svg)](https://github.com/rdandrow/ci-failure-investigator/actions/workflows/ci.yml)

**Why did this Playwright run fail?** An agent that reads the evidence from a failed run
and answers with a cause and the lines that prove it, or says it can't tell.

> Status: **repo setup.** The `cfi` command exists and does nothing yet. No model has been
> called, and there are no results. The plan is in [docs/PLAN.md](docs/PLAN.md).

## Developing

Needs Node 26 (`.nvmrc`).

```sh
npm ci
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
