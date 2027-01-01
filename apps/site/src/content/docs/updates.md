---
title: Update a project
description: Check for a template update, preview the result, then apply it.
sidebar:
  label: Update a project
---

Commit your work first. Then run these commands in your project.

```sh
afterborn plan
afterborn diff
afterborn update
```

`plan` lists the files that change. `diff` shows the new lines in your files. `update` shows the list again, asks you, and makes one commit.

If both you and the template changed the same line, `plan` reports a conflict and your files stay as they are. `update` then asks if you want to start and resolve the conflict yourself. See [resolve a conflict](./conflicts.md).

## See what the template changed

```sh
afterborn diff --upstream
```

This shows the change in the template itself. It can differ from the change to your project. For example, you can already have the new name.

## Save the update you reviewed

New commits can arrive in the template while you review. To apply exactly what you saw, save the plan outside your project.

```sh
afterborn plan --save ../review.json
afterborn diff --plan ../review.json
afterborn update --plan ../review.json
```

If you save to the same file again, the new plan replaces the old one. A saved plan works for seven days. If your project changes in that time, Afterborn reports `STALE_PLAN` and you save a new one.

## Update one template

If your project has [more than one template](./layers.md), name the one to update.

```sh
afterborn plan --source ci
afterborn update --source ci
```

## Change an answer

If the template asks questions, you can give a new answer with the update.

```sh
afterborn update --data service_name=orders
```

To answer the questions again in the terminal, use `--ask`.

## See where a file comes from

```sh
afterborn explain service.conf
```

To keep a file out of future updates, [set an owner](./ownership.md).
