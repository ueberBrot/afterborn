#!/bin/sh
set -eu

case $(cat) in
*'"stop_hook_active":true'* | *'"stop_hook_active": true'*) exit 0 ;;
esac

[ -x node_modules/.bin/vp ] || exit 0

status=0

changed() {
	paths=$(git --no-optional-locks status --porcelain --untracked-files=all -- "$@") || exit 2
	[ -n "$paths" ]
}

check() {
	if ! output=$("$@" 2>&1); then
		printf '%s\n' "$output" >&2
		status=2
	fi
}

if [ -x node_modules/.bin/spock ] && changed spec; then
	check node_modules/.bin/vp run test:spec
fi
if command -v blood >/dev/null 2>&1 && changed src package.blood package.lock; then
	check blood check --all-errors
	check blood lint src
fi
if changed '*.ts' '*.json' '*.jsonc' '*.astro' '*.css' '*.yml' '*.yaml' '*.toml' bun.lock; then
	check node_modules/.bin/vp check
fi

exit "$status"
