---
title: Connect an existing project
description: Connect a project that you already have to its template, then get later updates.
sidebar:
  label: Existing project
---

You need the version of the template that your project came from. Afterborn uses it to find out which changes are yours.

If your project has a Copier answers file or a `.cruft.json` file, [import it](./compatibility.md#import-an-existing-project) instead.

## Connect it

Commit your work, then preview the connection. Here the project started from tag `v1.0.0` and follows `main` from now on.

```sh
afterborn adopt ../starter --base v1.0.0 --ref refs/heads/main --dry-run
```

The preview lists the template files that you changed or deleted. If almost every file is in the list, try a different version. If the template has questions, add your original answers with `--data KEY=VALUE`.

```sh
afterborn adopt ../starter --base v1.0.0 --ref refs/heads/main
afterborn plan
```

`adopt` adds `afterborn.toml` and `afterborn.lock` and leaves your other files as they are. You can now [update the project](./updates.md).

## Connect it without Git history

If you only have a copy of the original files, use that folder. Do not use your edited project.

```sh
afterborn adopt --snapshot ../original
```

To supply an update later, replace the contents of that folder with the newer files.
