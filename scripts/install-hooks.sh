#!/usr/bin/env bash
# Install this repo's git hooks for the whole clone (all its worktrees). Run once per
# clone.
#
# core.hooksPath points at an absolute directory in the shared git dir, holding a
# small stub. The stub runs scripts/hooks/pre-push from whichever checkout is
# pushing, and REFUSES the push if that checkout has no hook script, instead of
# silently running nothing. A relative core.hooksPath would be resolved per worktree
# and could skip the hook without a word.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
common=$(git rev-parse --path-format=absolute --git-common-dir)
hooks=$common/cfi-hooks
mkdir -p "$hooks"
cat >"$hooks/pre-push" <<'STUB'
#!/usr/bin/env bash
# Installed by scripts/install-hooks.sh. Runs the checkout's own hook.
root=$(git rev-parse --show-toplevel) || exit 1
hook=$root/scripts/hooks/pre-push
if [ ! -x "$hook" ]; then
	echo "✘ pre-push: $hook is missing in this checkout. Refusing to push unscanned." >&2
	echo "  Rebase the branch onto main (which has the hook), then push again." >&2
	exit 1
fi
exec "$hook" "$@"
STUB
chmod +x "$hooks/pre-push" "$root"/scripts/hooks/*
git config core.hooksPath "$hooks"
[ -f "$("$root"/scripts/scan-terms.sh --terms-path)" ] \
	|| echo "⚠ no .forbidden-terms yet: create it in the main clone, or every push will be refused (see CLAUDE.md)"
echo "✔ hooks installed: core.hooksPath = $hooks"
