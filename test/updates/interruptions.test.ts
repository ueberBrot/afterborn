import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";
import { setup } from "./project.ts";

const stopGit = (world: World, pattern: string, after: boolean) =>
  world.interceptGit(`case " $* " in
  *" ${pattern} "*)
    ${after ? 'git "$@"' : ":"}
    kill -INT "$PPID"
    exec sleep 20
    ;;
esac`);

test("interrupts preparation without worktree writes", ({ world }) => {
  const p = setup(world);
  const before = p.checkout();
  p.upstream("starter", 2);
  const restore = stopGit(world, "merge-tree", false);
  const attempt = p.update("--yes", "--json");
  restore();

  expect(attempt.status).toBe(130);
  expect(p.checkout()).toStrictEqual(before);
  expect(world.cli(p.project, "status").stdout).toContain("No pending update");
});

test.for([
  ["fetch", false, "--abort", "original"],
  ["fetch", true, "--abort", "original"],
  ["cherry-pick", false, "--abort", "original"],
  ["cherry-pick", true, "--continue", "target"],
  ["update-ref -d", false, "--continue", "target"],
  ["update-ref -d", true, "--continue", "target"],
] as const)(
  "interrupts %s (after %s) and recovers with %s exactly once",
  ([pattern, after, recover, expected], { world }) => {
    const p = setup(world);
    const { git, cli } = world;
    const target = p.upstream("starter", 2);
    const restore = stopGit(world, pattern, after);
    const attempt = p.update("--yes", "--json");
    restore();

    expect(attempt.status).toBe(7);
    expect(p.lock()).toContain({ target, original: p.initial }[expected]);

    const status = cli(p.project, "status", "--json");

    expect(JSON.parse(status.stdout)).toMatchObject({
      result: { pending: true },
    });
    expect(p.update(recover).status).toBe(0);
    expect(p.lock()).toContain({ target, original: p.initial }[expected]);
    expect(p.update(recover).status).toBe(5);
    expect(p.update("--yes").status).toBe(0);
    expect(git(p.project, "rev-parse", "HEAD^")).toBe(p.before);
    expect(git(p.project, "for-each-ref", "refs/afterborn/transactions")).toBe(
      ""
    );
    expect(p.lock()).toContain(target);
  }
);

test("recovers a conflict interrupted before writing its observation", ({
  world,
}) => {
  const p = setup(world);
  const second = p.upstream("conflict", 2);
  const restore = stopGit(world, "cherry-pick", true);
  const attempt = p.update("--allow-conflicts", "--yes");
  restore();

  expect(attempt.status).toBe(7);
  expect(p.lock()).toContain(p.initial);
  expect(p.update("--abort").stderr).toContain("RESOLUTION_CHANGED");

  writeFileSync(p.file, "resolved\n");
  world.git(p.project, "add", "service");

  expect(p.update("--continue").status).toBe(0);
  expect(p.lock()).toContain(second);
});

test.for([
  ["--abort", "original"],
  ["--continue", "next"],
] as const)(
  "reconciles a manual git cherry-pick %s",
  ([action, expected], { world }) => {
    const p = setup(world);
    const { git } = world;
    const next = p.upstream("conflict", 2);

    expect(p.update("--yes", "--allow-conflicts").status).toBe(4);

    if (action === "--continue") {
      writeFileSync(p.file, "resolved\n");
      git(p.project, "add", "service");
    }

    git(p.project, "cherry-pick", action);
    const head = git(p.project, "rev-parse", "HEAD");

    expect(p.update(action).status).toBe(0);
    expect(p.update(action).status).toBe(5);
    expect(git(p.project, "rev-parse", "HEAD")).toBe(head);
    expect(p.lock()).toContain({ next, original: p.initial }[expected]);
  }
);

test.for(["committed", "interrupted"] as const)(
  "requests review of each hook-formatted resolution after the CLI %s",
  (state, { world }) => {
    const p = setup(world);
    const { git, home, cli } = world;
    const next = p.upstream("conflict", 2);

    expect(p.update("--yes", "--allow-conflicts").status).toBe(4);

    writeFileSync(p.file, "resolved   \n");
    git(p.project, "add", "service");
    git(p.project, "config", "core.hooksPath", home);
    writeFileSync(
      path.join(home, "pre-commit"),
      '#!/bin/sh\nprintf "resolved\\n" >service\ngit add -- service\n',
      { mode: 0o700 }
    );

    const interrupted = state === "interrupted";

    const restore = interrupted
      ? stopGit(world, "cherry-pick --continue", true)
      : undefined;

    const result = p.update("--continue");
    restore?.();

    expect(result.status).toBe(interrupted ? 130 : 7);

    const requestReview = (attempt: typeof result) => {
      const head = git(p.project, "rev-parse", "HEAD");

      expect(attempt.status).toBe(7);
      expect(attempt.stderr).toContain("git diff");
      expect(attempt.stderr).toContain(head);
      expect(cli(p.project, "status").stdout).toContain(head);

      return head;
    };

    const first = requestReview(interrupted ? p.update("--continue") : result);

    expect(p.update("--continue").status).toBe(7);
    expect(cli(p.project, "status").stdout).toContain(
      `afterborn update --continue --review ${first}`
    );
    expect(git(p.project, "rev-parse", "HEAD^")).toBe(p.before);
    expect(git(p.project, "show", "HEAD:service")).toBe("resolved");

    git(p.project, "config", "--unset", "core.hooksPath");
    writeFileSync(p.file, "amended\n");
    git(p.project, "commit", "--amend", "-am", "Revise the resolution");
    const head = requestReview(p.update("--continue", "--review", first));

    expect(head).not.toBe(first);
    expect(p.update("--continue", "--review", head.slice(0, 8)).status).toBe(2);
    expect(p.update("--continue", "--review", first).status).toBe(7);

    if (interrupted) {
      writeFileSync(path.join(p.project, "notes"), "later work");
      world.commitAll(p.project, "Keep this later commit");
    }

    const tip = git(p.project, "rev-parse", "HEAD");

    expect(p.update("--continue").stderr).toContain(`--review ${head}`);
    expect(p.update("--continue", "--review", head).status).toBe(0);
    expect(p.update("--continue").status).toBe(5);
    expect(git(p.project, "rev-parse", "HEAD")).toBe(tip);
    expect(p.lock()).toContain(next);
    expect(cli(p.project, "plan").status).toBe(0);
  }
);

test.for(["notes", "afterborn.lock"])(
  "rejects a hook that also changes %s during resolution",
  (file, { world }) => {
    const p = setup(world);
    const { git, home } = world;
    p.upstream("conflict", 2);

    expect(p.update("--yes", "--allow-conflicts").status).toBe(4);

    writeFileSync(p.file, "resolved\n");
    git(p.project, "add", "service");
    git(p.project, "config", "core.hooksPath", home);

    const edit =
      file === "notes"
        ? "echo extra >notes"
        : "git show HEAD:afterborn.lock >afterborn.lock";

    writeFileSync(
      path.join(home, "pre-commit"),
      `#!/bin/sh\n${edit}\ngit add -- ${file}\n`,
      { mode: 0o700 }
    );

    expect(p.update("--continue").status).toBe(7);

    const committed = p.checkout();

    expect(git(p.project, "rev-parse", "HEAD^")).toBe(p.before);
    expect(p.update("--continue").status).toBe(7);
    expect(p.checkout()).toStrictEqual(committed);
    expect(
      existsSync(path.join(p.project, ".git/afterborn.pending.json"))
    ).toBeTruthy();
  }
);

test("reconciles the update on first-parent history without rewinding later work", ({
  world,
}) => {
  const p = setup(world, "sha256");
  const { git } = world;
  const next = p.upstream("conflict", 2);

  expect(p.update("--yes", "--allow-conflicts").status).toBe(4);

  writeFileSync(p.file, "resolution\n");
  git(p.project, "add", "service");
  git(p.project, "cherry-pick", "--continue");
  const update = git(p.project, "rev-parse", "HEAD");
  writeFileSync(p.file, "later work\n");
  world.commitAll(p.project, "Later edit");
  writeFileSync(path.join(p.project, "notes"), "dirty\n");

  expect(p.update("--continue").status).toBe(7);

  const tip = world.commitAll(p.project, "Later notes");
  git(p.project, "switch", "-c", "unrelated");

  expect(p.update("--continue").stderr).toContain("refs/heads/main");

  git(p.project, "switch", "main");
  const recovered = p.update("--continue", "--agent");

  expect(recovered.status).toBe(0);
  expect(JSON.parse(recovered.stdout)).toMatchObject({
    result: { before: p.before, after: update },
  });
  expect(git(p.project, "rev-parse", "HEAD")).toBe(tip);
  expect(readFileSync(p.file, "utf-8")).toBe("later work\n");
  expect(p.lock()).toContain(next);
  expect(p.update("--continue").status).toBe(5);
});

test("a later commit cannot hide an unreviewed change in a clean update", ({
  world,
}) => {
  const p = setup(world);
  const { git } = world;
  const revision = p.upstream("starter", 2);
  const restore = stopGit(world, "cherry-pick", true);
  const attempt = p.update("--yes");
  restore();

  expect(attempt.status).toBe(7);
  expect(p.lock()).toContain(revision);

  const reviewed = readFileSync(p.file);
  writeFileSync(p.file, "unexpected\n");
  git(p.project, "commit", "--amend", "-am", "Alter the update");
  writeFileSync(p.file, reviewed);
  world.commitAll(p.project, "Restore its contents later");
  const before = p.checkout();

  expect(p.update("--continue").status).toBe(7);
  expect(p.checkout()).toStrictEqual(before);
});

test("accepts a verified pre-versioning journal after an interrupted commit", ({
  world,
}) => {
  const p = setup(world);
  const { git } = world;
  const target = p.upstream("starter", 2);
  const restore = stopGit(world, "cherry-pick", true);

  expect(p.update("--yes").status).toBe(7);

  restore();
  const file = path.join(p.project, ".git", "afterborn.pending.json");

  const digest = createHash("sha256")
    .update(git(p.project, "ls-tree", "-rz", "HEAD"))
    .digest("hex");

  const data = readFileSync(file, "utf-8")
    .replace(/,"format":2/u, "")
    .replace(/,"cli_resolution":false/u, "")
    .replace(/,"resolution_commit":""/u, "")
    .replace(/"reviewed":"[a-f0-9]+"/u, `"reviewed":"${digest}"`);

  expect(data).not.toContain('"format":');
  expect(data).not.toContain('"cli_resolution":');
  expect(data).not.toContain('"resolution_commit":');

  writeFileSync(file, data);

  expect(p.update("--continue").status).toBe(0);
  expect(p.lock()).toContain(target);
  expect(git(p.project, "rev-list", "--count", `${p.before}..HEAD`)).toBe("1");
});
