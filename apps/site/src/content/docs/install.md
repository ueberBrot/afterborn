---
title: Install and verify
description: Build the Afterborn binary, confirm Git support and run the offline guide.
---
Afterborn runs on Apple silicon with macOS 15 or later and on ARM64 or x86-64-v3 Linux with glibc 2.34 or later. Use the [installation options](../../../../../README.md#build-from-source) for this version.

## Build from source

Start in an Afterborn checkout. Install [Blood](https://blood-lang.org/) 0.0.28, Node 26.15.1 and Bun 1.5.0. The build also uses Git, Clang 16 or later, Perl, Make and tar. On Linux, install the LLD linker and binutils.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run vp run setup
bun run vp run build
./afterborn doctor
```

Setup downloads the pinned OpenSSL source, verifies its checksum and builds the TLS libraries. The executable includes those libraries. The native CLI needs Git at runtime. You can run it without Node, Bun, Blood or curl.

To use this build in other directories, add the checkout to your path for the current terminal.

```sh
export PATH="$PWD:$PATH"
afterborn version
afterborn guide
```

## Verify a native archive

If you have an archive and its matching `SHA256SUMS.txt`, you can install from disk. Use the installer from the same version. Put both downloads in `./downloads` next to `install.sh`.

| System | Archive |
| --- | --- |
| macOS on Apple silicon | `afterborn-macos-arm64.tar.gz` |
| Linux ARM64 | `afterborn-linux-arm64.tar.gz` |
| Linux x86-64-v3 | `afterborn-linux-x86_64.tar.gz` |

Read the script before running it. With `--from` it needs no downloader.

```sh
sh install.sh --from ./downloads --bin-dir "$HOME/.local/bin"
"$HOME/.local/bin/afterborn" --version
```

The script compares the archive with its SHA-256 entry using `sha256sum` or `shasum`. It stops on a mismatch. Make sure the checksum list comes from a trusted release. Add the destination directory to your path.

For a published version, get `install.sh` from the matching Git tag. The online installer can use either wget or curl.

## Use a published npm package

With Node 22.14 or newer and Git installed, use npm to put `afterborn` on your path. Leave optional dependencies enabled. npm selects the native binary for your machine.

```sh
npm install -g @ueberbrot/afterborn
afterborn doctor
afterborn guide
```

To keep the CLI in a single project, use a local install instead.

```sh
npm install @ueberbrot/afterborn
export AFTERBORN_CLI="$PWD/node_modules/.bin/afterborn"
"$AFTERBORN_CLI" doctor
```

If you use Bun without Node, run the launcher through Bun explicitly.

```sh
bun add @ueberbrot/afterborn
export AFTERBORN_CLI="$PWD/node_modules/.bin/afterborn"
bun "$AFTERBORN_CLI" doctor
```

The two local examples save the launcher's full path for this terminal. In the examples below and throughout the guides, replace `afterborn` with `"$AFTERBORN_CLI"` for npm or `bun "$AFTERBORN_CLI"` for Bun. This works even after you change directories.

## Confirm Git support

```sh
git --version
afterborn doctor --agent
```

Look for `"status":"ok"`. The check runs in a temporary repository. It tests the Git operations that Afterborn uses for updates, including `--attr-source`, `merge-tree --merge-base`, `check-attr --source`, `cat-file --batch-command` and `fast-import`.

If `doctor` reports `GIT_UNAVAILABLE`, check which Git your terminal can run. If it reports `GIT_UNSUPPORTED`, update Git and run `doctor` again.

## Check your Git identity

Before you create a project, change to the parent directory where you want it to live. Use a directory outside any Git checkout. A name or email set in the starter's local Git config won't carry over.

```sh
command -v git
git -c user.useConfigOnly=true var GIT_AUTHOR_IDENT
git -c user.useConfigOnly=true var GIT_COMMITTER_IDENT
```

Check both results and keep them private. For `GIT_IDENTITY`, set an explicit author and committer for the new project. You can set `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` and `GIT_COMMITTER_EMAIL` just for the session. For an existing project, run the checks inside its repository.

[Create your first project](./index.md).
