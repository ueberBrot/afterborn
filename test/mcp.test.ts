import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { parseJSONRPCMessage } from "@modelcontextprotocol/client";
import { expect } from "vite-plus/test";
import { z } from "zod";

import { AFTERBORN } from "./support/build-afterborn.ts";
import { connectMcp } from "./support/mcp.ts";
import { parseReply } from "./support/protocol.ts";
import { test } from "./support/world.ts";
import type { World } from "./support/world.ts";

const fixture = (world: World) => {
  const { root, git, cli } = world;
  const dst = path.join(root, "project");
  const src = path.join(root, "input");
  const save = path.join(root, "review.json");
  const file = path.join(dst, "config");
  git(root, "init", "-b", "main", src);

  const publish = (version: string) => {
    writeFileSync(path.join(src, "config"), version);

    return world.commitAll(src, version);
  };

  const first = publish("first");

  expect(cli(root, "init", src, dst, "--yes").status).toBe(0);

  const second = publish("second");

  const connect = async (...options: string[]) =>
    await connectMcp(world, dst, options);

  const plan = (output = save) => {
    const result = cli(dst, "plan", "--offline", "--save", output, "--agent");
    const reply = parseReply(result.stdout, result.status, "plan");

    if (reply.command !== "plan" || reply.status === "error") {
      throw new Error(result.stdout);
    }

    return reply;
  };

  return { dst, src, file, connect, plan, save, publish, first, second };
};

const modernRequest = (id: number, method: string, uri?: string) =>
  JSON.stringify({
    id,
    method,
    jsonrpc: "2.0",
    params: {
      uri,
      _meta: {
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      },
    },
  });

test("MCP discovery and guide reads recover after oversized and unknown requests", ({
  world,
}) => {
  const missing = "afterborn://guide/missing";
  const agents = "afterborn://guide/agents";

  const input = [
    modernRequest(1, "server/discover"),
    modernRequest(2, "resources/read", agents).padEnd(1_048_577),
    modernRequest(3, "resources/read", missing),
    modernRequest(4, "unknown/method"),
    modernRequest(5, "resources/read", agents),
  ].join("\n");

  const result = world.run(world.root, AFTERBORN, ["mcp"], input);

  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");

  const replies = result.stdout
    .trim()
    .split("\n")
    .map((line) => parseJSONRPCMessage(JSON.parse(line)));

  expect(replies[1]).not.toHaveProperty("id");
  expect(replies).toMatchObject([
    { id: 1, result: { supportedVersions: ["2026-07-28"] } },
    { error: { code: -32_600 } },
    { id: 3, error: { code: -32_602, data: { uri: missing } } },
    { id: 4, error: { code: -32_601 } },
    { id: 5, result: { contents: [{ uri: agents, mimeType: "text/plain" }] } },
  ]);
});

test("Blood MCP exposes offline guides, reports progress and previews exactly the CLI plan", async ({
  world,
}) => {
  const { connect, src, dst, plan } = fixture(world);
  const before = world.git(dst, "rev-parse", "HEAD");
  const client = await connect("--allow-source", src);
  const listing = await client.listTools();

  expect(listing.tools.map((tool) => tool.name)).toStrictEqual([
    "status",
    "list",
    "explain",
    "check",
    "plan",
    "outdated",
    "diff",
    "propose",
  ]);
  expect(
    listing.tools.every((tool) => tool.annotations?.readOnlyHint === true)
  ).toBeTruthy();

  const docs = await client.listResources();

  expect(docs.resources.map((doc) => doc.uri)).toContain(
    "afterborn://guide/agents"
  );

  const agents = await client.readResource({ uri: "afterborn://guide/agents" });

  expect(JSON.stringify(agents.contents)).toContain("STALE_PLAN");

  const catalog = await client.readResource({
    uri: "afterborn://help/commands",
  });

  const reference = parseReply(
    world.cli(dst, "--help-all", "--agent").stdout,
    0,
    "help"
  );

  if (reference.command !== "help" || reference.status !== "ok") {
    throw new Error("Missing command catalog");
  }

  const [resource] = catalog.contents;

  if (!resource || !("text" in resource)) {
    throw new Error("Missing command catalog resource");
  }

  expect(resource.mimeType).toBe("application/json");
  expect(JSON.parse(resource.text)).toStrictEqual({
    commands: reference.result.commands,
    globalOptions: reference.result.globalOptions,
  });

  const expected = plan();
  const progress: number[] = [];

  const result = await client.callTool(
    { name: "plan", arguments: { sources: ["app"] } },
    {
      onprogress: ({ progress: step }) => {
        progress.push(step);
      },
    }
  );

  expect(progress).toStrictEqual([0, 1]);
  expect(result.structuredContent).toStrictEqual(expected);
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);

  const [status, list, info, check] = await Promise.all([
    client.callTool({ name: "status" }),
    client.callTool({ name: "list" }),
    client.callTool({ name: "explain", arguments: { path: "config" } }),
    client.callTool({ name: "check" }),
  ]);

  expect(status.structuredContent).toMatchObject({
    result: { dirty: false, head: before },
  });
  expect(list.structuredContent).toMatchObject({
    result: { sources: [{ source: { id: "app" } }] },
  });
  expect(info.structuredContent).toMatchObject({
    result: { local: "unchanged" },
  });
  expect(check.structuredContent).toMatchObject({
    offline: true,
    result: { verified: true },
  });
});

test("only status needs Git workspace details among the inspection tools", async ({
  world,
}) => {
  const { connect, src } = fixture(world);
  const marker = path.join(world.home, "workspace");
  world.interceptGit(
    `if test "$3" = --git-common-dir; then touch "$HOME/workspace"; fi`
  );
  const client = await connect("--allow-source", src);

  const requests = [
    { name: "list" },
    { name: "explain", arguments: { path: "config" } },
    { name: "check" },
    { name: "outdated" },
  ];

  const results = await Promise.all(
    requests.map(async (request) => await client.callTool(request))
  );

  for (const result of results) {
    expect(result.isError).toBeFalsy();
  }

  expect(existsSync(marker)).toBeFalsy();

  await client.callTool({ name: "status" });

  expect(existsSync(marker)).toBeTruthy();
});

test("tool input cannot grant file access, alter workspace scope or approve its own plan", async ({
  world,
}) => {
  const { connect, dst, plan } = fixture(world);
  const client = await connect();
  const before = world.git(dst, "rev-parse", "HEAD");
  const denied = await client.callTool({ name: "plan" });

  expect(denied.isError).toBeTruthy();
  expect(denied.structuredContent).toMatchObject({
    diagnostics: [
      {
        code: "MCP_SCOPE",
        fix: "Ask the user to restart the MCP server. A local template needs --allow-source FOLDER. A template on a Git server needs --allow-remote.",
        projectState: "unchanged",
      },
    ],
  });

  const invalid = [
    { name: "explain", arguments: { path: "../outside" } },
    { name: "plan", arguments: { root: world.root } },
    { name: "plan", arguments: { sources: [] } },
    { name: "plan", arguments: { sources: ["--yes"] } },
    { name: "diff", arguments: { upstream: "true" } },
    { name: "outdated", arguments: { allowRemote: true } },
    { name: "propose", arguments: { yes: true, plan: "outside" } },
    { name: "status", arguments: { command: "update" } },
  ];

  await Promise.all(
    invalid.map(async (args) => {
      await expect(client.callTool(args)).rejects.toMatchObject({
        code: -32_602,
      });
    })
  );

  const approval = plan();

  await expect(
    client.callTool({
      name: "apply_plan",
      arguments: { planId: approval.result.planId },
    })
  ).rejects.toMatchObject({ code: -32_602 });

  const status = await client.callTool({ name: "status" });

  expect(status.structuredContent).toMatchObject({
    result: { dirty: false, head: before },
  });
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
});

test("replacing an approved plan during a session leaves the project untouched", async ({
  world,
}) => {
  const { connect, src, dst, file, plan, save, publish } = fixture(world);
  const before = world.git(dst, "rev-parse", "HEAD");
  const { planId } = plan().result;
  const client = await connect("--allow-source", src, "--approve-plan", save);
  const replacement = path.join(world.root, "replacement.json");
  publish("third");

  expect(plan(replacement).result.planId).not.toBe(planId);

  renameSync(replacement, save);

  const blocked = await client.callTool({
    name: "apply_plan",
    arguments: { planId },
  });

  expect(blocked.isError).toBeTruthy();
  expect(blocked.structuredContent).toMatchObject({
    diagnostics: [{ code: "MCP_APPROVAL" }],
  });
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(readFileSync(file, "utf-8")).toBe("first");
});

test("a host approval authorizes one exact plan, with stale and mismatched attempts refused", async ({
  world,
}) => {
  const { connect, src, file, plan, save, dst } = fixture(world);
  const { planId } = plan().result;
  const client = await connect("--allow-source", src, "--approve-plan", save);
  const listing = await client.listTools();

  expect(listing.tools.at(-1)?.name).toBe("apply_plan");

  const apply = async (id: string) =>
    await client.callTool({ name: "apply_plan", arguments: { planId: id } });

  await expect(apply("0".repeat(40))).rejects.toMatchObject({ code: -32_001 });
  expect(readFileSync(file, "utf-8")).toBe("first");

  const done = await apply(planId);

  expect(done.structuredContent).toMatchObject({
    command: "update",
    status: "ok",
    result: { changed: true },
  });
  expect(readFileSync(file, "utf-8")).toBe("second");

  const head = world.git(dst, "rev-parse", "HEAD");
  const stale = await apply(planId);

  expect(stale.isError).toBeTruthy();
  expect(stale.structuredContent).toMatchObject({
    diagnostics: [{ code: "STALE_PLAN" }],
  });
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(head);
});

const abortAfter = async (marker: string, cancel: AbortController) => {
  await expect.poll(() => existsSync(marker), { timeout: 20_000 }).toBeTruthy();

  cancel.abort();
};

const planIn = async (client: Awaited<ReturnType<typeof connectMcp>>) => {
  const result = await client.callTool({ name: "plan" });

  const { exitCode, result: plan } = z
    .object({ exitCode: z.int(), result: z.object({ planId: z.string() }) })
    .parse(result.structuredContent);

  parseReply(JSON.stringify(result.structuredContent), exitCode, "plan");

  return { name: "apply_plan", arguments: { planId: plan.planId } };
};

test("--allow-apply commits a plan of this session once and without project hooks", async ({
  world,
}) => {
  const { connect, src, dst, file, plan } = fixture(world);
  const { git, home } = world;
  const ran = path.join(home, "hook-ran");
  git(dst, "config", "core.hooksPath", home);
  writeFileSync(path.join(home, "post-commit"), `#!/bin/sh\ntouch "${ran}"\n`, {
    mode: 0o700,
  });
  const client = await connect("--allow-source", src, "--allow-apply");
  const listing = await client.listTools();

  expect(listing.tools.at(-1)).toMatchObject({
    name: "apply_plan",
    annotations: { destructiveHint: true, readOnlyHint: false },
  });

  const outside = {
    name: "apply_plan",
    arguments: { planId: plan().result.planId },
  };

  const message: unknown = expect.stringContaining("no unused plan");

  await expect(client.callTool(outside)).rejects.toMatchObject({
    code: -32_001,
    message,
  });
  expect(readFileSync(file, "utf-8")).toBe("first");

  const request = await planIn(client);
  const done = await client.callTool(request);

  expect(done.structuredContent).toMatchObject({
    command: "update",
    status: "ok",
    result: { changed: true },
  });
  expect(readFileSync(file, "utf-8")).toBe("second");
  expect(existsSync(ran)).toBeFalsy();
  expect(git(dst, "status", "--porcelain")).toBe("");

  await expect(client.callTool(request)).rejects.toMatchObject({
    code: -32_001,
  });
});

test("--allow-apply refuses changed projects, conflicts and revisions that need a review", async ({
  world,
}) => {
  const { connect, src, dst, file, first } = fixture(world);
  const { git } = world;
  const client = await connect("--allow-source", src, "--allow-apply");
  const stale = await planIn(client);
  writeFileSync(file, "local");
  git(dst, "commit", "-am", "local");
  const before = git(dst, "rev-parse", "HEAD");

  const refusal = async (request: typeof stale) => {
    const result = await client.callTool(request);

    expect(result.isError).toBeTruthy();
    expect(git(dst, "rev-parse", "HEAD")).toBe(before);
    expect(git(dst, "status", "--porcelain")).toBe("");

    return result.structuredContent;
  };

  await expect(refusal(stale)).resolves.toMatchObject({
    diagnostics: [{ code: "STALE_PLAN" }],
  });
  await expect(refusal(await planIn(client))).resolves.toMatchObject({
    diagnostics: [
      {
        code: "CONFLICTS_PREDICTED",
        message: "This update conflicts with your edits in config.",
      },
    ],
  });

  git(src, "reset", "--hard", first);
  git(src, "commit", "--amend", "-m", "rewritten");

  await expect(refusal(await planIn(client))).resolves.toMatchObject({
    diagnostics: [{ code: "REVISION_REVIEW" }],
  });
});

test("a cancelled apply_plan call still finishes its commit", async ({
  world,
}) => {
  const { connect, src, dst, file } = fixture(world);
  const { git, home } = world;
  const marker = path.join(home, "picking");
  world.interceptGit(`case " $* " in
*" cherry-pick "*) touch "$HOME/picking"; sleep 1 ;;
esac`);
  const client = await connect("--allow-source", src, "--allow-apply");
  const request = await planIn(client);
  const cancel = new AbortController();
  const result = client.callTool(request, { signal: cancel.signal });

  await Promise.all([
    abortAfter(marker, cancel),
    expect(result).rejects.toThrow(Error),
  ]);
  const status = await client.callTool({ name: "status" });

  expect(status.structuredContent).toMatchObject({
    result: { dirty: false, pending: false },
  });
  expect(readFileSync(file, "utf-8")).toBe("second");
  expect(git(dst, "status", "--porcelain")).toBe("");
});

test("a session outside a project starts and explains each failed call", async ({
  world,
}) => {
  const client = await connectMcp(world, world.home, ["--allow-remote"]);
  const status = await client.callTool({ name: "status" });

  expect(status.structuredContent).toMatchObject({
    diagnostics: [{ code: "NOT_A_PROJECT" }],
  });

  const mixed = world.cli(
    world.root,
    "mcp",
    "--allow-apply",
    "--approve-abort",
    "0".repeat(40)
  );

  expect(mixed.status).toBe(2);
  expect(mixed.stderr).toContain("only one of --allow-apply");
});

test("an approval for staged conflict resolution expires if the user edits it again", async ({
  world,
}) => {
  const { git, cli } = world;
  const { connect, file, plan, dst, src, save } = fixture(world);
  writeFileSync(file, "local");
  git(dst, "commit", "-am", "local");
  const { planId } = plan().result;

  const client = await connect(
    "--allow-source",
    src,
    "--approve-plan",
    save,
    "--allow-conflicts"
  );

  const response = await client.callTool({
    name: "apply_plan",
    arguments: { planId },
  });

  const pending = parseReply(
    JSON.stringify(response.structuredContent),
    4,
    "update"
  );

  if (pending.status !== "pending_conflict") {
    throw new Error("Expected a pending Git conflict.");
  }

  const { operationId } = pending.result;
  writeFileSync(file, "resolution 1");
  git(dst, "add", "config");
  const review = await connect("--approve-continue", operationId);
  writeFileSync(file, "resolution 2");
  git(dst, "add", "config");
  const request = { name: "continue_update", arguments: { operationId } };
  const blocked = await review.callTool(request);

  expect(blocked.structuredContent).toMatchObject({
    diagnostics: [{ code: "MCP_APPROVAL" }],
  });
  expect(readFileSync(file, "utf-8")).toBe("resolution 2");

  const renewed = await connect("--approve-continue", operationId);

  const continued = await renewed.callTool(request);

  expect(continued.structuredContent).toMatchObject({
    status: "ok",
    result: { changed: true },
  });
  expect(cli(dst, "check", "--frozen").status).toBe(0);
});

test.for(["merge", "batch"])(
  "cancelling a running Git %s read keeps the session alive and the checkout untouched",
  async (phase, { world }) => {
    const { home, git } = world;
    const { src, dst, connect } = fixture(world);
    const marker = path.join(home, "entered");

    if (phase === "batch") {
      for (let i = 0; i < 40; i += 1) {
        writeFileSync(path.join(src, `file-${i}`), "batch");
      }

      world.commitAll(src, "second window");
    }

    world.interceptGit(`if test "$2" = "merge-tree" && test "${phase}" = merge; then
  touch "$HOME/entered"
  sleep 20
elif test "$1" = "cat-file" && test "$2" = "--batch-command" && test "${phase}" = batch; then
  : > "$HOME/window"
  while read -r line; do
    if test "$line" = flush; then
      git "$@" < "$HOME/window"
      if test "$(wc -l < "$HOME/window")" -eq 32 && read -r next; then
        touch "$HOME/entered"
        sleep 20
      fi
      exit
    fi
    echo "$line" >> "$HOME/window"
  done
fi`);
    const before = git(dst, "rev-parse", "HEAD");
    const client = await connect("--allow-source", src);
    const cancel = new AbortController();

    const result = client.callTool(
      { name: "plan" },
      { signal: cancel.signal, timeout: 30_000 }
    );

    await Promise.all([
      abortAfter(marker, cancel),
      expect(result).rejects.toThrow(Error),
    ]);
    const status = await client.callTool({ name: "status" }, { timeout: 4000 });

    expect(status.structuredContent).toMatchObject({
      result: { head: before, dirty: false },
    });
  }
);

test("a host-approved abort restores only an untouched conflict", async ({
  world,
}) => {
  const { dst, file, connect } = fixture(world);
  const { cli, git } = world;
  writeFileSync(file, "local");
  git(dst, "commit", "-am", "downstream");
  const before = git(dst, "rev-parse", "HEAD");
  const start = cli(dst, "update", "--yes", "--allow-conflicts", "--json");
  const reply = parseReply(start.stdout, 4, "update");

  if (reply.status !== "pending_conflict") {
    throw new Error("Expected a pending operation.");
  }

  const { operationId } = reply.result;
  const client = await connect("--approve-abort", operationId);

  const result = await client.callTool({
    name: "abort_update",
    arguments: { operationId },
  });

  expect(result.structuredContent).toMatchObject({
    status: "aborted",
    result: { after: before },
  });
  expect(readFileSync(file, "utf-8")).toBe("local");
});

test("MCP verifies cached objects and reads only requested, still-granted local sources", async ({
  world,
}) => {
  const { root, cli, git } = world;
  const { src, dst, connect } = fixture(world);
  const sibling = path.join(root, "ci");
  mkdirSync(sibling);
  writeFileSync(path.join(sibling, "build"), "ci");

  expect(cli(dst, "add", sibling, "--as", "ci", "--yes")).toMatchObject({
    status: 0,
  });

  renameSync(sibling, path.join(root, "missing"));
  const client = await connect("--allow-source", src);
  const verify = await client.callTool({ name: "check" });

  expect(verify.structuredContent).toMatchObject({
    result: { verified: true },
  });

  const request = { name: "plan", arguments: { sources: ["app"] } };
  const plan = await client.callTool(request);

  expect(plan.structuredContent).toMatchObject({
    result: { selectedSources: ["app"] },
  });

  const moved = path.join(root, "moved");
  renameSync(src, moved);
  git(root, "clone", moved, src);
  const blocked = await client.callTool(request);

  expect(blocked.structuredContent).toMatchObject({
    diagnostics: [{ code: "MCP_SCOPE" }],
  });
});

const stagedConflict = (world: World) => {
  const { dst, file, connect } = fixture(world);
  const { cli, git } = world;
  writeFileSync(file, "conflict");
  git(dst, "commit", "-am", "local");
  const pending = cli(dst, "update", "--allow-conflicts", "--yes", "--agent");
  const reply = parseReply(pending.stdout, 4, "update");

  if (reply.status !== "pending_conflict") {
    throw new Error("Expected a pending Git conflict.");
  }

  const { operationId } = reply.result;
  writeFileSync(file, "approved");
  git(dst, "add", "config");

  const request = { name: "continue_update", arguments: { operationId } };
  const approve = async () => await connect("--approve-continue", operationId);

  return { dst, file, operationId, approve, request };
};

test("a concurrent restage during MCP continuation never enters the approved commit", async ({
  world,
}) => {
  const { dst, file, approve, request } = stagedConflict(world);
  const { git } = world;
  world.interceptGit(`if test "$3" = "cherry-pick" && test "$4" = "--continue"; then
  printf '%s' later >config
  (unset GIT_INDEX_FILE; git add -- config)
fi`);
  const client = await approve();
  const result = await client.callTool(request);

  expect(result.structuredContent).toMatchObject({
    diagnostics: [{ code: "RECOVERY_REQUIRED", projectState: "inspect" }],
  });
  expect(git(dst, "show", "HEAD:config")).toBe("approved");
  expect(git(dst, "show", ":config")).toBe("later");
  expect(readFileSync(file, "utf-8")).toBe("later");
});

test("a revised resolution after a failed MCP commit requires a fresh grant", async ({
  world,
}) => {
  const { dst, file, approve, request } = stagedConflict(world);
  const { cli, git, home } = world;
  git(dst, "config", "core.hooksPath", home);
  writeFileSync(path.join(home, "pre-commit"), "#!/bin/sh\nexit 1\n", {
    mode: 0o700,
  });
  const client = await approve();
  const failed = await client.callTool(request);

  expect(failed.structuredContent).toMatchObject({
    diagnostics: [{ code: "RECOVERY_REQUIRED" }],
  });

  git(dst, "config", "--unset", "core.hooksPath");
  writeFileSync(file, "revised");
  git(dst, "add", "config");
  const blocked = await client.callTool(request);

  expect(blocked.structuredContent).toMatchObject({
    diagnostics: [{ code: "MCP_APPROVAL" }],
  });
  expect(cli(dst, "update", "--continue").stderr).toContain("OUT_OF_SCOPE");

  const fresh = await approve();
  const continued = await fresh.callTool(request);

  expect(continued.structuredContent).toMatchObject({
    status: "ok",
    result: { changed: true },
  });
  expect(git(dst, "show", "HEAD:config")).toBe("revised");
  expect(cli(dst, "check", "--frozen").status).toBe(0);
});

test("CLI reconciliation cannot accept a hook change to an exact MCP resolution", async ({
  world,
}) => {
  const { dst, operationId, approve, request } = stagedConflict(world);
  const { cli, git, home } = world;
  git(dst, "config", "core.hooksPath", home);
  writeFileSync(
    path.join(home, "pre-commit"),
    "#!/bin/sh\nprintf changed >config\ngit add -- config\n",
    { mode: 0o700 }
  );
  const client = await approve();
  const result = await client.callTool(request);

  expect(result.structuredContent).toMatchObject({
    diagnostics: [{ code: "RECOVERY_REQUIRED", projectState: "inspect" }],
  });
  expect(git(dst, "show", "HEAD:config")).toBe("changed");

  git(dst, "add", "config");

  expect(git(dst, "status", "--porcelain")).toBe("");
  expect(cli(dst, "update", "--continue").status).toBe(7);
  expect(cli(dst, "status", "--agent").stdout).toContain(operationId);
});

test("MCP and CLI agree on offline diffs, freshness and proposal text", async ({
  world,
}) => {
  const { src, dst, connect, first, second } = fixture(world);
  const before = world.git(dst, "show-ref");
  const client = await connect("--allow-source", src);

  const cases = [
    { name: "plan", args: { sources: ["app"] }, extra: [] },
    { name: "outdated", args: { sources: ["app"] }, extra: [] },
    { name: "diff", args: { sources: ["app"] }, extra: [] },
    {
      name: "diff",
      args: { sources: ["app"], upstream: true },
      extra: ["--upstream"],
    },
    { name: "propose", args: { sources: ["app"] }, extra: ["--dry-run"] },
  ] as const;

  const [, outdated, diff, upstream] = await Promise.all(
    cases.map(async ({ name, args, extra }) => {
      const result = await client.callTool({ name, arguments: args });

      const cli = world.cli(
        dst,
        name,
        "--offline",
        "--agent",
        "--source",
        "app",
        ...extra
      );

      expect(result.structuredContent).toStrictEqual(
        parseReply(cli.stdout, cli.status, name)
      );

      return result.structuredContent;
    })
  );

  expect(outdated).toMatchObject({
    status: "outdated",
    result: {
      changed: true,
      revisions: [{ id: "app", kind: "advance", from: first, to: second }],
    },
  });

  const patch: unknown = expect.stringMatching(/^-first\n[\s\S]*^\+second$/mu);

  expect(diff).toMatchObject({ result: { diff: patch } });
  expect(upstream).toMatchObject({ result: { diff: patch } });
  expect(world.git(dst, "show-ref")).toBe(before);

  const limited = await connect();
  const denied = await limited.callTool({ name: "outdated" });

  expect(denied.structuredContent).toMatchObject({
    diagnostics: [{ code: "MCP_SCOPE" }],
  });
});
