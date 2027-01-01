---
title: Write a template
description: Ask questions, fill in names, leave out optional files and test the result. Or adapt a repository that you do not control.
sidebar:
  label: Write a template
---

Any repository works as a template without changes. Add an `afterborn.template.toml` file when you want to ask questions or change files for each project.

This example has three files.

```text
starter/
  afterborn.template.toml
  service.conf.ab
  metrics/
    status
```

## Ask questions

Save this as `starter/afterborn.template.toml`.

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

`include` leaves out the `metrics` folder when the answer is no.

## Fill in the answers

Save this as `starter/service.conf.ab`. Afterborn fills in files that end in `.ab` and removes the ending. It copies all other files as they are.

```text
name={{ name }}
tags={% for tag in tags %}{{ tag }},{% endfor %}
```

Put any text in `starter/metrics/status`.

You can also use answers in file and folder names, for example `src/{{ name|slug }}/entry.ab`. The filters are `upper`, `lower`, `trim`, `slug`, `kebab` and `snake`. For optional text, use `{% if metrics %}on{% else %}off{% endif %}`.

## Test it

Each `[[tests]]` entry gives answers and the files or the error that you expect.

```sh
afterborn template inspect ./starter
afterborn template test ./starter
afterborn init ./starter orders --data name=orders --data metrics=false --dry-run
```

If the template is a Git repository, commit your changes before you use it.

## Question types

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

To ask a question only in some cases, add `when = "metrics"`. A default can use an earlier answer, for example `"{{ name|upper }}"`.

## Give answers

In a terminal, `afterborn init ./starter orders --ask` asks each question. For scripts, use `--data` or a file.

```json
{"name":"orders","metrics":true,"tags":["web","payments"]}
```

```sh
afterborn init ./starter orders --data-file answers.json --dry-run
```

`--data` wins over the file. To pass a number as text, add quotes inside: `--data 'v="3.11"'`.

Do not use answers for passwords or tokens. The project stores them.

## Adapt a repository with a recipe

A recipe changes a repository that you do not control. Save it as `service.toml` in your own folder.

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

This recipe leaves out some files, puts your service name in place of `example-service`, and makes the metrics optional.

```sh
afterborn init ./upstream orders --subdir examples/service \
  --recipe service.toml --version-range '^3.0.0' \
  --data service_name=orders --dry-run
```

The project keeps a copy in `recipes/service.toml`. If you rename a question later, [add a migration](./migrations.md).
