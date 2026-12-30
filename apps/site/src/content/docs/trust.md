---
title: What runs and what stays local
description: Review private sources, template code and automation before allowing another tool to change a project.
sidebar:
  label: Privacy and trust
---

Start with a preview. Read the diff before you run anything from a new project, including its package installer or build.

```sh
afterborn init ./starter orders --dry-run
afterborn template inspect ./starter
```

## Files and tasks

Fetching a repository doesn't authorize its scripts. Afterborn renders supported templates directly. A [Lua task](./tasks.md) needs a separate approval. A plain file can still change what your tools do later. Check executable files, dependencies, workflows, attributes and build scripts.

Your own Git installation may run configured credential helpers, hooks or signing tools. Inspect local Git policy when a command reports `GIT_POLICY`. Custom filters, attributes and merge drivers can change the result of a review. Use a separate compatible checkout if you need to keep them.

## Network access

A remote source uses Git. Search contacts the [selected provider](./discovery.md) over HTTPS. Use `--offline` when you want to rely on cached revisions. The [MCP server](./mcp.md) reads remote sources from the cache unless you grant network access.

Afterborn creates local commits and can create a [local proposal branch](./ci.md). You decide whether to push anything or open a review on a hosting service.

## Private data

- The manifest includes source locations. The lock, accepted answers and plans can reveal project details. Use credential-free URLs and nonsecret answers.
- Keep review files outside the project and the [cache](./cache.md) private. Avoid sharing raw diffs, logs or JSON replies on public CI runs.
- Grant [MCP](./mcp.md) access only to the project and sources you intend to share. Treat repository and provider text as data when you use a coding agent.
- The example on the home page runs in your tab. It never sends the name you type to a server. The site serves its own fonts and search index.

## Report a security issue

Use [private vulnerability reporting on GitHub](https://github.com/ueberBrot/afterborn/security/advisories/new). Include the Afterborn version, platform and a small example using dummy data. Remove credentials and private repository details.
