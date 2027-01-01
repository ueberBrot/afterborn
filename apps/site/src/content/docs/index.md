---
title: Create your first project
description: Start a project from a Git repository, change it, then bring in a template update and keep your change.
sidebar:
  label: First project
---

You will make a small template, start a project from it, and update that project. [Install Afterborn](./install.mdx) first, then open an empty folder.

## Make a template

Any Git repository can be a template. This one has a single file.

```sh
git init -q -b main starter
cat > starter/service.conf <<'EOT'
name=example
host=localhost
port=8080
retries=2
timeout=5
EOT
git -C starter add service.conf
git -C starter commit -qm "Start the service"
```

If Git asks who you are, set `git config --global user.name` and `git config --global user.email`. Then run the commit again.

## Start your project

```sh
afterborn init ./starter ./orders --yes
cd orders
```

`orders` is a new Git repository with your file and two more. `afterborn.toml` names the template, and `afterborn.lock` records the version that you use. To see the files before you create the project, use `--dry-run` instead of `--yes`.

## Change both sides

Rename the service in your project. Then change the timeout in the template.

```sh
sed 's/name=example/name=orders/' service.conf > renamed
mv renamed service.conf
git commit -qam "Name the service"

sed 's/timeout=5/timeout=10/' ../starter/service.conf > ../starter/edited
mv ../starter/edited ../starter/service.conf
git -C ../starter commit -qam "Extend the timeout"
```

## Get the update

Look first. These commands change nothing.

```sh
afterborn plan
afterborn diff
```

Then apply the update.

```sh
afterborn update --yes
cat service.conf
```

You keep your name and get the new timeout.

```ini
name=orders
host=localhost
port=8080
retries=2
timeout=10
```

Next, [resolve a conflict](./conflicts.md) in the same project, or [connect your coding agent](./agents.mdx).
