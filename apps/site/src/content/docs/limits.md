---
title: Limits
description: Look up the file sizes, filenames and Git features that Afterborn supports.
sidebar:
  label: Limits
---

## Sizes

| Item | Limit |
| --- | --- |
| All template files together | 256 MiB |
| One file | 64 MiB |
| A JSON, TOML or YAML file that you [share by key](./ownership.md#share-a-file-by-key) | 2 MiB |
| A [script](./tasks.md#limits) input or output | 256 KiB |

If a template is too large, use one folder of it with `--subdir`.

## Filenames

- Two names must differ in more than upper and lower case.
- Do not use colons, backslashes, or a dot or space at the end.
- A symbolic link must be relative and point to a file in the project.

## Git features

Afterborn does not support sparse checkouts, submodules, Git LFS files in templates, or custom merge drivers and filters.

There is no version for Windows.
