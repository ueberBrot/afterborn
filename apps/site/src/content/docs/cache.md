---
title: Work offline and recover a baseline
description: Use verified Git copies, separate accounts on a shared host and restore missing inputs after a fresh clone.
sidebar:
  label: Offline use and recovery
---

Run a preview while you have access to the remote. You can then plan against the last verified copy while travelling.

```sh
afterborn plan
afterborn plan --offline
afterborn cache info
```

An offline plan tells you about the revisions on this machine. It can't tell you whether the server has a newer commit. A [frozen check](./ci.md) examines the accepted state without refreshing the sources.

## Separate accounts

Set `AFTERBORN_GIT_CONTEXT` to a short, nonsecret name when two accounts use the same remote URL. This separates cached copies. Git still chooses your credentials.

```sh
export AFTERBORN_GIT_CONTEXT=work
afterborn plan
afterborn plan --offline
```

If you change the context, the first offline read can return `OFFLINE_MISS`. Fetch once with the intended account. Keep private caches out of shared CI artifacts.

## Choose a cache location

Afterborn uses the first available location in this list.

1. `AFTERBORN_CACHE_DIR`, if you set it to an absolute path.
2. `$XDG_CACHE_HOME/afterborn`, if `XDG_CACHE_HOME` is absolute.
3. `$HOME/Library/Caches/afterborn` on macOS or `$HOME/.cache/afterborn` on Linux.

Choose a directory outside your projects that only you can access.

```sh
export AFTERBORN_CACHE_DIR="$HOME/.afterborn-private"
mkdir -p -m 700 "$AFTERBORN_CACHE_DIR"
afterborn cache info
```

If you see `CACHE_ACCESS`, check the path, owner and permissions. For `CACHE_BUSY`, let the current refresh finish.

## Reclaim space

```sh
afterborn cache prune --dry-run
afterborn cache prune --yes
```

Review the byte counts first. Pruning removes old Git copies that newer copies have replaced. It leaves active reads, incomplete transfers, accepted baselines, reviews and task receipts alone. A reader that starts between these commands can change how much space you recover.

## Restore a fresh clone

A baseline is the exact template output you last accepted, before your project edits. The committed lock identifies it. Afterborn first looks for the file contents in Git and in the local cache. If necessary, it can rebuild the baseline from the locked inputs.

```sh
afterborn list
afterborn check --frozen
afterborn plan
```

If the check reports `BASE_UNAVAILABLE`, restore the original local source or make the locked commit available to Git. An online plan can fetch a missing remote input. For a directory, you may need the original snapshot. A new export from today's branch can have different bytes.

If a [task](./tasks.md) prepared the original files, `TASK_BASE_MISSING` asks you to review `afterborn task restore --dry-run`. Restore the exact approved output before planning a new revision. Keep the lock and your local work intact.
