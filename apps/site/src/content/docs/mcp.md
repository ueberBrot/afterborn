---
title: Connect the local MCP server
description: Let an MCP client inspect one project over stdio and grant a single reviewed update or recovery action.
sidebar:
  label: MCP server
---

Use the same Afterborn executable that runs in your terminal. The server speaks JSON-RPC over standard input and output. Your client starts it as a child process. It needs no listening port.

## Start with read access

For the [first project](./index.md), give the host the project and its sibling starter. Use absolute paths in the client's settings. Replace `/work` with your own directory.

```json
{
  "mcpServers": {
    "afterborn": {
      "command": "afterborn",
      "args": ["mcp", "--root", "/work/orders", "--allow-source", "/work/starter"]
    }
  }
}
```

If your host uses a different config format, give it the following command and arguments. Use the full path to the binary if your client can't find it.

```sh
afterborn mcp --root /work/orders --allow-source /work/starter
```

One process serves one project. Repeat `--allow-source` for each external local input. The default session can read cached remote revisions. Add `--allow-remote` at launch only if the host may contact the project's remotes.

## Discover the tools

Ask the client to list resources. Read `afterborn://guide/agents` first. The resource `afterborn://help/commands` contains the installed command catalog. For interruptions, read `afterborn://guide/recovery`.

| Tool | Example arguments | Result |
| --- | --- | --- |
| `status` | `{}` | Project state and pending operations |
| `list` | `{}` | Accepted sources and revisions |
| `explain` | `{"path":"service.conf"}` | File owner, source path and local changes |
| `check` | `{}` | Frozen verification |
| `outdated` | `{"sources":["app"]}` | Available revisions |
| `plan` | `{"sources":["app"]}` | File actions and conflicts |
| `diff` | `{"sources":["app"],"upstream":true}` | The incoming template diff |
| `propose` | `{"sources":["app"]}` | Review text and patch without a new branch |

Omit `sources` for all sources. An empty list is invalid. A call can't grant itself a new root or additional permissions.

## Read a tool reply

Keep each request within 1 MiB. If a request exceeds that limit, the server rejects it and keeps reading. Split a large source list into smaller requests. For an unknown guide URI, call `resources/list` to find its current address.

1. Handle JSON-RPC errors first. Invalid arguments can return an error before the tool runs.
2. Check `isError` on the tool result. If it's true, read the text in `content`. A result larger than 8 MiB returns only an error message. For a large diff, select fewer sources or run `afterborn diff` in the checkout.
3. When `structuredContent` is present, read the [CLI reply](./formats.md) there. Check its status and diagnostics before using the result.

## Allow one saved plan

Save and [review a plan](./agents.md#pin-the-review) using the CLI in the project checkout. Keep the reviewed plan ID. Restart the server with the exact file you reviewed.

```sh
afterborn mcp --root /work/orders --allow-source /work/starter \
  --approve-plan /work/review.json
```

The server now exposes `apply_plan`. The client supplies the previously approved ID in the tool arguments.

```json
{"planId":"APPROVED_ID"}
```

A plan that would open a conflict also needs `--allow-conflicts` at launch. Only the host can add this grant. The server doesn't run template tasks.

## Continue or abort

Inspect `status` and the Git index. After the user reviews a staged resolution, restart with `--approve-continue OPERATION_ID`. For an untouched conflict the user wants to cancel, use `--approve-abort OPERATION_ID` instead. Use the operation ID from status.

Call `continue_update` or `abort_update` with `{"operationId":"OPERATION_ID"}`. Each session permits only one kind of write. If the worktree or staged resolution changes, review it again and obtain a new grant. See [recovery](./conflicts.md).
