---
title: Run a template script
description: Use a small Lua script in a template to create a file. Afterborn runs it only after you approve it.
sidebar:
  label: Scripts
---

Most templates only need [questions and file rules](./templates.md). If you need more, a task turns one text file into another with Lua. The script cannot read other files, use the network or start programs.

## Add a script

This task in `afterborn.template.toml` reads `service.txt` and writes `headline.txt`.

```toml
[[tasks]]
id = "headline"
phase = "prepare"
input = "service.txt"
output = "headline.txt"
script = "return string.upper(input)"
```

## Approve it

Afterborn never runs a script on its own, not even with `--yes`. First read the script and get its approval code.

```sh
afterborn template inspect ./starter
afterborn init ./starter orders --dry-run --agent
```

The preview contains an `approval` value. Use it in place of `APPROVAL`. Then look at the file that the script made.

```sh
afterborn task prepare init ./starter orders --approve APPROVAL --agent
afterborn init ./starter orders --dry-run --show headline.txt --agent
```

If the text in `result.preview.text` is correct, create the project with the new `reviewId`.

```sh
afterborn init ./starter orders --review REVIEW_ID --yes
```

If the script or its input changes, you approve it again.

## Approve a script in an update

```sh
afterborn plan --save ../pending.json --agent
afterborn task prepare --plan ../pending.json --approve APPROVAL
afterborn plan --save ../ready.json
afterborn update --plan ../ready.json
```

## Create a report

A task with `phase = "post"` runs after the update and writes a file outside your project.

```toml
[[tasks]]
id = "report"
phase = "post"
input = "service.txt"
output = "report.txt"
script = "return 'Report ' .. input"
```

```sh
afterborn task run report --source app --output ../report.txt --dry-run
afterborn task run report --source app --output ../report.txt --approve APPROVAL
```

If a report stops halfway, look at the output file. Then get the ID from `afterborn task status` and run `afterborn task acknowledge --approve INSPECTION_ID`.

## Restore a task output

A fresh clone can report `TASK_BASE_MISSING`. Make the output again.

```sh
afterborn task restore --dry-run
afterborn task restore --approve APPROVAL
```

## Limits

| Item | Limit |
| --- | --- |
| Input and output | 256 KiB each |
| Script | 16 KiB |
| Memory | 8 MiB |
| Steps | 250,000 |
