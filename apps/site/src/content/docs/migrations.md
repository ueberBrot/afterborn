---
title: Rename questions and files
description: Carry accepted answers and paths across template versions while preserving local edits.
sidebar:
  label: Version migrations
---

Suppose version 1 calls a service `project`. In version 2 you want the question to be `service`. Tell Afterborn how to reuse the value so each team doesn't have to answer again.

## Declare a version

Give the template a semantic version in `afterborn.template.toml` or use a semantic Git tag. Include a migration for each change. In this example version 2 also moves a configuration file.

```toml
format = 1
version = "2.0.0"

[questions.service]
type = "string"

[[migrations]]
id = "service-name"
at = "2.0.0"
kind = "rename-answer"
from = "project"
to = "service"

[[migrations]]
id = "service-config"
at = "2.0.0"
kind = "rename-path"
from = "service.conf"
to = "config/service.conf"
```

Use the new question and final rendered path in the new template. Paths in the migration are relative to the source's destination. Afterborn accounts for the old path before it merges project edits.

The old name stays reserved. On a fresh install or a later update, a new file that renders to `service.conf` will still move to `config/service.conf`. If both files render, their paths collide. Use a different name such as `service.example.conf` for a new example.

## Review the move

In a project that follows the new release, inspect the steps and preview the result.

```sh
afterborn template inspect ../starter
afterborn plan --save ../move.json
afterborn diff --plan ../move.json
afterborn update --plan ../move.json
```

If you need to change the answer at the same time, use the new name in the plan, for example `--data service=payments`. A new project starts with the final questions and files.

## When Git pairs the wrong files

`AMBIGUOUS_MOVE` means a rename could send an edit to the wrong path or change a file you chose to keep or replace. Afterborn leaves your project alone. Check the history of both paths with `git log -- old new`. If several files look alike, ask the maintainer to move one per release and update through those releases in order.

Suppose `old` and `new` originally had different contents. You edited `old` and deleted `new`. The template now moves `old` to `new`. If both files have [manual ownership](./ownership.md), you can keep your edited `old` and restore the upstream `new` in one plan.

```sh
afterborn plan --keep-local old --take-upstream new --save ../restore.json
afterborn diff --plan ../restore.json
afterborn update --plan ../restore.json
```

If `new` has the same content and file mode as before, omit `--take-upstream new`. Afterborn keeps your deletion. To bring the file back, restore it from Git history and commit it.

## When a file becomes a directory

A template can replace a file named `config` with a directory containing `config/service.toml`. If Git can merge the change cleanly, apply it as usual. If the new child has a conflict, Git may be unable to restore the original file on abort. Afterborn stops before writing and reports `CONFLICT_PARENT`.

Review the original file with `git log -p -- config`. Keep any content you need and commit the file's removal separately. You can also update through an intermediate release that removes the file first. Run `afterborn plan` again to review the conflict.

## Keep earlier steps

An update runs steps after the accepted version through the target version, oldest first. Steps for the same version run in declaration order. Keep previously published steps unchanged in later releases.

## Recover an unversioned project

`MIGRATION_BASE` means Afterborn can't tell which steps to run. Keep the existing project and lock. First accept a version that has the original questions and paths, a declared version and no migrations. Ask the template maintainer for a copy if you need one.

Suppose the last version before the rename declares `version = "1.9.0"` and the migration starts at `2.0.0`. Start with the source that defines the migration.

### Git template

Save your original selector. In the project's `afterborn.toml`, set the `app` source to `ref = "refs/tags/v1.9.0"`. If you follow a version range, replace the `version` setting with that `ref`. Commit the change.

### Directory template

Keep a separate copy of the newer directory. Put the complete 1.9.0 snapshot at the source path in `afterborn.toml`. It should include the old files and a versioned `afterborn.template.toml`. Leave the Git selector unset.

### Project recipe

Use the recipe path in `afterborn.toml`, for example `recipes/service.toml`. Save the new recipe, then commit the versioned 1.9.0 recipe in the project. Changing the upstream tag alone leaves the project recipe in place. If the recipe needs an older source tree, select that tree too.

### Review both steps

With 1.9.0 in place, run these commands from the project. Inspect the diff before updating.

```sh
afterborn plan --source app --save ../bridge.json
afterborn diff --plan ../bridge.json
afterborn update --plan ../bridge.json
```

Restore the original selector, the newer directory or the new recipe. Commit any changes to `afterborn.toml` and the recipe. Review and apply the migration.

```sh
afterborn plan --source app --save ../upgrade.json
afterborn diff --plan ../upgrade.json
afterborn update --plan ../upgrade.json
afterborn check --frozen
```

The project now uses the new question and path. Check `git show --stat HEAD` before sharing the update. Afterborn won't reverse a migration on downgrade.
