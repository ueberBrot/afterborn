---
title: What an update can preserve
description: Understand the three inputs to a merge, the accepted baseline and the cases that need a decision.
sidebar:
  label: Merge behavior and limits
---

Imagine your template originally set `name=example`. You changed it to `orders`. The next template sets `name=example-api`. A copy operation would lose a name. A three-way merge can show you both changes and the line they came from.

## What becomes the next baseline

Afterborn compares the previous pristine template output, the committed project and the proposed template output. It uses the old answers for the old tree and the proposed answers for the new tree.

When you resolve the example as `orders-api`, Git records your choice in the project. Afterborn remembers `example-api` as the new template value. This distinction lets your choice survive a later update to a different line. [Try the full conflict](./conflicts.md).

With several sources, Afterborn combines the rendered contributions under the declared [ownership rules](./ownership.md). A source can supply one key or block while your project owns the rest. Changing a shared answer can render a dependent again without moving its Git revision.

## When to intervene

- **Binary files and deletions.** Inspect the Git stages. A file without markers can still need a decision.
- **Unrelated work.** Commit or move it before applying a saved plan. Afterborn checks the reviewed branch and index.
- **Another Git operation.** Finish it first. If an Afterborn write stopped midway, inspect [recovery status](./conflicts.md#recover-after-an-interruption).
- **Rewritten history.** Review changed tags, downgrades and a replaced branch before accepting a new revision.
- **Missing inputs.** A fresh clone can lack files that existed only in the pristine template. [Restore the accepted inputs](./cache.md).

## File and Git limits

Use a full checkout. Sparse indexes, custom content filters and merge drivers can change which bytes Git reads or writes. If a policy check stops the plan, inspect that setting before choosing another checkout.

Planning checks every tracked path in the proposed tree, including files that belong only to your project. A successful `afterborn check --frozen` verifies the accepted baseline. It can't tell you whether a future update will leave a link without a target.

- Choose names that stay distinct when case changes. Avoid colons, backslashes, trailing dots or spaces, combining characters and invisible direction marks. Keep paths within 4096 bytes.
- Use relative links to files and directories inside the project. The target must exist after the merge. Avoid cycles and chains longer than 40 links.

For example, if you moved `service` to `local-service` and the template still edits `service`, review both renames. Afterborn stops if Git would apply the edit to an unmanaged file. Align the paths or [declare a migration](./migrations.md) before you retry.

Afterborn limits the combined baseline to 256 MiB and an individual file to 64 MiB. Use `--subdir` for a smaller tree. [Structured merges](./ownership.md) have a 2 MiB file limit. Resolve Git LFS pointers and avoid submodules in the selected files.

Use [doctor](./install.md#confirm-git-support) to check the installed Git commands. Read [supported template syntax](./compatibility.md) and [task limits](./tasks.md#limits) before you import a project.
