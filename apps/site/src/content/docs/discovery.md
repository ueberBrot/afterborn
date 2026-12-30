---
title: Find a repository
description: Search a team catalog or a hosting provider and review the clone URL before you start a project.
sidebar:
  label: Catalogs and search
---

If you already have a [clone URL](./sources.md), use it directly. If you need to find one, search a local file or ask a hosting service. Search never creates a project.

## Use a local catalog

Put this in `team.toml` next to your projects.

```toml
format = 1

[aliases]
starter = "@service"
local = "./example"

[[templates]]
name = "service"
repo = "gl:team/starters"
description = "Web service"
subdir = "services/http"
ref = "refs/heads/main"
renderer = "plain"
```

```sh
afterborn registry list --registry team.toml
afterborn search service --registry team.toml --offline
afterborn init @starter orders --registry team.toml --dry-run
```

Relative paths start at the catalog directory. Use `./@starter` for a literal directory name. Set `AFTERBORN_REGISTRY` for a default catalog or use `--registry` to choose a specific file.

An entry can fix a ref or a range such as `version = "^1.0"`. It can also fix a subdirectory and renderer. An alias can't change those settings. The project records the resolved source, so later catalog edits don't repoint it.

## Search a host

These commands are independent examples. Replace the host, workspace, project and query with your own values.

| Hosting service | Example |
| --- | --- |
| GitHub | `afterborn search service --provider github --limit 10` |
| GitHub Enterprise Server | `afterborn search web --provider github --host https://ghe.example.org` |
| GitLab | `afterborn search web --provider gitlab` |
| Self-managed GitLab | `afterborn search web --provider gitlab --host https://git.example.org` |
| Gitea | `afterborn search tools --provider gitea --host https://code.example.org` |
| Forgejo | `afterborn search infra --provider forgejo --host https://forge.example.org` |
| Codeberg | `afterborn search language --provider codeberg` |
| Bitbucket Cloud | `afterborn search web --provider bitbucket --workspace team` |
| Bitbucket Data Center | `afterborn search cli --provider bitbucket-dc --host https://bb.example.org` |
| Azure DevOps | `afterborn search web --provider azure --workspace org --project tools` |

Use an HTTPS address with the service's path prefix, if any. For GitHub Enterprise, Afterborn adds `/api/v3`. Azure search filters repository names in one project.

Use `--agent` to read the result as JSON. Check `result.truncated` before assuming the list is complete. Afterborn reads up to eight pages and returns at most 100 results. Narrow the query if you need a better match.

## Search private repositories

Check the host before sending a token. Use the minimum read access for the listing. Pipe a single token from your secret manager to `--token-stdin`. Here `read-team-token` stands for your own command.

```sh
read-team-token | afterborn search service --provider gitlab \
  --host https://git.example.org --token-stdin
```

GitLab uses `PRIVATE-TOKEN`. Gitea, Forgejo and Codeberg use token authorization. The other providers use bearer tokens. For Azure DevOps, use a Microsoft Entra token.

Afterborn sends GET requests, refuses redirects and doesn't save the token. Review the clone URL before you pass it to `init`. Git handles authentication for that separate operation.

## When search fails

- `PROVIDER_TLS` means the TLS connection or certificate check failed. Check the hostname and CA. Use `--ca-file team-ca.pem` for a private CA.
- `PROVIDER_ACCESS` means the server denied the listing. Check the account and token permissions.
- `PROVIDER_NOT_FOUND` means you should check the host path, workspace, project or visibility.
- `PROVIDER_REDIRECT` means you need to verify the destination and supply its final HTTPS origin yourself.
- `PROVIDER_LIMIT` means you should wait for the provider's rate limit to reset.

Search needs a direct IPv4 connection over TLS 1.2 or 1.3. It uses Blood HTTP with OpenSSL and doesn't use an HTTP proxy. If your network requires a proxy or the API is down, use a direct Git URL with your existing Git settings.
