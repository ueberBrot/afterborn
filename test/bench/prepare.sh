#!/bin/sh
set -eu

test -f "$HOME/afterborn-benchmark"
test "$HOME" = "$TMPDIR/home"
case "$1" in
fresh | cold)
  test "$PWD" = "$TMPDIR"
  if test -f "$HOME/sample"; then
    printf . >>"$HOME/sample"
  fi
  rm -rf ./output
  if test "$1" = cold; then
    rm -rf ./home/cache
  fi
  ;;
rollback)
  test "$PWD" = "$TMPDIR/project"
  code=0
  afterborn update --plan ../conflict.json --allow-conflicts --quiet || code=$?
  test "$code" = 4
  test -f .git/afterborn.pending.json
  ;;
*)
  exit 2
  ;;
esac
