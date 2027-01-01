# Afterborn

Your project has a history. Its template does too.

Afterborn starts a project from a Git repository. When the repository changes later, it merges the update into your project and keeps your own edits.

## Install

```sh
curl -fsSL https://github.com/ueberBrot/afterborn/releases/latest/download/install.sh | sh
```

This works on macOS 15 or later with Apple silicon and on 64-bit Linux. You need Git. With Node, you can also run `npm install -g @ueberbrot/afterborn`. See [all install options](apps/site/src/content/docs/install.mdx).

## Start a project

Use a clone address or a local folder. The repository needs no template files.

```sh
afterborn init gh:team/starter orders
cd orders
```

You can also [connect a project that you already have](apps/site/src/content/docs/adopt.md).

## Get an update

```sh
afterborn plan
afterborn diff
afterborn update
```

`plan` and `diff` show what would change. `update` asks first, then makes one commit. If you and the template changed the same line, you [choose the result in Git](apps/site/src/content/docs/conflicts.md).

## Connect your coding agent

Run one of these commands in your project.

```sh
claude mcp add afterborn -- afterborn mcp --allow-remote
codex mcp add afterborn -- afterborn mcp --allow-remote
pi mcp add afterborn -- afterborn mcp --allow-remote
```

Your agent can then find and explain updates. It cannot change your project unless you allow it. See [Cursor, VS Code and other agents](apps/site/src/content/docs/agents.mdx).

## Learn more

| Goal | Guide |
| --- | --- |
| Try it with two small repositories | [First project](apps/site/src/content/docs/index.md) |
| Use a private repository or one folder | [Git repositories](apps/site/src/content/docs/sources.md) |
| Use several templates in one project | [Several templates](apps/site/src/content/docs/layers.md) |
| Keep a file out of updates | [File owners](apps/site/src/content/docs/ownership.md) |
| Write a template with questions | [Write a template](apps/site/src/content/docs/templates.md) |
| Move from Copier, Cookiecutter or Cruft | [Move to Afterborn](apps/site/src/content/docs/compatibility.md) |
| Get updates as pull requests | [GitHub and GitLab](apps/site/src/content/docs/ci.mdx) |
| Fix an error | [Errors and exit codes](apps/site/src/content/docs/diagnostics.md) |

`afterborn guide` shows the manual in your terminal.

## Contribute

[Build from source](apps/site/src/content/docs/install.mdx#build-from-source) and make your change. Before you open a pull request, run `bun run vp run check` and `bun run vp run test`. Report security problems [in private](SECURITY.md).
