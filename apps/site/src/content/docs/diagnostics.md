---
title: Exit codes and errors
description: Find the next safe step after a failed preview, interrupted update or Git error.
---

For a failed write, inspect the checkout before you repeat the command.

```sh
afterborn status
git status --short
```

For JSON, use `--agent` or `--json`. Read `diagnostics[].code` for the reason and `diagnostics[].fix` for a suggested action. Check `projectState` before you act. A failed command has a null `result`.

## Exit codes

| Code | Meaning and next step |
| --- | --- |
| 0 | Success. An update can succeed with no changes. |
| 1 | A read, write or internal operation failed. Check disk space and file access. |
| 2 | The arguments, configuration or data need a change. Read `afterborn help COMMAND`. |
| 3 | A frozen check found drift, or a freshness check found an update. Run `afterborn plan`. |
| 4 | A plan predicts a conflict, or Git needs a resolution. Read `status` before you act. |
| 5 | Afterborn refused the action. Check the plan, source and approval before you try again. |
| 6 | A tool, Git source or network connection failed. Run `afterborn doctor` and check access. |
| 7 | An interrupted operation needs recovery. Preserve your edits and inspect both status reports. |
| 125 | The npm launcher couldn't start the native CLI. Read stderr. For `MISSING_BINARY`, reinstall `@ueberbrot/afterborn` with optional dependencies enabled. Even with `--agent`, stdout is empty. |
| 130 | The command stopped before it recorded a pending write. Inspect the checkout if you interrupted an update. |

## Common problems

| Diagnostic | What to do |
| --- | --- |
| `NOT_A_PROJECT` | Change to the directory that contains `afterborn.toml` and the committed lock. |
| `GIT_UNAVAILABLE` | Check Git and its helpers on `PATH`. Run `afterborn doctor`. |
| `PLAN_EXISTS` | Pick a new filename outside the worktree. An older plan can still be useful for a review. |
| `MISSING_ANSWER` | Run `afterborn template inspect SOURCE`. Pass the missing public value with `--data KEY=VALUE`. |
| `UNSUPPORTED_TEMPLATE` | Run `afterborn guide compatibility`. Replace the unsupported feature in a copy of the template. |
| `MIGRATION_BASE` | Keep the lock and [accept a version before the first migration](./migrations.md#recover-an-unversioned-project). |
| `TASK_UNCERTAIN` | Run `afterborn task status`. Inspect the destination before you acknowledge a report. |

## A conflict has two states

`would_conflict` describes a preview. The checkout still contains your files. Inspect the diff before you decide whether to start a resolution.

`pending_conflict` means Git needs a decision in the checkout. Run `git ls-files -u` to see the competing versions. Stage only the paths that you resolve. Run `afterborn update --continue` when the index contains the result you want.

To cancel an untouched conflict, use `afterborn update --abort`. If you already edited the files, save a separate copy first. Never delete the Git state or the Afterborn journal to clear an error.
