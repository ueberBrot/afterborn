---
title: Import an existing template
description: Check which Copier, Cookiecutter and Cruft features Afterborn understands and adopt an existing project without running Python.
sidebar:
  label: Copier, Cookiecutter and Cruft
---

Inspect a source before you choose a renderer.

```sh
afterborn template inspect ./starter --agent
```

Look at `result.compatibility.requirements`. Afterborn reads supported files directly in Blood. You don't need Python, Jinja, Copier or Cookiecutter to run it.

## Supported features

| Source | What carries over |
| --- | --- |
| Plain Git or directory | Literal file contents. Use `--renderer plain` to keep template syntax intact. |
| Native template | `afterborn.template.toml`, typed questions, paths, `.ab` files, conditional rules and test cases. |
| Project recipe | Local replacements, path renames and file selection against an unchanged source. |
| Copier | Simple YAML questions, string and Boolean defaults, integers, string choices, literal subdirectory, standard exclusions and one template suffix. The default suffix is `.jinja`. |
| Cookiecutter | String and Boolean defaults, string choices and a single variable-named project directory. Quote numbers such as `"3000"`. Its contents land directly in your destination. |
| Cruft | The recorded Cookiecutter context and commit, directory, checkout and literal skip entries. |

Copier and Cookiecutter support scalar substitutions and `trim`, `upper` and `lower` for ASCII inputs. In file bodies you can use Boolean blocks with `else` and `not`.

Quote numeric IDs in Copier YAML. For example, `account: "00123"` keeps the leading zeros. Afterborn rejects unquoted integers outside the supported range of −9,007,199,254,740,991 to 9,007,199,254,740,991.

## Try the syntax

A Copier file such as `README.md.jinja` can contain these lines.

```text
# {{ name|upper }}
{% if metrics %}Metrics are enabled.{% else %}Metrics are off.{% endif %}
```

For a Copier YAML or JSON question with a literal list of strings, a body can use `{% for item in names %}{{ item }}{% endfor %}`. For Cookiecutter, prefix variables with `cookiecutter.`, for example `{{ cookiecutter.name }}`. Use literal paths in `_copy_without_render`.

```sh
afterborn init ./starter orders --renderer copier --ref v1.2.0 --dry-run
afterborn init ./service orders --renderer cookiecutter --defaults --dry-run
```

Choose the exact tag or branch for the source. Afterborn doesn't infer the order of Python package versions.

## Import an existing project

Start on a clean, committed branch. Supply the original Git source and one committed metadata file. Choose the command for your project.

```sh
afterborn adopt ../starter --metadata .copier-answers.yml --dry-run
afterborn adopt ../service --metadata .cruft.json --dry-run
```

For a custom Copier answers filename, give its project-relative path, for example `--metadata environments/primary.yaml`. This also works when the template uses the default name. Check the recorded origin, commit and public answers. A relative origin resolves from the project root. If it disagrees with the supplied source, inspect the original revision before trying `adopt --base` with verified answers.

Repeat the chosen command with `--yes` instead of `--dry-run`. The original metadata stays in place. Cruft's imported skip list stays fixed. Use one updater for each set of files from this point on. [Preview a change](./updates.md) before accepting a new release.

## When inspection stops

Hooks, custom extensions, includes, whitespace trimming, macros and template symlinks are outside the supported import syntax. When `result.compatibility.native` is `false`, check the file and feature in `requirements`. For example, `nested/README.md.jinja (Jinja filter)` points to an unsupported filter in that file. Trying to generate the project returns `UNSUPPORTED_TEMPLATE`. Port the expressions to a [native template](./templates.md) or start with literal files and a recipe.

To leave an imported source, [detach it](./layers.md#stop-following-a-source). If you return to another updater, its original metadata still describes the old baseline. Verify that baseline and the intervening changes first.
