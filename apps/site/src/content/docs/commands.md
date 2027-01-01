---
title: Command reference
description: Look up every Afterborn command and option.
tableOfContents:
  maxHeadingLevel: 2
---
Run `afterborn help COMMAND` to see the same text in your terminal.

## Global options

| Option | Purpose |
| --- | --- |
| `--json` | Return a single JSON result without prompts or styling |
| `--agent` | Use the same JSON protocol for a coding agent |
| `--quiet` | Suppress human output on success |
| `--non-interactive` | Never ask for input |
| `--color auto\|always\|never` | Choose when to style human output |
| `--no-color` | Disable terminal styling |

## init

Create a project with its own Git history.

```text
afterborn init SOURCE [DEST]
```

| Option | Purpose |
| --- | --- |
| `--registry FILE` | Use the specified local catalog |
| `--review ID` | Require the matching reviewed preview ID |
| `--show PATH` | Show one generated text file with --dry-run |
| `--keep-local PATH` | Keep the project version. In structured merges this chooses local values for contested owned keys. (repeatable) |
| `--take-upstream PATH` | Take the upstream version. In structured merges this chooses upstream values for contested owned keys. (repeatable) |
| `--owners FILE` | Read ownership and merge policies from TOML |
| `--as ID` | Name this source in the project |
| `--subdir PATH` | Read only this directory in the source |
| `--dest PATH` | Set a destination relative to the project root |
| `--ref REF` | Select a Git branch, tag or commit |
| `--version-range RANGE` | Track releases within a SemVer range |
| `--renderer RENDERER` | Choose the source renderer |
| `--recipe FILE` | Apply this project-owned recipe to the source |
| `--data KEY=VALUE` | Set a nonsecret input or qualified source input (repeatable) |
| `--data-file FILE` | Read typed inputs from JSON or TOML |
| `--defaults` | Use available defaults without prompting |
| `--ask` | Review inputs interactively in a terminal |
| `--dry-run` | Preview effects without applying changes |
| `--yes` | Confirm this command without an interactive prompt |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn init ./starter ./orders --dry-run
afterborn init ./starter ./orders --yes
```

## adopt

Connect an existing project at a known revision.

```text
afterborn adopt SOURCE --base REV
```

| Option | Purpose |
| --- | --- |
| `--registry FILE` | Use the specified local catalog |
| `--review ID` | Require the matching reviewed preview ID |
| `--owners FILE` | Read ownership and merge policies from TOML |
| `--metadata FILE` | Read committed Copier or Cruft metadata |
| `--base REF` | Identify the revision originally used for this project |
| `--snapshot PATH` | Adopt a pristine directory as the baseline |
| `--as ID` | Name this source in the project |
| `--subdir PATH` | Read only this directory in the source |
| `--dest PATH` | Set a destination relative to the project root |
| `--ref REF` | Select a Git branch, tag or commit |
| `--version-range RANGE` | Track releases within a SemVer range |
| `--renderer RENDERER` | Choose the source renderer |
| `--recipe FILE` | Apply this project-owned recipe to the source |
| `--data KEY=VALUE` | Set a nonsecret input or qualified source input (repeatable) |
| `--data-file FILE` | Read typed inputs from JSON or TOML |
| `--defaults` | Use available defaults without prompting |
| `--dry-run` | Preview effects without applying changes |
| `--yes` | Confirm this command without an interactive prompt |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn adopt ../starter --base v1.0.0 --dry-run
afterborn adopt ../starter --metadata .copier-answers.yml --dry-run
afterborn adopt --snapshot ../pristine --dry-run
```

## add

Add a source with its own update policy.

```text
afterborn add SOURCE --as ID
```

| Option | Purpose |
| --- | --- |
| `--registry FILE` | Use the specified local catalog |
| `--review ID` | Require the matching reviewed preview ID |
| `--keep-local PATH` | Keep the project version. In structured merges this chooses local values for contested owned keys. (repeatable) |
| `--take-upstream PATH` | Take the upstream version. In structured merges this chooses upstream values for contested owned keys. (repeatable) |
| `--owners FILE` | Read ownership and merge policies from TOML |
| `--as ID` | Name this source in the project |
| `--depends-on ID` | Resolve this source before the new layer (repeatable) |
| `--bind KEY=SOURCE.ANSWER` | Read an answer from another source (repeatable) |
| `--adopt-existing PATH` | Accept an existing project path for this layer (repeatable) |
| `--subdir PATH` | Read only this directory in the source |
| `--dest PATH` | Set a destination relative to the project root |
| `--ref REF` | Select a Git branch, tag or commit |
| `--version-range RANGE` | Track releases within a SemVer range |
| `--renderer RENDERER` | Choose the source renderer |
| `--recipe FILE` | Apply this project-owned recipe to the source |
| `--data KEY=VALUE` | Set a nonsecret input or qualified source input (repeatable) |
| `--data-file FILE` | Read typed inputs from JSON or TOML |
| `--defaults` | Use available defaults without prompting |
| `--ask` | Review inputs interactively in a terminal |
| `--dry-run` | Preview effects without applying changes |
| `--yes` | Confirm this command without an interactive prompt |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn add ../ci --as ci --dry-run
```

## remove

Detach a source and keep its files by default.

```text
afterborn remove ID
```

| Option | Purpose |
| --- | --- |
| `--prune` | Remove unchanged files owned only by this source |
| `--dry-run` | Preview effects without applying changes |
| `--yes` | Confirm this command without an interactive prompt |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn remove ci --dry-run
```

## list

List sources and their accepted revisions.

```text
afterborn list
```

```sh
afterborn list --json
```

## explain

Show who owns a file and what changed locally.

```text
afterborn explain PATH
```

```sh
afterborn explain README.md
```

## status

Check pending work and recovery options.

```text
afterborn status
```

```sh
afterborn status --agent
```

## outdated

Find newer source revisions.

```text
afterborn outdated
```

| Option | Purpose |
| --- | --- |
| `--source ID` | Select this source by its project ID (repeatable) |
| `--fail-on-update` | Exit with status 3 when a revision is available |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn outdated --fail-on-update --agent
```

## plan

Preview changes and conflicts.

```text
afterborn plan
```

| Option | Purpose |
| --- | --- |
| `--keep-local PATH` | Keep the project version. In structured merges this chooses local values for contested owned keys. (repeatable) |
| `--take-upstream PATH` | Take the upstream version. In structured merges this chooses upstream values for contested owned keys. (repeatable) |
| `--source ID` | Select this source by its project ID (repeatable) |
| `--save FILE` | Save the review outside this checkout |
| `--all` | Select all sources |
| `--offline` | Use local sources and cached revisions only |
| `--data KEY=VALUE` | Set a nonsecret input or qualified source input (repeatable) |
| `--data-file FILE` | Read typed inputs from JSON or TOML |
| `--defaults` | Use available defaults without prompting |
| `--ask` | Review inputs interactively in a terminal |

```sh
afterborn plan --source app --save ../review.json
afterborn plan --offline --agent
```

## diff

Show the project patch or the upstream changes.

```text
afterborn diff
```

| Option | Purpose |
| --- | --- |
| `--source ID` | Select this source by its project ID (repeatable) |
| `--upstream` | Compare the two pristine template versions |
| `--plan FILE` | Use the exact revisions in a saved plan |
| `--offline` | Use local sources and cached revisions only |
| `--data KEY=VALUE` | Set a nonsecret input or qualified source input (repeatable) |
| `--data-file FILE` | Read typed inputs from JSON or TOML |
| `--defaults` | Use available defaults without prompting |
| `--ask` | Review inputs interactively in a terminal |

```sh
afterborn diff --plan ../review.json
afterborn diff --upstream --plan ../review.json
```

## update

Apply a reviewed plan or resolve an update.

```text
afterborn update
```

| Option | Purpose |
| --- | --- |
| `--source ID` | Select this source by its project ID (repeatable) |
| `--all` | Select all sources |
| `--plan FILE` | Use the exact revisions in a saved plan |
| `--review ID` | Require this plan ID or, with --continue, accept this changed commit ID |
| `--yes` | Confirm this command without an interactive prompt |
| `--dry-run` | Preview effects without applying changes |
| `--allow-conflicts` | Allow Git to leave conflicts for manual resolution |
| `--offline` | Use local sources and cached revisions only |
| `--continue` | Finish the staged resolution |
| `--abort` | Cancel an untouched pending update |
| `--data KEY=VALUE` | Set a nonsecret input or qualified source input (repeatable) |
| `--data-file FILE` | Read typed inputs from JSON or TOML |
| `--defaults` | Use available defaults without prompting |
| `--ask` | Review inputs interactively in a terminal |

```sh
afterborn update --dry-run
afterborn update --plan ../review.json
afterborn update --continue
afterborn update --abort
```

## check

Verify the accepted project baseline.

```text
afterborn check
```

| Option | Purpose |
| --- | --- |
| `--frozen` | Verify the accepted state without network access |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn check --frozen
```

## propose

Put an update on a local branch for review.

```text
afterborn propose
```

| Option | Purpose |
| --- | --- |
| `--source ID` | Select this source by its project ID (repeatable) |
| `--all` | Select all sources |
| `--save FILE` | Save the review outside this checkout |
| `--plan FILE` | Use the exact revisions in a saved plan |
| `--review ID` | Require the matching reviewed preview ID |
| `--dry-run` | Preview effects without applying changes |
| `--yes` | Confirm this command without an interactive prompt |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn propose --yes
afterborn propose --dry-run --save ../review.json
afterborn propose --plan ../review.json --yes
```

## export

Save one upstream file outside the project.

```text
afterborn export PATH --plan FILE --output FILE
```

| Option | Purpose |
| --- | --- |
| `--plan FILE` | Use the exact revisions in a saved plan |
| `--output FILE` | Write a new file outside the project |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn export README.md --plan ../review.json --output ../incoming.md
```

## search

Find repositories or catalog entries.

```text
afterborn search QUERY
```

| Option | Purpose |
| --- | --- |
| `--registry FILE` | Use the specified local catalog |
| `--offline` | Use local sources and cached revisions only |
| `--provider NAME` | Search a provider API instead of a local catalog |
| `--host HTTPS_URL` | Use this HTTPS API origin, including any service prefix |
| `--project NAME` | Select the Azure DevOps project |
| `--workspace NAME` | Choose a Bitbucket workspace or Azure organization |
| `--limit COUNT` | Return up to 1–100 matches, default 25 |
| `--ca-file FILE` | Trust this CA for provider discovery |
| `--token-stdin` | Read the provider token from a pipe |

```sh
afterborn search starter --provider github
afterborn search app --registry team.toml
```

## registry

Show entries in a local catalog.

```text
afterborn registry list
```

| Option | Purpose |
| --- | --- |
| `--registry FILE` | Use the specified local catalog |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn registry list --registry team.toml
```

## cache

Inspect storage and prune obsolete Git copies.

```text
afterborn cache <info|prune>
```

| Option | Purpose |
| --- | --- |
| `--dry-run` | Preview effects without applying changes |
| `--yes` | Confirm this command without an interactive prompt |

```sh
afterborn cache info
afterborn cache prune --dry-run
```

## template

Inspect a template or run its declared cases.

```text
afterborn template <inspect|test> SOURCE
```

| Option | Purpose |
| --- | --- |
| `--registry FILE` | Use the specified local catalog |
| `--subdir PATH` | Read only this directory in the source |
| `--ref REF` | Select a Git branch, tag or commit |
| `--version-range RANGE` | Track releases within a SemVer range |
| `--renderer RENDERER` | Choose the source renderer |
| `--recipe FILE` | Apply this project-owned recipe to the source |
| `--offline` | Use local sources and cached revisions only |

```sh
afterborn template inspect ./starter
afterborn template test ./starter
```

## task

Review or run an approved template task.

```text
afterborn task <prepare|restore|run|status|acknowledge>
```

| Option | Purpose |
| --- | --- |
| `--registry FILE` | Use the specified local catalog |
| `--approve ID` | Authorize the exact operation shown by a preview |
| `--plan FILE` | Use the exact revisions in a saved plan |
| `--source ID` | Select this source by its project ID |
| `--output FILE` | Write a new file outside the project |
| `--dry-run` | Preview effects without applying changes |
| `--offline` | Use local sources and cached revisions only |
| `--as ID` | Name this source in the project |
| `--subdir PATH` | Read only this directory in the source |
| `--dest PATH` | Set a destination relative to the project root |
| `--ref REF` | Select a Git branch, tag or commit |
| `--version-range RANGE` | Track releases within a SemVer range |
| `--renderer RENDERER` | Choose the source renderer |
| `--recipe FILE` | Apply this project-owned recipe to the source |
| `--data KEY=VALUE` | Set a nonsecret input or qualified source input (repeatable) |
| `--data-file FILE` | Read typed inputs from JSON or TOML |
| `--defaults` | Use available defaults without prompting |
| `--base REF` | Identify the revision originally used for this project |
| `--snapshot PATH` | Adopt a pristine directory as the baseline |
| `--depends-on ID` | Resolve this source before the new layer (repeatable) |
| `--bind KEY=SOURCE.ANSWER` | Read an answer from another source (repeatable) |
| `--owners FILE` | Read ownership and merge policies from TOML |
| `--keep-local PATH` | Keep the project version. In structured merges this chooses local values for contested owned keys. (repeatable) |
| `--take-upstream PATH` | Take the upstream version. In structured merges this chooses upstream values for contested owned keys. (repeatable) |
| `--adopt-existing PATH` | Accept an existing project path for this layer (repeatable) |

```sh
afterborn task status
afterborn task restore --dry-run
```

## mcp

Start the workspace MCP server over stdio.

```text
afterborn mcp [--root DIR]
```

| Option | Purpose |
| --- | --- |
| `--root DIR` | Bind this session to a single project |
| `--allow-source DIR` | Permit this exact local source directory (repeatable) |
| `--allow-remote` | Permit network reads of accepted sources in this session |
| `--allow-apply` | Let the agent commit a plan that it made in this session |
| `--approve-plan FILE` | Grant access to one host-reviewed plan file |
| `--allow-conflicts` | Allow Git to leave conflicts for manual resolution |
| `--approve-continue OPERATION` | Grant this session the staged resolution |
| `--approve-abort OPERATION` | Grant this session one pending abort |

```sh
afterborn mcp --root ./orders --allow-source ./starter
afterborn mcp --allow-remote --allow-apply
```

## guide

Read or search the offline manual.

```text
afterborn guide [TOPIC]
```

```sh
afterborn guide list
afterborn guide search private
afterborn guide agents --agent
```

## doctor

Check Git and system capabilities.

```text
afterborn doctor
```

```sh
afterborn doctor --agent
```

## upgrade

Upgrade the Afterborn CLI using its original installer.

```text
afterborn upgrade
```

| Option | Purpose |
| --- | --- |
| `--check` | Compare the native CLI with the latest stable release without installing it |
| `--dry-run` | Preview effects without applying changes |
| `--yes` | Confirm this command without an interactive prompt |
| `--version X.Y.Z` | Select an exact native release, including an earlier version |
| `--from DIR` | Read the native archive and SHA256SUMS.txt from a trusted local directory |

```sh
afterborn upgrade --dry-run
afterborn upgrade
afterborn upgrade --from ./downloads --yes
```

## uninstall

Remove the CLI and keep projects and caches.

```text
afterborn uninstall
```

| Option | Purpose |
| --- | --- |
| `--dry-run` | Preview effects without applying changes |
| `--yes` | Confirm this command without an interactive prompt |

```sh
afterborn uninstall --dry-run
afterborn uninstall
```

## version

Print the installed version.

```text
afterborn version
```

```sh
afterborn version --json
```

## help

See examples and option descriptions.

```text
afterborn help [COMMAND]
```

| Option | Purpose |
| --- | --- |
| `--all` | Show every command and option |

```sh
afterborn help update
afterborn --help-all --agent
```
