---
title: Project files and JSON replies
description: Read the manifest, lock and CLI protocol, choose an answer source and check the environment settings.
sidebar:
  label: Files, JSON and environment
---

Afterborn records what to follow and what you accepted in two separate files. Commit both with the generated project. You can inspect them from your current commit.

```sh
git show HEAD:afterborn.toml
git show HEAD:afterborn.lock
afterborn list --agent
```

## Project files

| File | Contents |
| --- | --- |
| `afterborn.toml` | TOML format 1. Source IDs, locations, selectors, output paths and file ownership. |
| `afterborn.lock` | JSON format 1, engine 1. Accepted revisions, answers, the pristine tree and file inventory. |
| `recipes/*.toml` | Project-owned rules for transforming a source. |
| `afterborn.template.toml` | A native template's questions, rules, tests, versions, migrations and tasks. |

The [example manifest](../../../../../examples/afterborn.toml) includes two sources. The [example recipe](../../../../../examples/service.toml) selects files and changes a service name. The manifest names sources by ID, so `--source app` keeps the same meaning when a branch moves.

Review manifest changes in Git. Never edit the lock to make a check pass. If you see `INVALID_LOCK`, restore the accepted version from trusted history and check the CLI version. A template [migration](./migrations.md) changes project content. It doesn't upgrade the lock format.

## Reply schema

Use `--json` or `--agent` for one JSON reply. Read `schemaVersion` before the result. Version 1 includes these fields.

| Field | How to use it |
| --- | --- |
| `command` | Match the requested operation. |
| `status` and `exitCode` | Distinguish success, a preview conflict, an open conflict and failure. Check the process exit code too. |
| `offline` | Check whether the request used offline mode. |
| `result` | Read the command's data. A failure has a null result. |
| `diagnostics` | Branch on `code`. Show the message, `fix` and `projectState` when present. |
| `nextActions` | Offer read-only follow-up commands. |

[Download the JSON Schema](../../../../../packages/afterborn/schemas/v1.json) for draft 2020-12. Its root describes all command replies. Use `#plan` or `#update` for one command and `#savedPlan` for a saved review.

Valid JSON doesn't authorize a change. When applying a plan the CLI checks the local review, project, branch and accepted state. Keep the original review ID. For errors, use the [exit code table](./diagnostics.md).

## Answer precedence

Values from `--data` take priority over `--data-file`. Afterborn then checks project overrides, accepted answers and template defaults, in that order. Pass `--ask` to revisit answers in a terminal. Use `--data app.name=orders` to identify the source when a plan spans multiple templates.

## Environment

| Variable | Effect |
| --- | --- |
| `AFTERBORN_CACHE_DIR` | Choose a private absolute cache directory outside projects. |
| `XDG_CACHE_HOME` | Set the parent for the [default cache](./cache.md#choose-a-cache-location). |
| `AFTERBORN_GIT_CONTEXT` | Separate cached copies for different accounts. Git still handles authentication. |
| `AFTERBORN_REGISTRY` | Select a catalog. An explicit `--registry FILE` wins. |
| `SSL_CERT_FILE` and `SSL_CERT_DIR` | Set OpenSSL trust locations for repository search. For a single search use `--ca-file FILE`. |
| `NO_COLOR` | Disable terminal color. It takes priority over `--color always`. |
| `TERM` | With automatic color, `dumb` requests plain output. |

Use `afterborn guide list` for the installed guides and `afterborn --help-all --agent` for the option catalog. [Browse the commands](./commands.md).
