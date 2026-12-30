---
title: Choose a Git source
description: Start from a local directory, a tag, a private SSH repository or a subtree on a self-hosted Git server.
sidebar:
  label: Local and private Git
---

Use the same clone URL you would give Git. If you already know the URL, you can skip [repository search](./discovery.md). You don't need an account with a separate template service.

## Private repositories

First confirm that Git can read the repository without asking for a password. Use the SSH alias or HTTPS URL you intend to put in your project.

```sh
git ls-remote git@work:team/starter.git HEAD
afterborn init git@work:team/starter.git orders --dry-run
```

For SSH, `work` can name a server in `~/.ssh/config`. For example, a forge on port 2222 could use this entry.

```text
Host work
  HostName git.example.org
  User git
  Port 2222
```

Check the server's host key with its administrator before accepting it. Make your key available through your SSH agent. You can also specify the port directly.

```sh
afterborn init ssh://git@git.example.org:2222/team/starter.git orders --dry-run
```

Afterborn runs SSH in batch mode with host key checks enabled. Put connection settings in `~/.ssh/config`. Fetches use Afterborn's SSH command, so `core.sshCommand` and `GIT_SSH_COMMAND` won't override it.

For HTTPS, use a Git credential helper that works without a prompt. Afterborn passes only selected environment variables to Git. A helper that depends on a custom shell variable may work in your terminal and fail here. Keep usernames, passwords and access tokens out of the URL. The project records the source address.

```sh
git ls-remote https://git.example.org/team/starter.git HEAD
afterborn init https://git.example.org/team/starter.git orders --dry-run
```

Afterborn accepts SSH and HTTPS for remotes. For a local copy, use a path or an absolute URL such as `file:///work/starter`. Afterborn refuses remote file addresses such as `file://host/starter`, plain HTTP, `git://` and Git helper commands. If you have two accounts on one host, [separate their caches](./cache.md#separate-accounts).

## Pick a revision

With no selector, Afterborn records the branch that `HEAD` points to on first use. A detached `HEAD` gives you a fixed commit. Choose one of these alternatives for a different policy.

```sh
afterborn init ./starter orders --ref refs/heads/stable --dry-run
afterborn init ./starter orders --ref refs/tags/v3.1.0 --dry-run
afterborn init ./starter orders --version-range '^3.0.0' --dry-run
```

A branch follows later commits. A tag selects a specific release. The range in the last example follows compatible 3.x releases. You can also give `--ref` a full commit ID. Use the full ref name when a tag and a branch share a name.

A moved tag, a downgrade or a change to a different line of history requires [a saved plan and explicit review](./updates.md). In JSON, `moved_tag` means the same tag now points to a different commit.

`rewritten_history` means Git couldn't establish that either revision descends from the other. A shallow clone can lack the commits needed to tell. Fetch the missing history in the source repository and make a fresh plan.

Even with complete history, two intact tags can follow different branches. For example, v3.1.1 on a maintenance branch might include a hotfix that v3.2.0 on the main branch lacks. Check the upstream diff for that fix.

## Take one directory

Run from the parent of the project you want to create. Use the repository root as the source and `--subdir` for the directory inside it.

```sh
afterborn init ./upstream orders \
  --subdir examples/service --renderer plain --dry-run
```

The contents of `examples/service` will land at the root of `orders`. Plain mode keeps expressions such as `{{ name }}` literal. If the preview looks right, run it again with `--yes` in place of `--dry-run`.

For GitHub and GitLab.com, `gh:team/starter` and `gl:team/tools/starter` expand to HTTPS URLs. Use a full clone URL for a self-hosted server. Another option is a [team catalog](./discovery.md#use-a-local-catalog).

## Work locally

A local Git source can be a working repository or a bare one. Afterborn reads committed files. Commit any starter edits you want to include. The generated project gets its own history.

A plain directory works too. Afterborn takes a snapshot of its files, including hidden files. Inspect the directory for private files first. Keep it outside the project and keep a copy of the original snapshot.

```sh
afterborn init ./clean-snapshot orders --dry-run
```

Local paths are relative to the new project in `afterborn.toml`. If a teammate clones your project, they need the local sources in the same relative locations.

## When a source fails

| Diagnostic | First check |
| --- | --- |
| `SOURCE_UNAVAILABLE` | Check the path from the project. For a subtree, point at the repository root and set `--subdir`. |
| `REMOTE_UNAVAILABLE` | Run `git ls-remote URL HEAD` with the same account. Check the host key, TLS trust or Git helper. |
| `UNKNOWN_REF` | Run `git ls-remote URL` or `git -C starter show-ref`. Check the spelling and full ref name. |
| `AMBIGUOUS_REF` | Choose `refs/heads/NAME` or `refs/tags/NAME`. |
| `OFFLINE_MISS` | [Fetch the source once](./cache.md) with the same Git identity. |

If `git ls-remote` works but Afterborn can't fetch, check the effective URL with `git ls-remote --get-url URL`. Afterborn allows only the protocol you selected. If an `insteadOf` rule rewrites HTTPS to SSH, pass the SSH address directly, for example `git@work:team/starter.git`.

If a server denies access, Afterborn stops. It won't quietly substitute an older cached copy.
