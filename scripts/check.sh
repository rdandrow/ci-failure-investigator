#!/usr/bin/env bash
# The repo's checks. Run before every commit; CI and the pre-push hook run it too.
# Usage: scripts/check.sh   (exit 1 on any problem)
#
# Locally a missing tool is a warning; in CI ($CI is set) it's an error, so CI can
# never pass by skipping a check.
set -euo pipefail
cd "$(dirname "$0")/.."

fail=0
err() { echo "✘ $*"; fail=1; }
need_tool() {
	if [ -n "${CI:-}" ]; then err "$1 not found; CI must run this check"; else echo "⚠ $1 not found: skipping $2"; fi
}

# 1. Everything git would publish: tracked files plus new files that aren't ignored.
#    -z keeps names with spaces or non-ASCII characters intact.
publishable=()
while IFS= read -r -d '' f; do
	if [ -f "$f" ]; then
		publishable+=("$f")
	elif [ ! -e "$f" ] && [ ! -L "$f" ]; then
		continue # deleted in the working tree but not yet staged: nothing to scan
	else
		err "can't read listed file: $f"
	fi
done < <(git ls-files -z -co --exclude-standard)

# 2. No machine paths. This script is exempt because the pattern itself matches.
#    Windows: any drive letter, one or more / or \, then Users in either case and
#    another separator. Without that last one, a URL whose host starts with "users"
#    reads as drive "s:" and a home directory.
if grep -nE '/Users/|/home/[a-z]|[A-Za-z]:[/\\]+[Uu]sers[/\\]' "${publishable[@]}" | grep -v '^scripts/check.sh:'; then
	err "absolute machine paths found (above)"
fi

# 3. No private names (CLAUDE.md rule 7), in file contents or file names. The terms
#    live in the gitignored .forbidden-terms. Locally a missing file is an error (fail
#    closed). GitHub Actions has no copy, so only there is the check skipped.
if [ -f "$(scripts/scan-terms.sh --terms-path)" ] || [ -z "${GITHUB_ACTIONS:-}" ]; then
	rc=0
	scripts/scan-terms.sh "${publishable[@]}" || rc=$?
	if [ $rc -eq 0 ]; then
		printf '%s\n' "${publishable[@]}" | scripts/scan-terms.sh - --label "file name" || rc=$?
	fi
	case $rc in
		0) ;;
		1) err "private names found (above)" ;;
		*) err "the private-name scan couldn't run (above)" ;;
	esac
else
	echo "ℹ GitHub Actions has no .forbidden-terms: the private-name scan runs locally and in the pre-push hook"
fi

# 4. ShellCheck on every shell script, plus the git hooks (no extension).
shell_scripts=()
while IFS= read -r -d '' f; do shell_scripts+=("$f"); done < <(git ls-files -z -co --exclude-standard -- '*.sh' 'scripts/hooks/*')
if [ ${#shell_scripts[@]} -gt 0 ]; then
	if command -v shellcheck >/dev/null; then
		shellcheck "${shell_scripts[@]}" || err "ShellCheck found problems (above)"
	else
		need_tool shellcheck "ShellCheck on ${#shell_scripts[@]} scripts"
	fi
fi

# 5. actionlint on the workflows. A workflow GitHub can't parse fails as "invalid
#    workflow" with no run to read.
workflows=()
while IFS= read -r -d '' f; do
	[ -f "$f" ] && workflows+=("$f")
done < <(git ls-files -z -co --exclude-standard -- '.github/workflows/*.yml' '.github/workflows/*.yaml')
if [ ${#workflows[@]} -gt 0 ]; then
	if command -v actionlint >/dev/null; then
		actionlint "${workflows[@]}" || err "actionlint found problems (above)"
	else
		need_tool actionlint "actionlint on ${#workflows[@]} workflow(s)"
	fi
fi

# 6. Type-check and test, with the pinned toolchain from package-lock.json.
if [ -x node_modules/.bin/tsc ]; then
	node_modules/.bin/tsc -p . || err "type check failed (above)"
	npm test --silent || err "tests failed (above)"
else
	err "node_modules is missing: run 'npm ci' first"
fi

# 7. Type-check the shop app, which is a project of its own with its own packages. Its
#    end-to-end tests need Docker: CI's Shop job and `npm run cases -- shop` run them.
if [ -x apps/shop/node_modules/.bin/tsc ]; then
	apps/shop/node_modules/.bin/tsc -p apps/shop || err "the shop's type check failed (above)"
else
	need_tool "apps/shop/node_modules (npm ci --prefix apps/shop)" "the shop's type check"
fi

if [ $fail -ne 0 ]; then
	echo "✘ check failed"
	exit 1
fi
echo "✔ all checks passed"
