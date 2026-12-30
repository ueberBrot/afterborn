---
title: Connect an existing project
description: Recover the original template and answers, keep the files you changed, and start following future releases.
sidebar:
  label: Adopt a project
---

Find the exact commit, release tag or clean directory you started from. This lets Afterborn tell which edits are yours. If your project has a Copier answers file or `.cruft.json`, see [import an existing project](./compatibility.md#import-an-existing-project).

## Start from a known tag

Work on a clean, committed branch in your existing project. In this example, the original version was `v1.0.0`. Future updates should follow the starter's `main` branch.

```sh
git status --short --branch
git -C ../starter show --stat v1.0.0
afterborn adopt ../starter --base v1.0.0 --ref refs/heads/main --dry-run
```

`--base` identifies the version you started with. Use `--ref` or `--version-range` to tell Afterborn what to follow next. If you know the original commit ID, you can use that as the base.

For a template with questions, include the original public answers with `--data KEY=VALUE` or `--data-file FILE`. Choose `--defaults` only if the defaults at that revision were what you used. Repeat these options when you apply.

## Check the differences

The preview lists edits and deletions to files from the original template. Afterborn keeps unrelated project files without listing them. If almost every file looks different, check the revision, answers, subdirectory and renderer before accepting.

```sh
afterborn adopt ../starter --base v1.0.0 --ref refs/heads/main --yes
git show --stat HEAD
afterborn plan
```

Adoption adds the manifest, the lock and any project recipe. It leaves your project files in place. You can now [review the first update](./updates.md).

## Start from a clean directory

For an old export without Git history, keep a copy of the original starter outside the project.

```sh
afterborn adopt --snapshot ../pristine --dry-run
afterborn adopt --snapshot ../pristine --yes
```

This directory becomes the source. Replacing its contents with a newer snapshot supplies an update. Keep recoverable copies of both versions. Don't use your edited project as the original snapshot.

If you can't establish the baseline, preserve the current project. Generate a separate candidate from a known release and compare the files before you decide how to proceed.
