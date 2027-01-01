---
title: Find a template
description: Search GitHub, GitLab and other hosts, or share a list of templates with your team.
sidebar:
  label: Search and team lists
---

```sh
afterborn search service --provider github
```

The results show the address for `afterborn init`.

## Search a host

| Host | Options |
| --- | --- |
| GitHub | `--provider github` |
| GitHub Enterprise | `--provider github --host https://ghe.example.org` |
| GitLab | `--provider gitlab` |
| Your GitLab server | `--provider gitlab --host https://git.example.org` |
| Gitea | `--provider gitea --host https://code.example.org` |
| Forgejo | `--provider forgejo --host https://forge.example.org` |
| Codeberg | `--provider codeberg` |
| Bitbucket Cloud | `--provider bitbucket --workspace team` |
| Bitbucket Data Center | `--provider bitbucket-dc --host https://bb.example.org` |
| Azure DevOps | `--provider azure --workspace org --project tools` |

A search returns 100 results at most.

## Search private repositories

Send a read-only token through standard input. Afterborn does not save it. Replace `read-team-token` with the command of your password manager.

```sh
read-team-token | afterborn search service --provider gitlab \
  --host https://git.example.org --token-stdin
```

## Share a list with your team

Save the templates in a file, for example `team.toml`.

```toml
format = 1

[aliases]
starter = "@service"

[[templates]]
name = "service"
repo = "gl:team/starters"
description = "Web service"
subdir = "services/http"
ref = "refs/heads/main"
```

Then use a short name.

```sh
afterborn registry list --registry team.toml
afterborn init @starter orders --registry team.toml
```

To make it the default, set `AFTERBORN_REGISTRY` to the path of the file.

## When a search fails

| Message | What to do |
| --- | --- |
| `PROVIDER_ACCESS` | Check the token and its permissions. |
| `PROVIDER_NOT_FOUND` | Check the host, the workspace and the project. |
| `PROVIDER_TLS` | Check the certificate. For a private authority, use `--ca-file FILE`. |
| `PROVIDER_REDIRECT` | Use the final HTTPS address of the host. |
| `PROVIDER_LIMIT` | Wait until the host resets its rate limit. |

Search does not support an HTTP proxy. If you are behind one, use the repository address with `init`.
