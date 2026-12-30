#!/usr/bin/env bash
set -euo pipefail
umask 077
export GIT_TERMINAL_PROMPT=0

base=$(git symbolic-ref -q HEAD) || {
	echo 'Check out the named target branch before proposing an update.' >&2
	exit 5
}
scratch=$(mktemp -d "${TMPDIR:-/tmp}/afterborn.XXXXXXXX")
review="$scratch/review.json"
result="$scratch/result.json"
checkout=""
cleanup() {
	if [[ -n "$checkout" && -f "$checkout/.git" ]]; then
		git -c core.hooksPath=/dev/null worktree remove --force "$checkout"
	elif [[ -n "$checkout" && -d "$checkout" ]]; then
		rmdir -- "$checkout"
	fi
	rm -rf -- "$scratch"
}
trap cleanup EXIT

check_origin() {
	local refs name sha target="" existing=""
	if [[ -n "$branch" ]]; then
		refs=$(git ls-remote --refs origin "$base" "refs/heads/$branch")
	else
		refs=$(git ls-remote --refs origin "$base")
	fi
	while IFS=$'\t' read -r sha name; do
		case "$name" in
		"$base") target=$sha ;;
		"refs/heads/$branch") existing=$sha ;;
		esac
	done <<<"$refs"
	if [[ "$target" != "$head" || "$(git rev-parse HEAD)" != "$head" ]]; then
		echo 'The target branch changed. Review a fresh proposal from its current HEAD.' >&2
		exit 5
	fi
	if [[ -n "$existing" && "$existing" != "$commit" ]]; then
		echo 'The remote proposal branch has other commits. Preserve them and review manually.' >&2
		exit 5
	fi
}

request() {
	local status
	if afterborn propose --agent "$@" >"$result"; then
		return
	else
		status=$?
	fi
	jq -r 'if .status == "would_conflict" then "Resolve conflicts in a local checkout before proposing changes." else .diagnostics[] | [.code,.fix] | @tsv end' "$result" >&2
	exit "$status"
}

options=(--dry-run --save "$review")
for id in "$@"; do
	options+=(--source "$id")
done
request "${options[@]}"
head=$(jq -er '.result.plan.baseHead' "$result")
branch=$(jq -er '.result.branch' "$result")
commit=$(jq -er '.result.commit' "$result")
case $(jq -er '.result.outcome' "$result") in
unchanged)
	check_origin
	echo 'All selected sources are current.'
	exit 0
	;;
preview) ;;
*)
	echo 'The proposal requires preparation or a separate review. See afterborn guide proposals.' >&2
	exit 5
	;;
esac
check_origin
request --plan "$review" --review "$(jq -er '.result.plan.planId' "$result")" --yes
jq -e --arg id "$commit" --arg ref "$branch" \
	'.result | (.outcome == "created" or .outcome == "reused") and .commit == $id and .branch == $ref' "$result" >/dev/null

checkout=$(mktemp -d "$(dirname "$(git rev-parse --show-toplevel)")/.afterborn-verify.XXXXXXXX")
git -c core.hooksPath=/dev/null worktree add --quiet --detach "$checkout" "$commit"
(cd "$checkout" && afterborn check --frozen --quiet)
check_origin
test "$(git rev-parse --verify "refs/heads/$branch")" = "$commit"
jq -r '.result | "## \(.title)\n\n\(.body)\n\nLocal branch `\(.branch)` at `\(.commit)`."' "$result"
