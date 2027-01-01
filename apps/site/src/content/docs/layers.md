---
title: Use several templates
description: Add a second template to a project, update each one separately, or remove one.
sidebar:
  label: Several templates
---

A project can use more than one template. For example, one team supplies the service and another supplies the CI job. Afterborn calls each one a source and gives it an ID.

## Add a template

```sh
afterborn add ../pipeline --as ci
afterborn list
```

If your project already has one of the files, add `--adopt-existing PATH` to keep your version. If two templates supply the same file, change the folder with `--dest` or [choose an owner](./ownership.md).

## Update one template

```sh
afterborn plan --source ci
afterborn update --source ci
```

The other templates stay at their version. To update all of them, leave out `--source`.

## Example manifest

`afterborn.toml` lists the templates. [Download this example](../../../../../examples/afterborn.toml).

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

A second template can reuse an answer from the first. Here `app_name` in the new template gets the value of `service_name` in `app`.

```sh
afterborn add ../checks --as checks \
  --depends-on app --bind app_name=app.service_name
```

If you change the answer in `app` later, Afterborn updates both.

## Remove a template

```sh
afterborn remove ci
```

Your files stay in the project. To also delete the files that only this template owns and that you did not change, add `--prune`.
