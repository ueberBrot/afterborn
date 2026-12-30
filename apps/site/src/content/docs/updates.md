---
title: Review and apply an update
description: Compare the incoming template with the proposed project, save one exact plan and check the result.
sidebar:
  label: Review an update
---

Start at the project root on a named branch. Commit the changes you want to keep. Finish any pending Git operation before you ask Afterborn to write.

```sh
git status --short --branch
afterborn status
afterborn list
afterborn outdated
```

`list` shows what you follow. `outdated` checks for newer revisions. A newer revision doesn't tell you which files will change. For that, make a plan.

## Save a plan

Use a new filename outside the worktree. Keep it private. The review can contain project paths, answers and revisions.

```sh
afterborn plan --save ../review.json
afterborn diff --plan ../review.json
afterborn diff --upstream --plan ../review.json
```

The first diff shows the result for **your project**. The second shows **what the template changed**. They can differ. For example, if you own the service name, a change to the template's name may leave your file alone.

Inspect the source revisions, deletions, task requests and conflicts. If you want only one source, [select it when you plan](./layers.md).

## Apply the reviewed change

```sh
afterborn update --plan ../review.json
git show --stat HEAD
afterborn check --frozen
```

A clean update records one commit. If the project is already up to date, Afterborn adds none.

Run `git show --format=fuller HEAD` to see who applied the update. Git can keep **Afterborn** as the author, dated 1 January 2000, even if you resolved conflicts. The fixed author and date make the same preview reproducible. The **committer** field shows the Git identity that applied the change.

## When a review expires

The seven days start when you last saved that exact plan ID in this checkout. Saving the same plan as `../second-review.json` renews the window for the identical file at `../review.json` too. If an agent's approval has expired, it must ask again even if the CLI still accepts the plan.

Afterborn checks the file contents, branch, starting commit and inputs again. New commits on the source branch don't change the reviewed revision. If you get `STALE_PLAN`, save a new plan and review it. Use `--review ID` to [check the exact plan ID](./agents.md#pin-the-review) when applying it.

## Keep, merge or replace a file

Afterborn compares three versions of a file.

1. The previous template output with the old answers.
2. Your committed project file.
3. The incoming template output with the new answers.

Git can usually combine changes to different lines. If both sides change the same line, [resolve the conflict](./conflicts.md) or leave the project alone. You can also [set an ownership rule](./ownership.md) when you know how future changes should work.

```sh
afterborn explain service.conf
afterborn plan --source app --data service_name=orders --save ../name.json
afterborn diff --plan ../name.json
```

The second command assumes that `app` has a `service_name` question. With multiple selected sources, use `--data app.service_name=orders`. A changed answer can also affect files from [dependent sources](./layers.md#share-an-answer).

## Cancel before you apply

Leave the checkout as it is. A plan alone doesn't start a Git operation. You can discard your private plan file when you're done with the review. If you already started a conflict, use the [recovery steps](./conflicts.md#recover-after-an-interruption).
