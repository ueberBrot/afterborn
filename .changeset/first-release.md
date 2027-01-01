---
"@ueberbrot/afterborn": patch
---

This is the first release of Afterborn. Start a project from a Git repository. When the repository changes later, merge the update into your project and keep your own edits.

- Start from a public or private Git repository, from one folder in it or from a local folder. The repository needs no template files.
- Look at an update with `afterborn plan` and `afterborn diff`, then apply it with `afterborn update`. If you and the template changed the same line, you choose the result in Git.
- Connect a project that you already have with `afterborn adopt`. Afterborn can also read many templates for Copier and Cookiecutter.
- Use several templates in one project, and choose files that updates must not change.
- Get updates as pull requests with the GitHub Action or as merge requests with the GitLab job.
- Connect a coding agent with `afterborn mcp`. The agent can find and explain updates. It cannot change your project unless you allow it.
- Get a newer version with `afterborn upgrade`, or remove Afterborn with `afterborn uninstall`.

Afterborn works on macOS 15 or later with Apple silicon and on 64-bit Linux with glibc 2.34 or later. You need Git.
