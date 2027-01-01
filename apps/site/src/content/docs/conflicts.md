---
title: Resolve a conflict
description: Resolve a template conflict with your own Git tools, or cancel the update.
sidebar:
  label: Resolve a conflict
---

A conflict occurs when you and the template change the same line. This example continues in the `orders` folder from [your first project](./index.md).

## Preview a conflict

Your project uses `name=orders`. Change the same line in the template.

```sh
sed 's/name=example/name=example-api/' ../starter/service.conf > ../starter/edited
mv ../starter/edited ../starter/service.conf
git -C ../starter commit -qam "Name the API"
afterborn plan || test "$?" -eq 4
```

The plan marks `service.conf` as a conflict. Nothing changed in your project yet.

## Start the update

`--allow-conflicts` puts both versions in your files, as `git merge` does.

```sh
afterborn update --yes --allow-conflicts || test "$?" -eq 4
git status --short
```

If you run `afterborn update` without options in a terminal, it asks if you want to start.

If you want to cancel now, run `afterborn update --abort`.

## Choose a result

Edit the file or use your merge tool. Here you keep your version and change the name.

```sh
git show :2:service.conf | sed 's/name=orders/name=orders-api/' > service.conf
git add service.conf
afterborn update --continue
cat service.conf
```

Later updates keep your choice.

```ini
name=orders-api
host=localhost
port=8080
retries=2
timeout=10
```

## Resolve a binary file

Binary files have no conflict markers. Save the version from the template next to your project and compare the two.

```bash
afterborn export logo.png --plan ../review.json --output ../incoming.png
```

After you start the update, put the file you want in place and run `git add logo.png`. To accept a deletion, run `git rm logo.png`.

## Recover an interrupted update

```bash
afterborn status
```

| Situation | Do this |
| --- | --- |
| Conflicts remain | Stage your results, then run `afterborn update --continue`. |
| Commit signing failed | Fix the signing key, then run `afterborn update --continue`. |
| Git already made the commit | Run `afterborn update --continue`. |
| You want to go back | Run `afterborn update --abort`. If you edited files, copy them first. |
| `RECOVERY_REQUIRED` after a Git hook changed a file | Run the `git diff` command from the message. If the result is correct, run `afterborn update --continue --review COMMIT` with the commit ID from the message. |

Do not reset Git or delete the Afterborn files to clear an error. You can lose your edits.
