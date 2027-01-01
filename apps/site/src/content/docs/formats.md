---
title: Files, JSON and environment
description: Look up the project files, the JSON output and the environment variables.
sidebar:
  label: Files, JSON and environment
---

## Project files

| File | Contents |
| --- | --- |
| `afterborn.toml` | Your templates, their versions and the [file owners](./ownership.md). You can edit it. |
| `afterborn.lock` | The exact versions, answers and files that you accepted. Do not edit it. |
| `recipes/*.toml` | Your [recipes](./templates.md#adapt-a-repository-with-a-recipe). |
| `afterborn.template.toml` | The questions and rules of a [template](./templates.md). It is in the template, not in your project. |

Commit all of them. Examples: [afterborn.toml](../../../../../examples/afterborn.toml) and [service.toml](../../../../../examples/service.toml).

## JSON output

Add `--json` or `--agent` to any command. Afterborn then prints one JSON object and never asks a question.

| Field | Meaning |
| --- | --- |
| `schemaVersion` | The version of this format, now 1 |
| `command` | The command that you ran |
| `status` | `ok`, `error`, `would_conflict` or `pending_conflict` |
| `exitCode` | The [exit code](./diagnostics.md) |
| `offline` | If the command used only local copies |
| `result` | The data. `null` after an error |
| `diagnostics` | Errors and warnings with a `code`, a `message` and a `fix` |
| `nextActions` | Useful next commands that change nothing |

[Download the JSON Schema](../../../../../packages/afterborn/schemas/v1.json) to validate the output.

## Answer order

If an answer has more than one value, the first in this list wins.

1. `--data`
2. `--data-file`
3. Values in `afterborn.toml`
4. Your earlier answers
5. Defaults from the template

With several templates, write `--data app.name=orders` to name the template.

## Environment variables

| Variable | Effect |
| --- | --- |
| `AFTERBORN_CACHE_DIR` | Folder for the [cache](./cache.md) |
| `AFTERBORN_GIT_CONTEXT` | Name for a [separate account](./cache.md#separate-accounts) |
| `AFTERBORN_REGISTRY` | Default [team list](./discovery.md#share-a-list-with-your-team) |
| `SSL_CERT_FILE`, `SSL_CERT_DIR` | Certificates for `afterborn search` |
| `NO_COLOR` | No color in the terminal |
