---
title: Check for updates in CI
description: Check a locked baseline, signal available updates and prepare a local branch for a pull request or merge request.
sidebar:
  label: CI and review branches
---

Start from a clean Git checkout. Use a runner with Afterborn, a compatible Git version and read access to any private sources. Run `afterborn doctor` on a new runner.

## Check the accepted state

```sh
afterborn check --frozen --agent
```

This check stays offline. It verifies the accepted inputs and permits project edits. Exit 3 means the recorded state has drifted. Inspect the manifest, project recipe and lock before you change anything. If the runner lacks the original inputs, [restore the baseline](./cache.md#restore-a-fresh-clone).

## Signal a newer revision

```sh
afterborn outdated --source app --fail-on-update --agent
```

This can contact the source. Exit 3 here means an update is available. Omit `--fail-on-update` for an informational check. Don't treat a Git access error as an up-to-date result.

## Prepare a review branch

Use a named base branch. You can group sources in one review or run separate jobs for independent owners. To group the app and pipeline, save the proposal outside the checkout.

```sh
afterborn propose --source app --source ci --dry-run --save ../group.json --agent
afterborn propose --plan ../group.json
```

Check the diff, ownership, base commit, title and description. If the outcome is `preview`, keep `result.plan.planId` from the review. Use it as `APPROVED_ID` when you accept.

```sh
afterborn propose --plan ../group.json --review APPROVED_ID --yes --agent
```

`created` and `reused` identify a local branch. Its single commit has the reviewed project commit as its parent. The original branch and index stay in place. A retry can reuse the exact commit. If someone changed the proposal branch, stop and inspect their changes.

`unchanged` needs no action. A conflict, a required task or an extra review needs a person. Afterborn never pushes the branch or opens a pull request or merge request. Verify the proposed commit and recheck the target branch before you share it through your own workflow.

## GitHub Actions and GitLab CI

Run these examples on a trusted default branch. Pin the Afterborn CLI in the project's Bun dependencies. The runner needs Git, Bash, jq, Bun and Node.js 22.14 or newer. Give it write access to the checkout's parent directory for a temporary Git worktree.

- [GitHub Actions workflow](../../../../../examples/ci/github.yml) checks all sources on a schedule or manual run.
- [GitLab CI job](../../../../../examples/ci/gitlab.yml) limits its preview to `app`. It puts the detached checkout on the intended branch and verifies the commit.
- [Shared proposal script](../../../../../examples/ci/propose.sh) creates the local branch for a clean preview. It checks the base at `origin`, verifies the proposed commit in a temporary worktree and prints a summary.

Put the script at `examples/ci/propose.sh`. Copy the workflow into `.github/workflows/` or include the job in `.gitlab-ci.yml`. Adapt the install step if the runner already has a pinned native binary.

Give the runner separate read access to `origin` for `git ls-remote`, especially for private projects. Keep raw replies, patches and plan files out of public artifacts. Review the summary before making it public. A branch on a disposable runner disappears with the checkout.
