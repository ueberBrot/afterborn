# Afterborn

Create a project from a Git repository and bring in template changes later. Preview each update, keep local edits and resolve conflicts with Git.

## Install the CLI

Use Node 22.14 or newer and Git. Leave optional dependencies enabled so npm can install the native binary for your platform.

```sh
npm install -g @ueberbrot/afterborn
afterborn doctor
afterborn guide
```

Afterborn runs on macOS 15 or newer on Apple silicon and on Linux with glibc 2.34 or newer on ARM64 or x86-64-v3.

## Try an update

Start with a local Git repository at `./starter`. Check the Git identity you want to use for the first commit.

```sh
afterborn init ./starter orders --dry-run
afterborn init ./starter orders --yes
cd orders
```

After someone commits a change to the starter, review it in `orders`.

```sh
afterborn plan --save ../review.json
afterborn diff --plan ../review.json
afterborn update --plan ../review.json
```

For a private repository, give `init` the same SSH or HTTPS URL you use with Git. Keep credentials in your SSH agent or Git credential helper.

## Work with a coding agent

Run `afterborn guide agents` for the approval steps. Use `afterborn plan --agent` for a JSON preview. To connect an MCP host over standard input and output, run `afterborn mcp --root . --allow-source ../starter` inside `orders`.

[Read the guides and examples](https://github.com/ueberBrot/afterborn#readme).
