import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { version } from "../package.json";
import { parseReply } from "./support/protocol.ts";
import { fixture, guideShell } from "./support/world.fixture.ts";
import { test } from "./support/world.ts";

test("an expired test cannot start another Git operation", ({ world }) => {
  const expired = fixture(world.resources, { deadline: performance.now() - 1 });

  expect(() => expired.git(expired.root, "init")).toThrow(
    "Test deadline expired before git could start."
  );
  expect(existsSync(path.join(expired.root, ".git"))).toBeFalsy();
});

test("cancelling a guide stops the shell's child before fixture cleanup", async ({
  world,
}) => {
  const controller = new AbortController();
  const reason = new Error("Cancelled the guide");

  const script = `(
  trap ': > stopped; exit 0' TERM
  sleep 20 &
  : > ready
  wait
) &
wait`;

  const execute = guideShell(world, controller.signal);
  const command = execute(script);

  try {
    await expect
      .poll(() => existsSync(path.join(world.root, "ready")), {
        timeout: 20_000,
      })
      .toBeTruthy();
  } finally {
    controller.abort(reason);

    await expect(command).rejects.toBe(reason);
  }

  expect(existsSync(path.join(world.root, "stopped"))).toBeTruthy();
});

test("the guide runner distinguishes signals from command and cleanup failures", ({
  world,
}) => {
  const moduleUrl = new URL("support/command.ts", import.meta.url);
  const fixtureUrl = new URL("world.fixture.ts", moduleUrl);

  const execute = (body: string) =>
    world.run(
      world.root,
      process.execPath,
      ["--input-type=module"],
      `
      import { run, runInterruptibly } from ${JSON.stringify(moduleUrl.href)};
      import { fixture } from ${JSON.stringify(fixtureUrl.href)};
      const result = await runInterruptibly(async () => {
        await using resources = new AsyncDisposableStack();
        ${body}
      }, "Interrupted");
      if (result !== null) process.stdout.write(result);
    `
    );

  const pending = execute(`
    process.kill(process.pid, "SIGTERM");
    return "verified";
  `);

  expect(pending).toStrictEqual({
    status: 143,
    stderr: "Interrupted\n",
    stdout: "",
  });

  const foreground = (script: string) =>
    execute(`
      const sample = fixture(resources, { interruptible: true });
      sample.interceptGit(${JSON.stringify(script)});
      return sample.git(sample.root, "--version");
    `);

  expect(
    foreground("trap 'exit 130' INT; kill -INT $PPID; kill -INT $$")
  ).toStrictEqual({
    status: 130,
    stderr: "Interrupted\n",
    stdout: "",
  });

  const standalone = foreground("exit 130");

  expect(standalone.status).toBe(1);
  expect(standalone.stderr).toContain("git exited with 130");

  const failed = execute(`
    process.kill(process.pid, "SIGTERM");
    resources.defer(() => { throw new Error("cleanup failed"); });
    await run(process.cwd(), "sleep", ["20"], process.env);
  `);

  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain("Error: cleanup failed");
});

test("reports capabilities from a path with spaces", ({ world }) => {
  const { cli, root } = world;

  expect(cli(root, "--version").stdout).toBe(`afterborn ${version}\n`);
  expect(cli(root, "--help").stdout).toContain("doctor");

  const out = cli(root, "--json", "doctor");

  expect(out.status).toBe(0);
  expect(out.stderr).toBe("");
  expect(JSON.parse(out.stdout)).toMatchObject({
    command: "doctor",
    diagnostics: [],
    exitCode: 0,
    result: {
      mergeBase: true,
      treeAttributes: true,
      batchObjects: true,
      version,
    },
    schemaVersion: 1,
    status: "ok",
  });
});

test.for(["doctor", "status", "plan"])(
  "%s reports missing Git without a process crash",
  (command, { world }) => {
    world.env.PATH = world.home;
    const out = world.cli(world.root, command, "--json");

    expect(out.status).toBe(6);
    expect(out.stdout).toContain("GIT_UNAVAILABLE");
  }
);

test("works with explicit-only bare repositories", ({ world }) => {
  const config = path.join(world.home, "global");
  writeFileSync(config, "[safe]\n  bareRepository = explicit\n");
  world.env.GIT_CONFIG_GLOBAL = config;

  expect(world.cli(world.root, "doctor").status).toBe(0);
});

test.for([
  ["fast-import", "exit 1", 6, "GIT_UNSUPPORTED"],
  ["fast-import", "cat >/dev/null; exit 0", 6, "GIT_UNSUPPORTED"],
  ["cat-file", "cat >/dev/null; echo bad; exit 0", 6, "GIT_UNSUPPORTED"],
  ["cat-file", "exit 129", 6, "GIT_UNSUPPORTED"],
  ["merge-tree", "exit 129", 6, "GIT_UNSUPPORTED"],
  ["check-attr", "exit 129", 6, "GIT_UNSUPPORTED"],
  ["merge-tree", "exit 128", 6, "GIT_FAILED"],
  ["commit-tree", "exit 1", 6, "GIT_FAILED"],
  ["--version", "exit 127", 6, "GIT_UNAVAILABLE"],
  ["commit-tree", "exit 126", 6, "GIT_UNAVAILABLE"],
  ["--version", "exit 130", 130, "INTERRUPTED"],
  ["--version", 'kill -INT "$PPID"; exec sleep 20', 130, "INTERRUPTED"],
] as const)(
  "Git %s handles %s",
  ([operation, action, status, code], { world }) => {
    world.interceptGit(`case "$1" in
  --attr-source=*) command_name=$2 ;;
  *) command_name=$1 ;;
esac
if [ "$command_name" = "${operation}" ]; then ${action}; fi`);
    const out = world.cli(world.root, "doctor", "--json");

    expect(out.status).toBe(status);
    expect(out.stdout).toContain(code);

    const hint =
      operation === "fast-import" || operation === "cat-file"
        ? operation
        : code;

    expect(out.stdout).toContain(hint);
  }
);

test("exposes the current command and option contract without relying on help text", ({
  world,
}) => {
  const { cli, root } = world;
  const help = cli(root, "--help-all", "--agent");

  expect(help.status).toBe(0);
  expect(help.stderr).toBe("");

  const options: unknown = expect.arrayContaining([
    expect.objectContaining({
      flag: "--plan",
      value: "FILE",
      repeatable: false,
      summary: "Use the exact revisions in a saved plan",
    }),
  ]);

  const commands: unknown = expect.arrayContaining([
    expect.objectContaining({ options, name: "update", effect: "write" }),
  ]);

  expect(JSON.parse(help.stdout)).toMatchObject({
    schemaVersion: 1,
    command: "help",
    result: { commands },
  });
  expect(cli(root, "update", "--help", "--json").stdout).toBe(
    cli(root, "help", "update", "--json").stdout
  );
  expect(cli(root, "guide", "agents", "--agent").stdout).toContain(
    "STALE_PLAN"
  );
  expect(cli(root, "guide", "search", "private").stdout).toContain("sources");

  const bad = cli(root, "guide", "unknown", "--json");

  expect(bad.status).toBe(2);
  expect(JSON.parse(bad.stdout)).toMatchObject({
    diagnostics: [{ code: "UNKNOWN_TOPIC" }],
    nextActions: [{ argv: ["afterborn", "guide", "list", "--json"] }],
  });
});

test("command help ignores operands and command options in either order", ({
  world,
}) => {
  const { cli, root } = world;
  const expected = cli(root, "help", "update", "--json");

  expect(expected.status).toBe(0);
  expect(
    cli(root, "update", "--plan", "../p", "--help", "--json")
  ).toStrictEqual(expected);
  expect(
    cli(root, "update", "--help", "--plan", "../p", "--agent")
  ).toStrictEqual(expected);
  expect(
    cli(root, "init", "starter", "orders", "-h", "--yes", "--color=always")
  ).toStrictEqual(cli(root, "help", "init", "--color=always"));
  expect(cli(root, "update", "--plan", "--help").status).toBe(2);
  expect(cli(root, "help", "update", "--plan", "../p").status).toBe(2);
  expect(cli(root, "update", "--", "--help").status).toBe(2);
});

test("the installed proposal guide binds automation to the reviewed ID", ({
  world,
}) => {
  const guide = world.cli(world.root, "guide", "proposals").stdout;

  expect(guide).toContain("result.plan.planId");
  expect(guide).toContain(
    "afterborn propose --plan ../review.json --review ID --yes --json"
  );
});

test("color follows TTY and explicit requests but never enters JSON", ({
  world,
}) => {
  const { cli, root, env } = world;
  const esc = String.fromCodePoint(27);

  expect(cli(root, "guide").stdout).not.toContain(esc);
  expect(cli(root, "guide", "--color", "always").stdout).toContain(esc);
  expect(cli(root, "guide", "--color=always").stdout).toContain(esc);
  expect(cli(root, "guide", "--no-color").stdout).not.toContain(esc);
  expect(cli(root, "guide", "--color=bogus").status).toBe(2);

  const output = cli(root, "guide", "--color=always", "--json");

  expect(output.stdout.trim().split("\n")).toHaveLength(1);
  expect(output.stdout).not.toContain(esc);
  expect(output.stdout).not.toContain("\\u001b");

  Object.assign(env, { NO_COLOR: "1" });

  expect(cli(root, "guide", "--color=always").stdout).not.toContain(esc);
});

test("explicit color choice survives a usage error", ({ world }) => {
  Object.assign(world.env, { FORCE_COLOR: "1" });
  const out = world.cli(world.root, "--no-color", "unknown");

  expect(out.status).toBe(2);
  expect(out.stderr).not.toContain("\u001B[");
  expect(
    world.cli(world.root, "--color", "never", "unknown").stderr
  ).not.toContain("\u001B[");
});

test("errors pair actionable human text with a safe structured next command", ({
  world,
}) => {
  const { root, cli } = world;
  const human = cli(root, "plan", "--color=always");

  expect(human.status).toBe(2);
  expect(human.stderr).toContain("NOT_A_PROJECT");
  expect(human.stderr).toContain("No project files changed.");
  expect(human.stderr).toContain("afterborn guide adoption");
  expect(human.stderr).toContain("\u001B[");

  const machine = cli(root, "plan", "--agent");
  const reply = parseReply(machine.stdout, 2, "plan");

  expect(reply.nextActions[0]?.argv).toStrictEqual([
    "afterborn",
    "guide",
    "adoption",
    "--json",
  ]);

  if (reply.status !== "error") {
    throw new Error("Expected a diagnostic.");
  }

  expect(reply.diagnostics[0]?.fix).toContain("historical baseline");
  expect(reply.diagnostics[0]?.projectState).toBe("unchanged");
  expect(machine.stdout).not.toContain("\u001B");
});

test("human and agent help share groups, options, examples and guide targets", ({
  world,
}) => {
  const { cli, root } = world;
  const summary = cli(root, "--help", "--no-color").stdout;

  expect(summary).toContain("Usage    afterborn <command> [options]");
  expect(summary).toContain("Projects");
  expect(summary).toContain("Updates");
  expect(summary).toContain("afterborn guide agents --json");

  const full = cli(root, "--help-all", "--no-color").stdout;

  const result = parseReply(
    cli(root, "--help-all", "--agent").stdout,
    0,
    "help"
  );

  if (result.command !== "help" || result.status !== "ok") {
    throw new Error("Missing installed command reference.");
  }

  expect(result.result.help).toBe(full.trimEnd());
  expect(full).toContain("task <prepare|restore|run|status|acknowledge>");
  expect(full.replaceAll(/\s+/gu, " ")).toContain("contested owned keys");
  expect(
    Math.max(...full.split("\n").map((line) => line.length))
  ).toBeLessThanOrEqual(80);

  for (const command of result.result.commands) {
    const detail = cli(root, "help", command.name, "--no-color").stdout;

    expect(detail).toContain(`afterborn guide ${command.guide}`);
    expect(detail).toContain(command.summary);

    for (const example of command.examples) {
      expect(detail).toContain(example);
    }

    for (const option of command.options) {
      expect(detail).toContain(option.flag);
    }

    for (const source of command.options.filter(
      (option) => option.flag === "--source"
    )) {
      expect(source.repeatable).toBe(command.name !== "task");
    }
  }
});

test("invalid input keeps the command and offers a safe, executable correction", ({
  world,
}) => {
  const { root, cli } = world;
  const badCommand = cli(root, "private-input", "--json");

  expect(badCommand.stdout).not.toContain("private-input");
  expect(JSON.parse(badCommand.stdout)).toMatchObject({
    command: "unknown",
    diagnostics: [{ code: "USAGE" }],
    exitCode: 2,
    nextActions: [{ argv: ["afterborn", "--help-all", "--json"] }],
  });

  const failure = cli(root, "init", "--data", "private-input", "--agent");

  expect(failure.stdout).not.toContain("private-input");
  expect(JSON.parse(failure.stdout)).toMatchObject({
    command: "init",
    diagnostics: [{ code: "USAGE" }],
    status: "error",
    exitCode: 2,
    nextActions: [{ argv: ["afterborn", "help", "init", "--json"] }],
  });

  const human = cli(root, "init", "--no-color");

  expect(human.stderr).toContain("afterborn help init");
  expect(human.stdout).toBe("");
  expect(cli(root, "help", "init", "--agent").status).toBe(0);
});
