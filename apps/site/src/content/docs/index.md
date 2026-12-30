---
title: Update your first project
description: Start from a local Git repository, change a file, then bring in a template update without losing your edit.
sidebar:
  label: First project
---

A template gives you a starting point. A month later, it might have a fix you want. Afterborn compares your project with the old and new templates. You can review the result before you change any files.

This example uses two local Git repositories. You need [Afterborn](./install.md) on your path and a Git identity for commits. Start in a new, empty directory.

## Make a starter

Create a service with a five-second timeout. Leave a few lines between the settings so Git can merge changes to each one.

```sh
git init -q -b main starter
cat > starter/service.conf <<'EOF'
name=example
host=localhost
port=8080
retries=2
timeout=5
EOF
git -C starter add service.conf
git -C starter commit -qm "Start the service"
```

## Create your own project

Look at the file list first. The second command creates `orders` with its own Git history. The starter keeps its original commits.

```sh
afterborn init ./starter ./orders --dry-run
afterborn init ./starter ./orders --yes
cd orders
afterborn list
```

Afterborn names the first source `app`. The file `afterborn.toml` describes what to follow. The file `afterborn.lock` records the accepted source revision. Keep both files in Git.

## Change the same file in both repositories

Give the project a name. Set a longer timeout in the starter.

```sh
sed 's/name=example/name=orders/' service.conf > renamed
mv renamed service.conf
git commit -qm "Name the service" -- service.conf

sed 's/timeout=5/timeout=10/' ../starter/service.conf > ../starter/edited
mv ../starter/edited ../starter/service.conf
git -C ../starter commit -qm "Extend the timeout" -- service.conf
```

## Review the result

A plan describes the proposed update. Save it outside your checkout. Use a new filename for each review.

```sh
afterborn plan --save ../timeout.json
afterborn diff --plan ../timeout.json
git status --short
```

The diff changes the timeout. Your working tree stays clean. The plan belongs to this checkout and [expires seven days after the last save of its ID](./updates.md#when-a-review-expires).

## Apply the plan

```sh
afterborn update --plan ../timeout.json
afterborn check --frozen
cat service.conf
```

The new commit has your service name and the starter's longer timeout.

```ini
name=orders
host=localhost
port=8080
retries=2
timeout=10
```

If both edits touch the same line, Afterborn reports a conflict. [Try a conflict and resolve it](./conflicts.md) with the same two repositories. If a command fails, read its [exit code and recovery steps](./diagnostics.md).
