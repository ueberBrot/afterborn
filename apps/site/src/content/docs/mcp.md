---
title: MCP server
description: Look up the tools and permissions of the Afterborn MCP server.
sidebar:
  label: MCP server
---

To connect Claude Code, Codex or another agent, see [coding agents](./agents.mdx). This page lists the tools and permissions.

```sh
afterborn mcp --allow-remote
```

The server works on one project and talks to the agent through standard input and output. It opens no network port.

## Tools

| Tool | What the agent gets | Arguments |
| --- | --- | --- |
| `status` | Local changes and unfinished updates | |
| `list` | Templates and their versions | |
| `outdated` | New template versions | `sources` |
| `plan` | Files that would change, and conflicts | `sources` |
| `diff` | The changed lines | `sources`, `upstream` |
| `explain` | The template and the rule for a file | `path` |
| `check` | Proof that the recorded state is complete | |
| `propose` | Text and a patch for a pull request | `sources` |
| `apply_plan` | One commit with the update. You get this tool only with the permission below. | `planId` |

`sources` is a list of template IDs, for example `["app"]`. Leave it out to use all templates. Set `upstream` to `true` to see the change in the template itself.

The agent can also read the offline guide as MCP resources, for example `afterborn://guide/agents`. Results use the same [JSON format](./formats.md) as the CLI.

## Permissions

| Option | What it allows |
| --- | --- |
| `--root DIR` | Use this project. The default is the current folder. |
| `--allow-remote` | Fetch new versions of the templates in your project. Without it, the server uses the local cache and warns that newer versions can exist. |
| `--allow-source DIR` | Read this local template folder. You can repeat it. |
| `--allow-apply` | Commit a plan that the agent made in this session. |

An agent cannot change these options. You set them when you start the server.

## Apply an update

With `--allow-apply`, the agent calls `plan` and passes the `planId` of the result to `apply_plan`. Each plan works once. The server refuses a plan in these cases:

- Your project changed after the plan.
- The update has a conflict. Run `afterborn update --allow-conflicts` in a terminal.
- The template has a rewritten history, a moved tag or an older version. Review it with `afterborn plan --save`.
- A [template task](./tasks.md) must run first.

Your Git hooks do not run for this commit, because the update itself can change them.

## Approve one saved plan

For more control, review a saved plan and start the server with that file. Use this in place of `--allow-apply`.

```sh
afterborn plan --save ../review.json
afterborn mcp --approve-plan ../review.json
```

The tool `apply_plan` then accepts only the `planId` from this file. If the update has conflicts, also add `--allow-conflicts`.

To let the agent finish or cancel a conflict, use `--approve-continue OPERATION_ID` or `--approve-abort OPERATION_ID`. You find the ID with `afterborn status`. Each session allows one of these actions.

The server never runs [template tasks](./tasks.md).
