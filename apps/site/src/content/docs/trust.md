---
title: Privacy and security
description: See what Afterborn runs, what it sends and where it stores your data.
sidebar:
  label: Privacy and security
---

## What runs

Afterborn copies and merges files. It does not run code from a template unless you [approve a script](./tasks.md). Your Git installation can still run its own hooks and credential helpers.

Some projects keep their Git hooks in the project, for example in `.husky` or `.githooks`. A template update can change these files, and Git then runs the new version. Afterborn warns you in the plan when this occurs. Read the changed hooks before you continue. If an agent applies the update with `--allow-apply`, no hooks run for that commit.

Read the preview before you build a new project. A template can contain a build script or an install step that your other tools run.

## What it sends

Afterborn has no telemetry. It connects only to these servers:

- The Git servers of your templates
- The host that you [search](./discovery.md)
- GitHub or your package manager when you run `afterborn upgrade`

With `--offline`, it does not connect at all. The demo on this website runs in your browser and sends nothing.

## What it stores

`afterborn.toml` and `afterborn.lock` contain template addresses and answers. Do not put passwords or tokens in them. Saved plans can contain parts of your files, so keep them out of public CI logs.

## Report a security issue

Use [private vulnerability reporting on GitHub](https://github.com/ueberBrot/afterborn/security/advisories/new). Leave out passwords and private repository details.
