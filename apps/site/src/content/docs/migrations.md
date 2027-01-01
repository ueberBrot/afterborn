---
title: Rename questions and files
description: Rename a question or move a file in your template without breaking existing projects.
sidebar:
  label: Rename and move
---

If you rename a question or move a file, add a migration. Projects then keep their answers and their edits.

## Add a migration

Here version 2 renames the question `project` to `service` and moves a file. Add this to `afterborn.template.toml`.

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

`version` is the version of your template. If you use Git tags such as `v2.0.0`, you can leave it out. `at` is the version that made the change. Use the new names in your template files.

Keep old migrations in later releases. A project can skip versions, and Afterborn then runs all steps in order.

Do not use an old filename again. Afterborn moves a new `service.conf` to `config/service.conf` as well.

## Test the migration

In a project that uses the old version, preview the update.

```sh
afterborn plan
afterborn diff
```

## Fix common problems

| Message | What to do |
| --- | --- |
| `AMBIGUOUS_MOVE` | Several files look alike. Move one file in each release. |
| `CONFLICT_PARENT` | A file became a folder and has a conflict. Commit the removal of the old file, then plan again. |
| `MIGRATION_BASE` | The project has no known version. Follow the next section. |

## Recover an unversioned project

Afterborn needs to know where to start. First update the project to the last template version before the migration. This version must have a `version` and no migrations. For example, use 1.9.0 if the migration starts at 2.0.0.

- For a Git template, set `ref = "refs/tags/v1.9.0"` in `afterborn.toml` in place of the old `ref` or `version`.
- For a local folder, put the 1.9.0 files in that folder.
- For a recipe, put the 1.9.0 recipe in the project.

Commit the change.

### Review both steps

Update to the old version.

```sh
afterborn plan --source app --save ../bridge.json
afterborn diff --plan ../bridge.json
afterborn update --plan ../bridge.json
```

Then restore the original `ref`, folder or recipe, and commit. Update again to run the migration.

```sh
afterborn plan --source app --save ../upgrade.json
afterborn diff --plan ../upgrade.json
afterborn update --plan ../upgrade.json
afterborn check --frozen
```
