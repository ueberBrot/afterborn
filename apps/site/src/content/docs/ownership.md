---
title: Choose who owns a file
description: Protect a local file, merge separate settings in JSON, TOML and YAML, or share named blocks and lists.
sidebar:
  label: File ownership
---

Use `afterborn explain PATH` to see which source manages a file. The default three-way merge suits most text files. Give a path a rule when you need a different result.

## Protect local settings

Save the following as `owners.toml` beside a starter. The starter provides an initial local settings file. Later releases leave it alone, even if you delete it.

```toml
[[owners]]
source = "app"
path = "settings.local.toml"
strategy = "create-only"
```

```sh
afterborn init ./starter orders --owners ./owners.toml --dry-run
afterborn init ./starter orders --owners ./owners.toml --yes
cd orders
afterborn explain settings.local.toml
```

You can pass a file of `[[owners]]` tables to `init`, `adopt` or `add`. The project keeps the rules in `afterborn.toml`. Paths are exact, relative to the project root.

## Choose a strategy

| Strategy | What happens |
| --- | --- |
| `three-way` | Git compares the old template, the project and the new template. |
| `create-only` | Supply a file once. Respect later edits and deletions. |
| `preserve` | Leave the project's current contents alone. |
| `replace` | Accept incoming changes when the project hasn't edited the file. Stop when local edits need a decision. |
| `manual` | Ask for an explicit choice on each incoming change. |
| `deep-merge` | Update named keys in a JSON, TOML or YAML file. |
| `managed-block` | Update only the region between a pair of literal lines. |
| `append-unique` | Add distinct nonempty lines and track which sources still need them. |

When you switch a missing file to `create-only`, Afterborn checks the project history. It supplies a file you previously skipped and leaves a deleted file alone. If a shallow clone lacks the history to tell the difference, run `git fetch --unshallow` in the project and try again.

Preparation tasks follow the same ownership rules as template files. If one source drops a path and another wants to write there, give the new source a different destination or detach the previous owner first. To share a file, both sources must contribute to it under a shared strategy before either drops the path.

## Share a file by key

Give each source separate keys. For example, the app owns the server port and CI owns the Node version. A project team can change `server.host` independently.

```toml
[[owners]]
source = "app"
path = "settings.json"
strategy = "deep-merge"
keys = ["server.port"]

[[owners]]
source = "ci"
path = "settings.json"
strategy = "deep-merge"
keys = ["ci.node"]
```

For separate sources, supply the `app` table when you create the project and the `ci` table when you add CI. Avoid overlapping keys. An owner of `server` would also own `server.port`.

Dotted names select object members. A list counts as one value. JSON keeps surrounding whitespace. TOML uses explicit assignments. YAML supports block maps with simple keys, one-line scalars and inline lists. Duplicate keys, anchors, aliases and ambiguous layouts stop the plan. Keep structured files within 2 MiB.

## Mark a section

```toml
[[owners]]
source = "app"
path = "settings.conf"
strategy = "managed-block"
start = "# service"
end = "# /service"
```

Put each marker on its own line. Use it once. Keep the regions separate. The project can edit the rest of the file. If a marker disappears or occurs twice, fix the boundary and plan again.

For a line list, use `append-unique`. A line stays while any source requests it. Afterborn removes a line only when it can identify its own unique addition.

## Review a choice

Suppose `README.md` has a `manual` policy and the template changed it. Both sides also changed the same two keys in `settings.json` under the `deep-merge` rules above. Keep your README and take the incoming values for the two keys.

```sh
afterborn plan --keep-local README.md \
  --take-upstream settings.json --save ../choices.json
afterborn diff --plan ../choices.json
afterborn diff --upstream --plan ../choices.json
afterborn update --plan ../choices.json
```

For structured conflicts the choice affects only contested owned values. Other settings survive. For a manual file during `init` or `add`, pass the choice directly to that command. For ordinary Git conflicts, [resolve the file in Git](./conflicts.md).
