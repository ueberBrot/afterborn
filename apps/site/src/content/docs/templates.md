---
title: Write a template or a recipe
description: Ask for typed answers, render file names and contents, test the result, or adapt a repository you don't control.
sidebar:
  label: Write and test a template
---

This starter asks for a service name and lets the team choose whether to include metrics. Create these three files in a new `starter` directory. If it's a Git repository, commit them before you test.

```text
starter/
  afterborn.template.toml
  service.conf.ab
  metrics/
    status
```

## Ask for answers

Save this as `starter/afterborn.template.toml`. The service name must start with a lowercase letter and contain 2 to 48 characters.

```toml
format = 1
name = "Service"

[questions.name]
type = "string"
description = "Service name"
pattern = "^[a-z][a-z0-9-]{1,47}$"

[questions.metrics]
type = "boolean"
default = true

[questions.tags]
type = "list"
default = ["http", "jobs"]

[[include]]
paths = ["metrics/**"]
when = "metrics"

[[tests]]
name = "service without metrics"
data = { name = "orders", metrics = false }
expect = { "service.conf" = "name=orders\ntags=http,jobs,\n" }
absent = ["metrics/status"]

[[tests]]
name = "service needs a name"
error = "MISSING_ANSWER"
```

## Write the files

Save these two lines in `starter/service.conf.ab`. Keep the final newline. Afterborn renders the text and drops the `.ab` suffix.

```text
name={{ name }}
tags={% for tag in tags %}{{ tag }},{% endfor %}
```

Put the word `ready` in `starter/metrics/status`. A file without `.ab` keeps its contents. The include rule omits the whole metrics directory when `metrics` is false.

For names, try `src/{{ name|slug }}/entry.ab`. For blocks of text, use `{% if metrics %}enabled{% else %}disabled{% endif %}`. You can read nested values with `{{ owner.name }}`. Filters include `upper`, `lower`, `trim`, `slug`, `kebab` and `snake`.

## Run the cases

From the parent of `starter`, inspect the inputs, run the cases and make a preview.

```sh
afterborn template inspect ./starter
afterborn template test ./starter
afterborn init ./starter orders --data name=orders --data metrics=false --dry-run
```

The first case checks the rendered bytes and a missing path. The second expects a specific diagnostic. Add cases before you change a question or filename. When you're ready to ask for values in a terminal, use `afterborn init ./starter orders --ask`.

## Choose the value type

| Type | Example |
| --- | --- |
| `string` | `pattern = "^[a-z]+$"` |
| `boolean` | `default = true` |
| `integer` | `min = 1024` and `max = 65535` |
| `number` | `default = 1.25` |
| `choice` | `choices = ["small", "large"]` |
| `multi-choice` | `choices = ["json", "csv"]` and `default = ["json"]` |
| `list` | `default = ["http", "jobs"]` |
| `object` | `default = { name = "Team" }` |

A default such as `"{{ name|upper }}"` can use an earlier answer. To ask whether metrics should be public, add a boolean question named `public` after `metrics`. Set `when = "metrics"` and `default = false` to keep metrics private unless the user opts in.

If `metrics` is false, Afterborn skips `public`. A later question with `when = "public"` then fails with `HIDDEN_ANSWER`. To include files only for public metrics, keep the `metrics/**` rule above and add a second `[[include]]` rule for the same paths with `when = "public"`. Afterborn stops at the first false condition.

If the choices for `v` are `["3.11", "3.12"]`, use `--data 'v="3.11"'` in a POSIX shell. The inner quotes tell Afterborn to read a string. Without them, `--data v=3.11` supplies a number. In a JSON data file, use `{"v":"3.11"}`.

Use `--data-file` for JSON or TOML values. For example, put this in `answers.json`.

```json
{"name":"orders","metrics":true,"tags":["web","payments"]}
```

```sh
afterborn init ./starter orders --data-file answers.json --dry-run
```

A command-line value wins over a data file. Next come project overrides, previously accepted answers and template defaults. The lock and plan can include public answers. Keep passwords and tokens out of them. Secret questions can't supply rendered file contents, paths or saved answers.

## Adapt a repository with a recipe

You can still rename paths and change names if the upstream team never adds an Afterborn template. Save this separate file as `service.toml`.

```toml
format = 1
exclude = ["docs/internal/**", ".env", ".gitlab-ci.yml"]

[questions.service_name]
pattern = "^[a-z][a-z0-9-]{1,47}$"

[questions.include_metrics]
type = "boolean"
default = true

[[replace]]
paths = ["service.conf"]
literal = "example-service"
value = "{{ service_name }}"

[[rename]]
from = "src/example-service"
to = "src/{{ service_name }}"

[[include]]
paths = ["metrics/**"]
when = "include_metrics"
```

The recipe omits internal files, rewrites a literal service name and renames its source directory. The metrics switch controls a subtree. Choose an upstream repository with a compatible 3.x tag, such as `v3.0.0`. That tag should include `service.conf` and `src/example-service` under `examples/service`.

```sh
afterborn init ./upstream orders --subdir examples/service \
  --recipe service.toml --version-range '^3.0.0' \
  --data service_name=orders --dry-run
```

When you accept, the project keeps a copy in `recipes/service.toml`. Upstream keeps its original files. You can [add a separate CI source](./layers.md) to supply the pipeline.

If you rename a question after publishing a template, [migrate its saved answers](./migrations.md).
