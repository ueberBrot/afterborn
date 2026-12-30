# Afterborn

Your project has a history. Its template does too.

Afterborn creates a project from a Git repository and lets you bring in changes later. Preview the update, keep your own edits and resolve overlapping changes with Git. The native CLI is written in [Blood](https://blood-lang.org/).

Afterborn is in development. [Build from source](#build-from-source) or [try a complete local example](apps/site/src/content/docs/index.md).

## Start from a repository

Use a local Git repository, a plain directory or a clone URL. For an existing project, start with [adoption](apps/site/src/content/docs/adopt.md).

This example uses a starter at `./starter`. [Check your Git name and email](apps/site/src/content/docs/install.md#check-your-git-identity) before `init --yes` makes the first commit. The new repository won’t inherit settings local to the starter.

```sh
afterborn init ./starter orders --dry-run
afterborn init ./starter orders --yes
cd orders
afterborn list
```

The new project has its own Git history. `afterborn.toml` describes what to follow. `afterborn.lock` records the accepted revisions and template output. Keep both in Git.

For a private server, use the same SSH alias or HTTPS URL you give Git. Leave credentials in your SSH agent or Git helper.

```sh
afterborn init git@work:team/base.git orders --subdir services/api --dry-run
afterborn search service --provider gitlab --host https://git.example.org
```

You can use a clone URL without searching a provider. See [local and private Git](apps/site/src/content/docs/sources.md) and [repository search](apps/site/src/content/docs/discovery.md).

## Bring in an update

Commit your edits in `orders`. When the starter changes, save a plan outside the checkout. Inspect both the project diff and the changes to the template itself.

```sh
afterborn plan --save ../review.json
afterborn diff --plan ../review.json
afterborn diff --upstream --plan ../review.json
afterborn update --plan ../review.json
afterborn check --frozen
```

A clean update adds a commit. A plan lasts seven days and belongs to the checkout where you reviewed it. Keep it private.

A predicted conflict exits with code 4 and leaves your files alone. To start resolving it, run `afterborn update --plan ../review.json --allow-conflicts`. Edit and stage just the conflicted files, then run `afterborn update --continue`. You can cancel an untouched conflict with `afterborn update --abort`. [Resolve a conflict step by step](apps/site/src/content/docs/conflicts.md).

## Work with a coding agent

Run `afterborn guide` for the offline manual. Use `--agent` or `--json` for a single JSON reply without prompts or color. On failure, read `diagnostics[].code`, `fix` and `projectState`.

```sh
afterborn --help-all --agent
afterborn guide agents --agent
afterborn plan --source app --save ../agent-review.json --agent
```

Review the result before granting a write. Pass the approved `result.planId` with `--review` when you apply the saved plan.

To use MCP, start the server from the parent of both repositories. The default tools inspect the project and preview changes.

```sh
afterborn mcp --root ./orders --allow-source ./starter
```

See the [agent quickstart](apps/site/src/content/docs/agents.md), [MCP permissions](apps/site/src/content/docs/mcp.md), [exit codes](apps/site/src/content/docs/diagnostics.md) and [JSON Schema](packages/afterborn/schemas/v1.json).

## More examples

| Goal | Start here |
| --- | --- |
| Use ordinary repositories as templates | [Write a recipe](apps/site/src/content/docs/templates.md#adapt-a-repository-with-a-recipe) |
| Test a native template | [Questions, paths and cases](apps/site/src/content/docs/templates.md) |
| Bring an existing Copier or Cookiecutter project | [Supported formats and Cruft imports](apps/site/src/content/docs/compatibility.md) |
| Update a CI pipeline separately | [Multiple sources](apps/site/src/content/docs/layers.md) and [file ownership](apps/site/src/content/docs/ownership.md) |
| Rename a question or prepare a file | [Migrations](apps/site/src/content/docs/migrations.md) and [optional Lua tasks](apps/site/src/content/docs/tasks.md) |
| Review a branch in CI | [Proposal guide](apps/site/src/content/docs/ci.md), [GitHub Actions](examples/ci/github.yml) and [GitLab CI](examples/ci/gitlab.yml) |
| Recover a fresh clone | [Cache and offline use](apps/site/src/content/docs/cache.md) |
| Understand an error | [Exit codes and recovery steps](apps/site/src/content/docs/diagnostics.md) |

## Benchmarks

On an Apple M1 Max, `init` took a median of 2.51 seconds to create a project with 10,000 local files. Checking the unchanged project with `plan --offline` took 1.81 seconds. [See how we measured 60 runs per case](apps/site/src/content/docs/benchmarks.md).

## Build from source

Use the Blood version from [package.blood](package.blood), Node from [.node-version](.node-version) and Bun from [package.json](package.json). Install Git, Clang 16 or newer, Make, Perl and tar. On Linux, install LLD and binutils. See [supported systems](apps/site/src/content/docs/install.md).

```sh
bun install --frozen-lockfile --ignore-scripts
bun run vp run setup
bun run vp run build
./afterborn doctor
export PATH="$PWD:$PATH"
```

Setup verifies and builds the pinned OpenSSL libraries. The CLI includes those libraries and needs Git at runtime. You can use it without curl, Node, Bun or Blood.

## Check your changes

The test suite also uses Bash, jq, the OpenSSH client, the `openssl` command and Git's `git-http-backend`. The servers run on localhost. You don't need a hosting account.

```sh
bun run vp run check
bun run vp run test
bun run vp run site:verify
```

For test tools, site development and project hooks, see the [contributor guide](AGENTS.md). Report security concerns [privately](SECURITY.md).
