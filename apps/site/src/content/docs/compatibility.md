---
title: Move from Copier, Cookiecutter or Cruft
description: Use an existing template with Afterborn and connect the projects that you made from it.
sidebar:
  label: Copier, Cookiecutter, Cruft
---

First, check your template. The command lists each file and feature that Afterborn cannot read.

```sh
afterborn template inspect ./starter
```

If the list is empty, use the template as it is. You do not need Python.

```sh
afterborn init ./starter orders --renderer copier
afterborn init ./starter orders --renderer cookiecutter
```

## Import an existing project

Commit your work first. Then connect the project with the file that the other tool made.

```sh
afterborn adopt ../starter --metadata .copier-answers.yml
afterborn adopt ../starter --metadata .cruft.json
```

Afterborn reads the template version and your answers from this file. The file stays in your project. From now on, use only Afterborn to [update the project](./updates.md).

## What works

| Tool | Supported |
| --- | --- |
| Copier | Text, yes or no, whole number and choice questions. Default values, one template suffix, one template folder and the standard exclusions. |
| Cookiecutter | Text, yes or no and choice questions. One project folder with a variable name, and `_copy_without_render`. |
| Cruft | The template address, version, folder, answers and skip list. |

In both formats, you can use variables, `if` and `else`, and the filters `trim`, `upper` and `lower`. Copier templates can also use a simple `for` loop over a list. Put quotes around IDs such as `"00123"` to keep the zeros.

## What does not work

Afterborn does not support hooks, custom Jinja extensions, macros, includes, whitespace control or symbolic links in templates. If you need one of these, keep the original tool or [write an Afterborn template](./templates.md).
