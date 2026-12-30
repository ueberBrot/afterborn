import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { AFTERBORN } from "./build-afterborn.ts";
import { run as runCommand } from "./command.ts";
import { parseReply } from "./protocol.ts";

export const fixture = (
  resources: AsyncDisposableStack,
  {
    deadline,
    interruptible = false,
  }: { deadline?: number; interruptible?: boolean } = {}
) => {
  const temporary = mkdtempSync(path.join(tmpdir(), "afterborn spec "));
  resources.defer(() => {
    rmSync(temporary, { force: true, recursive: true });
  });
  const root = realpathSync(temporary);

  const home = path.join(root, "home");
  mkdirSync(home);

  const env = {
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_EDITOR: "true",
    GIT_TERMINAL_PROMPT: "0",
    HOME: home,
    LC_ALL: "C",
    PATH: process.env.PATH ?? "",
    TMPDIR: root,
  };

  const run = (
    cwd: string,
    program: string,
    args: string[],
    input?: string
  ) => {
    const timeout =
      deadline === undefined ? 30_000 : Math.ceil(deadline - performance.now());

    if (timeout <= 0) {
      throw new Error(
        `Test deadline expired before ${path.basename(program)} could start.`
      );
    }

    const output = spawnSync(program, args, {
      cwd,
      env,
      input,
      timeout,
      encoding: "utf-8",
      maxBuffer: 4 * 1024 * 1024,
    });

    if (output.error) {
      throw output.error;
    }

    const { status } = output;

    if (status === null) {
      throw Object.assign(
        new Error(`${program} stopped with signal ${output.signal}`),
        { signal: output.signal }
      );
    }

    if (interruptible && (status === 130 || status === 143)) {
      throw Object.assign(new Error(`${program} exited with ${status}`), {
        status,
      });
    }

    return {
      status,
      stderr: output.stderr,
      stdout: output.stdout,
    };
  };

  const cli = (cwd: string, ...args: string[]) => {
    const result = run(cwd, AFTERBORN, args);

    const end = args.indexOf("--");
    const opts = end === -1 ? args : args.slice(0, end);

    if (opts.includes("--json") || opts.includes("--agent")) {
      parseReply(result.stdout, result.status);
    }

    return result;
  };

  const git = (cwd: string, ...args: string[]) => {
    const out = run(cwd, "git", args);

    if (out.status !== 0) {
      throw new Error(out.stderr);
    }

    return out.stdout.trimEnd();
  };

  const commitAll = (dir: string, message: string) => {
    git(dir, "add", ".");
    git(dir, "commit", "-qm", message);

    return git(dir, "rev-parse", "HEAD");
  };

  const interceptGit = (script: string) => {
    const previous = env.PATH;
    const directory = mkdtempSync(path.join(home, "shim-"));
    writeFileSync(
      path.join(directory, "git"),
      `#!/bin/sh
PATH=\${PATH#*:}
export PATH
${script}
exec git "$@"
`,
      { mode: 0o700 }
    );
    env.PATH = `${directory}${path.delimiter}${previous}`;

    return () => {
      env.PATH = previous;
    };
  };

  return { cli, env, git, home, root, run, resources, commitAll, interceptGit };
};

export type World = ReturnType<typeof fixture>;

export const guideShell = (sample: World, signal?: AbortSignal) => {
  const { home, root, env } = sample;
  symlinkSync(path.resolve(AFTERBORN), path.join(home, "afterborn"));
  env.PATH = `${home}${path.delimiter}${env.PATH}`;

  return async (script: string, cwd = root) =>
    await runCommand(cwd, "/bin/sh", ["-eu", "-c", script], env, {
      signal: signal ?? AbortSignal.timeout(30_000),
    });
};
