---
title: Choose who owns a file
description: Keep a file out of updates, or share one file between your project and a template.
sidebar:
  label: File owners
---

By default, Afterborn merges template changes into your files. Set an owner when a file needs a different rule.

## Keep your own version

Add a rule to `afterborn.toml`, commit it and run `afterborn update`. With this rule, the template supplies the file once and never changes it again.

```toml
[[owners]]
source = "app"
path = "settings.local.toml"
strategy = "create-only"
```

To use rules from the start, put them in a file and pass it with `--owners FILE` to `init`, `adopt` or `add`.

## Choose a rule

| Strategy | What happens |
| --- | --- |
| `three-way` | Merge the template changes with yours. This is the default. |
| `create-only` | Supply the file once. Respect your edits and deletions. |
| `preserve` | Never change the file. |
| `replace` | Take the new version if you did not edit the file. Otherwise, ask. |
| `manual` | Ask for each change. |
| `deep-merge` | Update only the listed keys in a JSON, TOML or YAML file. |
| `managed-block` | Update only the text between two marker lines. |
| `append-unique` | Add missing lines, for example in `.gitignore`. |

## Share a file by key

Here the `app` template owns the port and the `ci` template owns the Node version. You own all other keys.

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

Do not list overlapping keys. An owner of `server` also owns `server.port`. A list counts as one value. YAML files cannot use anchors or aliases.

## Share a block of lines

```toml
[[owners]]
source = "app"
path = "settings.conf"
strategy = "managed-block"
start = "# service"
end = "# /service"
```

Put each marker on its own line and use it once.

## Decide for one update

If a rule asks you to decide, name the file in the plan.

```sh
afterborn plan --keep-local README.md --take-upstream settings.json --save ../review.json
afterborn update --plan ../review.json
```

For a shared JSON, TOML or YAML file, the choice applies only to the keys in conflict.
