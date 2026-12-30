#!/usr/bin/env bash
set -euo pipefail

export PATH="${PATH#*:}"
args=("$@")
while [[ ${1-} == -c ]]; do
  shift 2
done
printf '%s\n' "$1" >>"$HOME/git-calls"
case "$1:${2-}" in
cat-file:--batch-command)
  tee -a "$HOME/blob-reads" | git "${args[@]}"
  ;;
fast-import:*)
  git "${args[@]}" | tee -a "$HOME/blob-writes"
  ;;
*)
  exec git "${args[@]}"
  ;;
esac
