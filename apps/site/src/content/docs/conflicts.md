---
title: Resolve a Git conflict
description: Reproduce a conflicting update, inspect the three versions in Git and keep your chosen name through the next change.
sidebar:
  label: Conflicts and recovery
---

Use the two repositories from [your first project](./index.md). Start inside `orders` on a clean branch. Your project uses `name=orders`. The starter still has `name=example`.

## Change the same line

Rename the starter's service. Now both sides have changed the name since the last update.

```sh
sed 's/name=example/name=example-api/' ../starter/service.conf > ../starter/edited
mv ../starter/edited ../starter/service.conf
git -C ../starter commit -qm "Name the API" -- service.conf
afterborn plan --save ../rename.json || test "$?" -eq 4
git status --short
```

The plan lists `service.conf` as a conflict. Exit code 4 here means `would_conflict`. Git still has a clean index. You can stop here and leave the project alone.

## Open the conflict

The next command puts the competing versions in your Git index. Only use `--allow-conflicts` if you want to start resolving them now.

```sh
afterborn update --plan ../rename.json --allow-conflicts || test "$?" -eq 4
afterborn status
git ls-files -u
git show :1:service.conf
git show :2:service.conf
git show :3:service.conf
```

This time the status is `pending_conflict`. Git stores three copies of the file.

| Index stage | Where it came from | First line |
| --- | --- | --- |
| 1 | Last accepted template | `name=example` |
| 2 | Your project | `name=orders` |
| 3 | Incoming template | `name=example-api` |

If you want to cancel an untouched conflict, run `afterborn update --abort` now. Save a copy of any edits before you abort. Run the same update again to reopen the conflict.

## Choose a name

You can edit the file in your merge tool. Here, start from the project copy and choose `orders-api`. Stage just the file you resolved.

```sh
git show :2:service.conf | sed 's/name=orders/name=orders-api/' > service.conf
git add -- service.conf
git diff --cached -- service.conf
afterborn update --continue
git log -1 --oneline
```

Afterborn makes a commit and records the template's version as the new baseline. Your chosen name belongs to your project. Leave `afterborn.lock` alone.

## Try one more update

Change a different line in the starter.

```sh
sed 's/retries=2/retries=3/' ../starter/service.conf > ../starter/edited
mv ../starter/edited ../starter/service.conf
git -C ../starter commit -qm "Retry three times" -- service.conf
afterborn plan --save ../retries.json
afterborn diff --plan ../retries.json
afterborn update --plan ../retries.json
cat service.conf
```

The file keeps the name you chose and takes the new retry count.

```ini
name=orders-api
host=localhost
port=8080
retries=3
timeout=10
```

## Binary files and deletions

Some conflicts have no markers. For a binary file, export the template's version to a new path before you start the update.

```bash
afterborn export logo.png --plan ../assets.json --output ../incoming.png
```

Compare it with the project file. After you open the conflict, put your chosen bytes in `logo.png` and run `git add -- logo.png`. To accept a deletion, use `git rm -- logo.png`. Check `git ls-files -u` for unresolved paths before you continue.

## Recover after an interruption

Run `afterborn status`, `git status` and `git log -1`. During an update, the index or working lock may already contain the proposed revision. Read the last committed lock with `git show HEAD:afterborn.lock`.

- If Git still has conflicts, finish staging the intended results and run `afterborn update --continue`.
- If signing failed, fix the signer and run `afterborn update --continue`. To cancel an untouched update, run `afterborn update --abort`.
- If Git already made the intended commit, inspect `git log --first-parent` on the original branch. With a clean checkout, run `afterborn update --continue`. Afterborn verifies the update commit and keeps later commits. The lock at the branch tip must still match the update.
- If you already cancelled the Git operation and restored the original clean state, use `afterborn update --abort` to finish recovery.

If Afterborn reports a different branch, unexpected files or an uncertain write, preserve the checkout and read the [diagnostic](./diagnostics.md). Avoid resetting Git or removing its recovery files. The same steps are available offline in `afterborn guide recovery`.

## When a hook formats your resolution

A Git hook can format a staged file before Git commits it. If the commit differs from your resolution, Afterborn stops with `RECOVERY_REQUIRED`.

Run the `git diff` command in the error. If you accept the changes, replace `COMMIT` with the full commit ID in that error. If you made more commits since then, the ID will differ from `HEAD`.

```bash
afterborn update --continue --review COMMIT
```

If you amend the commit, review the new diff and use the new ID. You can accept changes only to files you resolved in the CLI. Afterborn still requires the exact approved content for MCP resolutions and updates without conflicts.
