---
title: Work offline
description: Preview updates without a network connection, manage the local cache and restore missing files.
sidebar:
  label: Offline and cache
---

Afterborn keeps a copy of each remote template that you use. With `--offline`, it uses only these copies.

```sh
afterborn plan --offline
```

An offline plan cannot tell you if the server has a newer version.

## Manage the cache

```sh
afterborn cache info
afterborn cache prune
```

`prune` deletes old copies and asks first. The versions that your projects use stay.

The cache is in `~/Library/Caches/afterborn` on macOS and `~/.cache/afterborn` on Linux. To use another folder, set `AFTERBORN_CACHE_DIR` to a full path that only you can read.

## Separate accounts

If two accounts use the same repository address, give each one a name. Afterborn then keeps separate copies.

```sh
export AFTERBORN_GIT_CONTEXT=work
```

## Restore a fresh clone

After you clone a project, Afterborn can need the template version from the lock file.

```sh
afterborn check
```

If you see `BASE_UNAVAILABLE`, run `afterborn plan` with a network connection. For a local template, put the original files back in place. If you see `TASK_BASE_MISSING`, [restore the task output](./tasks.md#restore-a-task-output).
