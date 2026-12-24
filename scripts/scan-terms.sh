#!/usr/bin/env bash
# Scan files (or stdin) for terms that must never be published from this repo: the
# names of private repos, employers and people, listed one per line in the gitignored
# .forbidden-terms file.
#
# Usage:
#   scripts/scan-terms.sh <file>...              # scan files
#   scripts/scan-terms.sh - [--label <text>]     # scan stdin (a PR body, a commit)
#   scripts/scan-terms.sh --terms-path           # print the terms file it would use
#
# The terms file is FORBIDDEN_TERMS_FILE if set, else .forbidden-terms at the root of
# the MAIN clone. It's gitignored, so linked worktrees don't have a copy; they share
# the main clone's.
#
# Format: one term per line. Text after `#` is a comment, blank lines are skipped, and
# surrounding whitespace is trimmed. Matching is literal, whole-word, and
# case-insensitive. Don't hand-type `grep -f .forbidden-terms`: grep reads each raw
# line as a pattern, so a line with an inline comment (`term  # note`) never matches.
#
# Exit: 0 nothing found, 1 a term was found (each match is printed), 2 the scan
# couldn't run (no terms file, no terms in it, bad arguments, unreadable file). A
# missing terms file is an error, not a pass: the scan fails closed.
set -uo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
if [ -n "${FORBIDDEN_TERMS_FILE:-}" ]; then
	terms_file=$FORBIDDEN_TERMS_FILE
else
	common=$(git -C "$here" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || common=""
	case "$common" in
		*/.git) terms_file=${common%/.git}/.forbidden-terms ;;
		*) terms_file=$here/.forbidden-terms ;;
	esac
fi

if [ "${1:-}" = "--terms-path" ]; then
	echo "$terms_file"
	exit 0
fi

label="(stdin)"
args=()
while [ $# -gt 0 ]; do
	case "$1" in
		--label) [ $# -ge 2 ] || { echo "usage: --label needs a value" >&2; exit 2; }; label=$2; shift 2 ;;
		*) args+=("$1"); shift ;;
	esac
done
[ ${#args[@]} -ge 1 ] || { echo "usage: scan-terms.sh <file>... | - [--label <text>] | --terms-path" >&2; exit 2; }
if [ ! -f "$terms_file" ]; then
	echo "✘ scan-terms: no $terms_file. Create it (one private name per line; see CLAUDE.md, rule 7)," >&2
	echo "  or set FORBIDDEN_TERMS_FILE (needed with a bare repo or a separate git dir)." >&2
	exit 2
fi

# Clean term list: strip comments and surrounding whitespace (pure bash: `xargs`
# would mangle quotes), drop blanks.
patterns=$(mktemp "${TMPDIR:-/tmp}/scan-terms.XXXXXX") || exit 2
trap 'rm -f "$patterns"' EXIT
while IFS= read -r line || [ -n "$line" ]; do
	line=${line%%#*}
	line=${line#"${line%%[![:space:]]*}"}
	line=${line%"${line##*[![:space:]]}"}
	[ -n "$line" ] && printf '%s\n' "$line"
done <"$terms_file" >"$patterns"
if [ ! -s "$patterns" ]; then
	echo "✘ scan-terms: $terms_file has no terms" >&2
	exit 2
fi

if [ "${args[0]}" = "-" ]; then
	[ ${#args[@]} -eq 1 ] || { echo "usage: '-' can't be combined with files" >&2; exit 2; }
	out=$(grep -aniwF -f "$patterns" -); rc=$?
	[ $rc -eq 0 ] && while IFS= read -r hit; do printf '%s:%s\n' "$label" "$hit"; done <<<"$out"
else
	for f in "${args[@]}"; do
		[ -r "$f" ] || { echo "✘ scan-terms: can't read $f" >&2; exit 2; }
	done
	grep -aHniwF -f "$patterns" -- "${args[@]}"; rc=$?
fi
case $rc in
	0) echo "✘ forbidden term found (above). Remove it before publishing." >&2; exit 1 ;;
	1) exit 0 ;;
	*) echo "✘ scan-terms: grep failed" >&2; exit 2 ;;
esac
