#!/usr/bin/env bash
# Opens or updates one pull request (GitHub) or merge request (GitLab) with the newest template versions.
# action.yml and ci/gitlab.yml run it in a clean checkout, with afterborn on the PATH.
set -euo pipefail
umask 077
export GIT_TERMINAL_PROMPT=0

branch=afterborn/update
token=${AFTERBORN_TOKEN:-}
unset AFTERBORN_TOKEN
scratch=$(mktemp -d "${TMPDIR:-/tmp}/afterborn.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

# The log can show text from a template, so a line there must not start a command of GitHub Actions.
say() {
	printf 'afterborn: %s\n' "${1//##[/## [}"
	if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '%s\n\n' "$1" >>"$GITHUB_STEP_SUMMARY"; fi
}

output() {
	if [ -n "${GITHUB_OUTPUT:-}" ]; then printf '%s=%s\n' "$1" "$2" >>"$GITHUB_OUTPUT"; fi
}

stop() {
	output outcome "$1"
	say "$2" >&2
	exit "${3:-1}"
}

if [ "${GITHUB_ACTIONS:-}" = true ]; then
	server=$GITHUB_SERVER_URL
	remote=$server/$GITHUB_REPOSITORY.git
	target=$GITHUB_REF_NAME
	[ "$GITHUB_REF" = "refs/heads/$target" ] || stop failed 'Run this action for a branch, for example on a schedule.'
	[ -n "$token" ] || stop failed 'The input "token" is empty.'
elif [ "${GITLAB_CI:-}" = true ]; then
	server=$CI_SERVER_URL
	remote=$CI_PROJECT_URL.git
	target=$CI_COMMIT_BRANCH
	[ -n "$token" ] || stop failed 'Add the CI/CD variable AFTERBORN_TOKEN with a token that has the scope write_repository.'
else
	stop failed 'Run this script in GitHub Actions or GitLab CI.'
fi

# Only this server gets the token, and only if it asks for one. Private templates there can use it too.
printf '%s' "$token" >"$scratch/token"
settings=$scratch/gitconfig
git config --file "$settings" --add include.path "${XDG_CONFIG_HOME:-$HOME/.config}/git/config"
git config --file "$settings" --add include.path "${GIT_CONFIG_GLOBAL:-$HOME/.gitconfig}"
git config --file "$settings" --add "credential.$server.helper" ''
git config --file "$settings" --add "credential.$server.helper" \
	"!f() { if [ \"\$1\" = get ]; then echo username=x-access-token; echo \"password=\$(cat '$scratch/token')\"; fi; }; f"
export GIT_CONFIG_GLOBAL=$settings

push() {
	local lease=$1
	shift
	if git -c core.hooksPath=/dev/null push --quiet "--force-with-lease=refs/heads/$branch:$lease" "$@" 2>"$scratch/error"; then return; fi
	case $(cat "$scratch/error") in
	*'without `workflow'*)
		stop failed 'The update changes a workflow file, and the token of a workflow cannot do that. Set the input "token" to your own token with the permission "workflows".'
		;;
	*'denied to '* | *' 403'* | *'not allowed to push'*)
		stop failed "The token cannot write to this repository. On GitHub, add \"contents: write\" below \"permissions\" of the job. On GitLab, use a token with the scope write_repository and the role Developer."
		;;
	esac
	stop failed "Git could not push the branch $branch: $(cat "$scratch/error")"
}

github() {
	if GH_HOST=${server#https://} GH_TOKEN=$token GH_ENTERPRISE_TOKEN=$token gh api "$@" 2>"$scratch/error"; then return; fi
	case $(cat "$scratch/error") in
	*'not permitted to create or approve pull requests'*)
		stop failed "This repository does not let workflows create pull requests. Open $server/$GITHUB_REPOSITORY/settings/actions, select \"Allow GitHub Actions to create and approve pull requests\" and run this workflow again."
		;;
	*'Resource not accessible by '*)
		stop failed 'The token cannot write pull requests. Add "pull-requests: write" below "permissions" of the job.'
		;;
	esac
	stop failed "GitHub did not accept the request: $(cat "$scratch/error")"
}

open_pull_request() {
	local pulls=repos/$GITHUB_REPOSITORY/pulls number state sha url
	github -X GET "$pulls" -f state=all -f "head=${GITHUB_REPOSITORY%%/*}:$branch" -f "base=$target" \
		--jq '.[] | "\(.number) \(.state) \(.head.sha) \(.html_url)"' >"$scratch/pulls"
	while read -r number state sha url; do
		if [ "$state" = open ]; then
			github -X PATCH "$pulls/$number" -f "title=$title" -F "body=@$scratch/body" --silent
			output outcome proposed
			output pull-request "$url"
			say "Updated the pull request $url"
			return
		fi
		if [ "$sha" = "$commit" ]; then
			output outcome closed
			say "Somebody closed $url, so this update stays closed. The next template version opens a new pull request."
			return
		fi
	done <"$scratch/pulls"
	github "$pulls" -f "title=$title" -f "head=$branch" -f "base=$target" -F "body=@$scratch/body" --jq .html_url >"$scratch/url"
	url=$(cat "$scratch/url")
	output outcome proposed
	output pull-request "$url"
	say "Opened the pull request $url"
}

git symbolic-ref -q HEAD >/dev/null || git switch --quiet --force-create "$target"

options=()
for id in ${AFTERBORN_SOURCES:-}; do options+=(--source "$id"); done
status=0
afterborn propose --yes --no-color ${options[@]+"${options[@]}"} >"$scratch/report" 2>&1 || status=$?
if [ "$status" = 4 ]; then
	stop conflict "Your project and the template changed the same lines. Run \"afterborn update\" in a local checkout to choose. These files need it:
$(sed -n 's/^  conflict  \(.*\)  (.*/\1/p' "$scratch/report")" 4
elif [ "$status" != 0 ]; then
	stop failed "$(cat "$scratch/report")" "$status"
fi
commit=$(sed -n 's|^Local branch [a-z]*  afterborn/update-||p' "$scratch/report")

old=
if git ls-remote --exit-code "$remote" "refs/heads/$branch" >/dev/null; then
	git fetch --quiet --no-tags "$remote" "refs/heads/$branch"
	old=$(git rev-parse FETCH_HEAD)
	if [ "$(git log -1 --no-show-signature --format=%ce "$old")" != afterborn@example.invalid ]; then
		output outcome edited
		say "Somebody added commits to the branch $branch, so it stays as it is. Merge or delete it to get the next update."
		exit
	fi
fi

if [ -z "$commit" ]; then
	if [ -n "$old" ]; then push "$old" "$remote" ":refs/heads/$branch"; fi
	output outcome current
	say 'All templates are up to date.'
	exit
fi

title=$(git log -1 --no-show-signature --format=%s "$commit")
git log -1 --no-show-signature --format=%b "$commit" | sed '/^Afterborn-Proposal: /d' >"$scratch/body"

if [ "${GITLAB_CI:-}" = true ]; then
	if [ "$old" = "$commit" ]; then
		say "The branch $branch already has this update."
		exit
	fi
	body=$(cat "$scratch/body")
	push "$old" -o merge_request.create -o "merge_request.target=$target" -o "merge_request.title=$title" \
		-o "merge_request.description=${body//$'\n'/\\n}" -o merge_request.remove_source_branch \
		"$remote" "$commit:refs/heads/$branch"
	say "Pushed the branch $branch with a merge request."
	exit
fi

if [ "$old" != "$commit" ]; then push "$old" "$remote" "$commit:refs/heads/$branch"; fi
open_pull_request
