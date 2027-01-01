---
title: Choose a Git repository
description: Use a public, private or local repository as a template. Pick a branch, a tag, a version range or one folder.
sidebar:
  label: Git repositories
---

Use the address that you already clone from. A folder on your computer also works.

```sh
afterborn init git@github.com:team/starter.git orders
afterborn init https://git.example.org/team/starter.git orders
afterborn init gh:team/starter orders
afterborn init ./starter orders
```

`gh:` and `gl:` are short for GitHub and GitLab.com.

## Pick a version

| Option | What the project follows |
| --- | --- |
| None | The default branch |
| `--ref refs/heads/stable` | A branch |
| `--ref refs/tags/v3.1.0` | One tag |
| `--version-range '^3.0.0'` | New 3.x releases |

```sh
afterborn init gh:team/starter orders --version-range '^3.0.0'
```

If a tag moves or a branch loses its history, Afterborn does not update on its own. [Save the plan](./updates.md#save-the-update-you-reviewed) and review it.

## Use one folder

```sh
afterborn init gh:team/examples orders --subdir services/http
```

The contents of `services/http` go to the top of your project.

## Private repositories

Afterborn uses your Git setup: SSH keys, the SSH agent and Git credential helpers. First, make sure that Git can read the repository without a password prompt.

```sh
git ls-remote git@git.example.org:team/starter.git HEAD
```

If this works, `afterborn init` works with the same address. For a different port or key, add the host to `~/.ssh/config`. Do not put a token in the address, because the project stores it.

If you use two accounts on one server, [separate their caches](./cache.md#separate-accounts).

## Local folders

Afterborn reads the committed files of a local Git repository. A folder without Git also works, and Afterborn copies every file in it, including hidden ones.

The project stores the relative path. If a colleague clones your project, they need the template in the same place.

## When a repository does not work

| Message | What to do |
| --- | --- |
| `SOURCE_UNAVAILABLE` | Check the local path. For one folder, use the top of the repository and `--subdir`. |
| `REMOTE_UNAVAILABLE` | Run `git ls-remote ADDRESS HEAD` with the same account. |
| `UNKNOWN_REF` | Check the name of the branch or tag. |
| `AMBIGUOUS_REF` | Write `refs/heads/NAME` or `refs/tags/NAME`. |
| `OFFLINE_MISS` | Run the command once with a network connection. |

Afterborn accepts SSH and HTTPS. It ignores `core.sshCommand`. If a Git `insteadOf` rule changes HTTPS to SSH, use the SSH address.
