---
title: Approve a template task
description: Review a Lua transformation, apply the prepared output and recover an interrupted report.
sidebar:
  label: Optional Lua tasks
---

Most templates only need questions and file rules. A task lets a template turn one text file into another. Inspect its code, input and output before you approve it. A preview, `--yes` or a normal update never runs a script.

## Prepare a file

A native template can put this table in `afterborn.template.toml`. It reads the rendered `service.txt` and creates `headline.txt`.

```toml
[[tasks]]
id = "headline"
phase = "prepare"
input = "service.txt"
output = "headline.txt"
script = "return string.upper(input)"
```

The script receives `input` as a string and returns UTF-8 text. The Lua environment has no file, shell, network or environment-variable access. The host reads and writes the declared files.

First check the script at the selected revision. Compare its SHA-256 digest with the one in the inspection.

```sh
afterborn template inspect ./starter
afterborn init ./starter orders --dry-run --agent
```

A required task has an `approval` value in the preview. If you accept this exact transformation, replace `APPROVAL` with that value. Repeat the original source, destination and answer options.

```sh
afterborn task prepare init ./starter orders --approve APPROVAL --agent
afterborn init ./starter orders --dry-run --show headline.txt --agent
```

Read `result.preview.text`. For example, if `service.txt` contains `orders`, the preview shows `ORDERS`. Compare `result.preview.digest` with `result.digest` from `task prepare`. They should match for this example. An [ownership rule](./ownership.md) such as `append-unique` can remove duplicate lines after preparation and change the digest. Review the final text before using the **new** `result.reviewId` for `REVIEW_ID`.

Omit `--agent` for a line-by-line view in your terminal. Use `--show PATH` once per generated text file, up to 256 KiB each. For a file named `--report`, write `--show ./--report`. Without `--show` the preview lists the files and keeps their contents out of the log.

```sh
afterborn init ./starter orders --review REVIEW_ID --yes
```

For `add` or `adopt`, use `result.planId` from the fresh preview for `--review`. Changing the script, revision or input requires a fresh decision. The MCP server can't grant task execution.

## Update a prepared file

Save the pending plan first. A plan with a required task describes the inputs and cannot be applied. After each preparation, make a fresh plan.

```sh
afterborn plan --save ../pending.json --agent
afterborn task prepare --plan ../pending.json --approve APPROVAL
afterborn plan --save ../ready.json
afterborn diff --plan ../ready.json
afterborn update --plan ../ready.json
```

For `TASK_BASE_MISSING` in a fresh clone, inspect the locked task before you restore it.

```sh
afterborn task restore --dry-run
afterborn task restore --approve APPROVAL
afterborn check --frozen
```

Restore verifies the Git blob against the accepted version. It updates the local cache and leaves project files alone.

## Write an optional report

A post task reads a committed file owned by its source. This one makes a separate report.

```toml
[[tasks]]
id = "report"
phase = "post"
input = "service.txt"
output = "report.txt"
script = "return 'Report ' .. input"
```

Choose a new file with the declared name outside the project. Only post reports need a separate destination. Preview first and use the returned approval if you want that report.

```sh
afterborn task run report --source app --output ../report.txt --dry-run
afterborn task run report --source app --output ../report.txt --approve APPROVAL
afterborn task status
```

Afterborn keeps a receipt for each source revision and task ID across linked worktrees. If a write stopped at an uncertain point, check the output file. Then record your inspection with the ID from `task status`.

```sh
afterborn task acknowledge --approve INSPECTION_ID
```

Acknowledging doesn't repeat or undo the write. Correct a failed task in a new release.

## Limits

Each input and output can be up to 256 KiB. The script can contain up to 16 KiB of source. The interpreter allows 250,000 steps, 48 call levels, 2,048 tables and 8 MiB of memory.
