---
title: Update one source at a time
description: Combine a service and a CI pipeline, review one revision, and detach a source while keeping your files.
sidebar:
  label: Multiple sources
---

A source is a repository or directory that supplies some of your project files. You might want a service from one team and a build job from another. Afterborn records a separate revision for each source.

## Add a pipeline

Suppose your project has a source called `app`. You have a sibling Git repository called `pipeline` with a `.gitlab-ci.yml` file. Start at the root of the project on a clean branch.

```sh
afterborn add ../pipeline --as ci --dry-run
afterborn add ../pipeline --as ci --yes
afterborn list
afterborn explain .gitlab-ci.yml
```

The new source owns the job. If the file already exists, inspect it before adding the source. Include `--adopt-existing .gitlab-ci.yml` in both commands to enrol that exact file and keep its current contents.

If another source already owns the file, choose a different destination with `--dest PATH` or declare [shared ownership](./ownership.md). To keep the service starter from supplying its own CI file, [use a recipe](./templates.md#adapt-a-repository-with-a-recipe).

## Preview one source

The pipeline now gives the job ten minutes instead of five. The service also has a new release. Preview the pipeline alone.

```sh
afterborn plan --source ci --save ../pipeline.json
afterborn diff --plan ../pipeline.json
afterborn update --plan ../pipeline.json
git diff --name-only HEAD^ HEAD
```

Git lists two changed files.

```text
.gitlab-ci.yml
afterborn.lock
```

The `app` revision stays fixed. To move both sources, repeat `--source` or omit it to select all sources. A saved plan already contains the selection.

## Example manifest

[Download this two-source manifest](../../../../../examples/afterborn.toml). The service follows compatible 3.x tags in a subdirectory. The CI job follows `main`. Each accepted update records the exact commits in `afterborn.lock`.

```toml
format = 1

[[sources]]
id = "app"
repo = "../upstream"
subdir = "examples/service"
dest = "."
renderer = "recipe"
version = "^3.0.0"
recipe = "recipes/service.toml"

[[sources]]
id = "ci"
repo = "../pipeline"
subdir = "."
dest = "."
renderer = "plain"
ref = "refs/heads/main"
```

## Share an answer

A CI template could ask for `app_name` when the service already has a `service_name`. When adding that template, declare its dependency and bind the answers.

```sh
afterborn add ../ci-template --as checks \
  --depends-on app --bind app_name=app.service_name --dry-run
```

If you add this source, change the name on `app`. Afterborn renders `checks` again at its existing revision with the new answer. Select both sources to move both revisions.

```sh
afterborn plan --source app --data app.service_name=invoices
```

A source can't depend on itself. Remove dependents before the sources they use.

## Stop following a source

```sh
afterborn remove ci --dry-run
afterborn remove ci --yes
```

This leaves the files in your project. To remove unchanged files that only `ci` owns, preview the operation with `--prune`. Shared files, manual files and your edits stay in place.

```sh
afterborn remove ci --prune --dry-run
afterborn remove ci --prune --yes
```

Removing a file from the template inventory can leave part of the file in your project. Suppose `ci` manages only the `node` key in `tooling.json`. The preview shows `remove from inventory, modify file` when another key will remain. In JSON, `kind: "delete"` describes the inventory change. Check the file after the update with `git diff HEAD^ HEAD -- tooling.json`.
