---
title: Errors and exit codes
description: Find out what an error means and what to do next.
sidebar:
  label: Errors and exit codes
---

If a command fails, look at the state of your project first.

```sh
afterborn status
git status --short
```

## Common errors

| Message | What to do |
| --- | --- |
| `NOT_A_PROJECT` | Go to the folder that has `afterborn.toml`. |
| `CONFIRMATION_REQUIRED` | Run the command in a terminal, or add `--yes`. |
| `DESTINATION_EXISTS` | Choose a new or empty folder. |
| `STALE_PLAN` | Your project changed. Save a new plan. |
| `PLAN_EXISTS` | Choose a new filename for the plan. |
| `MISSING_ANSWER` | Add the answer with `--data KEY=VALUE`. |
| `UNRESOLVED` | Stage each resolved file with `git add`. |
| `UNSUPPORTED_TEMPLATE` | See [what works in other template formats](./compatibility.md#what-works). |
| `MIGRATION_BASE` | [Update to an earlier version first](./migrations.md#recover-an-unversioned-project). |
| `TASK_UNCERTAIN` | Look at the output file, then [acknowledge the task](./tasks.md#create-a-report). |
| `INVALID_LOCK` | Restore `afterborn.lock` from Git. |
| `GIT_UNAVAILABLE`, `GIT_UNSUPPORTED` | Install or update Git, then run `afterborn doctor`. |
| `GIT_POLICY` | A Git setting changes file contents, for example a filter or a merge driver. Turn it off for this project. |
| `CACHE_ACCESS` | Check the owner and permissions of the cache folder. |
| `CACHE_BUSY` | Wait until the other Afterborn command is done. |

For problems with a repository, see [Git repositories](./sources.md#when-a-repository-does-not-work). For an update that stopped, see [conflicts](./conflicts.md#recover-an-interrupted-update).

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Afterborn cannot read or write a file |
| 2 | An argument or a configuration file is wrong |
| 3 | An update is available, or a check found a difference |
| 4 | There is a conflict |
| 5 | Afterborn needs a review or an approval |
| 6 | Git, the network or a tool failed |
| 7 | An update stopped before it was complete |
| 125 | npm did not install the program for your system. Install it again with optional dependencies. |
| 130 | You stopped the command |
