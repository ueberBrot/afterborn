# Afterborn

Your project has a history. Its template does too.

Afterborn starts a project from a Git repository. When the repository changes later, it merges the update into your project and keeps your own edits.

## Install

```sh
npm install -g @ueberbrot/afterborn
```

You need Git and Node 22.14 or later. Afterborn works on macOS 15 or later with Apple silicon and on Linux with glibc 2.34 or later. Without Node, use the [install script](https://github.com/ueberBrot/afterborn#install).

## Use it

```sh
afterborn init gh:team/starter orders
cd orders
```

When the template changes, look at the update and apply it.

```sh
afterborn plan
afterborn diff
afterborn update
```

If you and the template changed the same line, `plan` reports a conflict and your files stay as they are. You choose the result in Git.

## Connect your coding agent

Run one of these commands in your project.

```sh
claude mcp add afterborn -- afterborn mcp --allow-remote
codex mcp add afterborn -- afterborn mcp --allow-remote
```

Your agent can then find and explain updates. It cannot change your project.

`afterborn upgrade` gets the newest version and `afterborn uninstall` removes it. [Read the guides](https://github.com/ueberBrot/afterborn#learn-more).
