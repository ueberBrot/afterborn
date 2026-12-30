import { createHash } from "node:crypto";
import {
  renameSync,
  chmodSync,
  unlinkSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { AFTERBORN } from "../support/build-afterborn.ts";
import { parseReply } from "../support/protocol.ts";
import { checkTrace } from "../support/trace.ts";
import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";
import { setup, text } from "./project.ts";

type Project = ReturnType<typeof setup>;

const recorder = (world: World, p: Project, revisions: string[]) => {
  const { git } = world;
  const history: string[] = [];

  const record = (action: string) => {
    const lock = p.lock();

    const accepted =
      revisions.findIndex((revision) => lock.includes(revision)) + 1;

    const pending = existsSync(
      path.join(p.project, ".git", "CHERRY_PICK_HEAD")
    );

    expect(
      existsSync(path.join(p.project, ".git", "afterborn.pending.json"))
    ).toBe(pending);

    const state = {
      accepted,
      pending,
      commits:
        1 + Number(git(p.project, "rev-list", "--count", `${p.before}..HEAD`)),
      dirty: git(p.project, "status", "--porcelain=v1", "-z").length > 0,
      unmerged: git(p.project, "ls-files", "-u").length > 0,
    };

    history.push(JSON.stringify({ action: `State::${action}`, state }));
  };

  const check = () => {
    checkTrace(world, history, "update");
  };

  return { record, check };
};

test.for(["sha1", "sha256"])(
  "checks real %s abort, resolution and subsequent upgrade traces with Spock",
  (format, { world }) => {
    const p = setup(world, format);
    const { cli, git } = world;
    const state = p.checkout();
    const second = p.upstream("maintainer", 2);
    const revisions = [p.initial, second];
    const { record, check } = recorder(world, p, revisions);
    record("init");
    const preview = cli(p.project, "plan", "--save", p.saved, "--json");

    expect(preview.status).toBe(4);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      status: "would_conflict",
      result: { conflicts: ["service"] },
    });
    expect(p.update("--yes").status).toBe(4);
    expect(p.checkout()).toStrictEqual(state);

    record("preview");

    const start = () =>
      p.update("--plan", p.saved, "--allow-conflicts", "--json");

    const pending = start();

    expect(pending.status).toBe(4);
    expect(pending.stdout).toContain("pending_conflict");
    expect(git(p.project, "ls-files", "-u").split("\n")).toHaveLength(3);
    expect(cli(p.project, "status").stdout).toContain("service");
    expect(p.lock()).toContain(p.initial);
    expect(git(p.project, "show", ":afterborn.lock")).toContain(second);

    record("conflict");

    expect(p.update("--continue").status).toBe(4);
    expect(p.update("--abort").status).toBe(0);
    expect(p.checkout()).toStrictEqual(state);

    record("abort");

    expect(start().status).toBe(4);

    record("conflict");
    writeFileSync(p.file, text("combined", 2));

    expect(p.update("--abort").status).toBe(5);

    git(p.project, "add", "service");
    record("stage_resolution");

    expect(p.update("--continue").status).toBe(0);
    expect(git(p.project, "rev-parse", "HEAD^")).toBe(p.before);
    expect(p.lock()).toContain(second);

    record("finish");
    revisions.push(p.upstream("maintainer", 3));

    expect(p.update("--yes").status).toBe(0);
    expect(readFileSync(p.file, "utf-8")).toBe(text("combined", 3));

    record("clean_update");

    expect(cli(p.project, "check", "--frozen").status).toBe(0);

    check();
  }
);

test("a plan binds the project, relative changes, revision and accepted effects", ({
  world,
}) => {
  const p = setup(world);
  const { root, cli, git } = world;
  const before = p.checkout();
  const next = p.upstream("starter", 2);
  const preview = cli(p.project, "plan", "--save", p.saved, "--json");

  expect(preview.status).toBe(0);

  const saved = readFileSync(p.saved, "utf-8");

  const reviewed: unknown = JSON.parse(saved);

  expect(JSON.parse(preview.stdout)).toMatchObject({ result: reviewed });

  const tree = git(p.project, "rev-parse", "HEAD^{tree}");

  expect(cli(p.project, "diff", "--plan", p.saved).stdout).toContain(
    "name = orders"
  );
  expect(cli(p.project, "diff", "--upstream").stdout).toContain(
    "name = starter"
  );
  expect(cli(p.project, "outdated", "--fail-on-update").status).toBe(3);
  expect(p.update("--dry-run").status).toBe(0);
  expect(p.checkout()).toStrictEqual(before);

  const third = p.upstream("starter", 3);
  const apply = () => p.update("--plan", p.saved);

  for (const bad of [
    saved.replace(next, third),
    saved.replace('"merged"', '"preserve"'),
  ]) {
    expect(bad).not.toBe(saved);

    writeFileSync(p.saved, bad);

    expect(apply().stderr).toContain("STALE_PLAN");
    expect(p.checkout()).toStrictEqual(before);
  }

  writeFileSync(p.saved, saved);
  const clone = path.join(root, "clone");
  git(root, "clone", p.project, clone);

  expect(cli(clone, "update", "--plan", p.saved).status).toBe(5);
  expect(apply().status).toBe(0);

  const resultTree = git(p.project, "rev-parse", "HEAD^{tree}");

  expect(resultTree).not.toBe(tree);
  expect(JSON.parse(saved)).toMatchObject({ expectedTree: resultTree });
  expect(p.lock()).toContain(next);
  expect(readFileSync(p.file, "utf-8")).toBe(text("orders", 2));
  expect(apply().stderr).toContain("STALE_PLAN");
  expect(p.update("--yes").status).toBe(0);
  expect(p.lock()).toContain(third);

  const last = p.checkout();

  expect(p.update("--yes").stdout).toContain("Already up to date");
  expect(p.checkout()).toStrictEqual(last);
});

test("preserves concurrent work, rejects staged scope changes and excludes linked writers", ({
  world,
}) => {
  const { root, git, cli } = world;
  const p = setup(world);
  const second = path.join(root, "other");
  git(p.project, "worktree", "add", "-b", "review", second);
  const extra = path.join(p.project, "notes");
  const otherPath = path.join(p.project, "unrelated");
  writeFileSync(path.join(p.src, "config"), "version=2\n");
  p.upstream("conflict", 2);

  expect(p.update("--yes", "--allow-conflicts").status).toBe(4);
  expect(cli(second, "update", "--yes").stderr).toContain("BUSY");
  expect(cli(second, "update", "--abort").status).toBe(5);

  writeFileSync(otherPath, "keep this\n");
  writeFileSync(p.file, "resolved\n");
  git(p.project, "add", "service");
  writeFileSync(extra, "work in progress\n");

  expect(p.update("--continue").stderr).toContain("UNSTAGED_EDITS");

  git(p.project, "add", "notes");

  expect(p.update("--continue").stderr).toContain("OUT_OF_SCOPE");

  git(p.project, "restore", "--source=HEAD", "--staged", "--worktree", "notes");
  writeFileSync(path.join(p.project, "config"), "unrelated edit\n");
  git(p.project, "add", "config");

  expect(p.update("--continue").stderr).toContain("OUT_OF_SCOPE");

  writeFileSync(path.join(p.project, "config"), "version=2\n");
  git(p.project, "add", "config");

  expect(p.update("--continue", "--review", p.before).stderr).toContain(
    "without --review"
  );
  expect(p.update("--continue").status).toBe(0);
  expect(readFileSync(otherPath, "utf-8")).toBe("keep this\n");
  expect(git(p.project, "show", "HEAD:notes")).toBe("local");
  expect(cli(second, "plan").status).toBe(4);
});

test("checks tracked, ignored and foreign Git state before changing files", ({
  world,
}) => {
  const p = setup(world);
  const { git } = world;
  const secret = path.join(p.project, "separate");
  writeFileSync(path.join(p.src, "separate"), "incoming");
  p.upstream("starter", 2);
  writeFileSync(p.file, "dirty");

  expect(p.update("--yes").stderr).toContain("DIRTY");

  git(p.project, "restore", "service");
  mkdirSync(path.join(p.project, ".git/info"), { recursive: true });
  writeFileSync(path.join(p.project, ".git/info/exclude"), "separate\n");
  writeFileSync(secret, "preserve");

  expect(p.update("--yes").stderr).toContain("UNTRACKED_COLLISION");

  const marker = path.join(p.project, ".git/CHERRY_PICK_HEAD");
  writeFileSync(marker, `${p.before}\n`);

  expect(p.update("--yes").stderr).toContain("BUSY");
  expect(p.update("--abort").stderr).toContain("NOT_PENDING");
  expect(readFileSync(marker, "utf-8")).toContain(p.before);
  expect(readFileSync(secret, "utf-8")).toBe("preserve");
  expect(git(p.project, "rev-parse", "HEAD")).toBe(p.before);
});

const nestedCheckout = (world: World, kind: string, incoming: string) => {
  const p = setup(world);
  const { git } = world;
  const child = path.join(p.project, "tool");

  if (kind === "linked") {
    git(p.src, "worktree", "add", "--detach", child, "HEAD");
  } else {
    git(p.project, "clone", p.src, child);
  }

  if (kind !== "visible") {
    mkdirSync(path.join(p.project, ".git/info"), { recursive: true });
    writeFileSync(path.join(p.project, ".git/info/exclude"), "tool/\n");
  }

  const local = path.join(child, "service");
  writeFileSync(local, "private commit\n");
  const tip = world.commitAll(child, "Local history");
  writeFileSync(local, "uncommitted\n");
  const target = path.join(p.src, incoming);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, "incoming\n");
  p.upstream("starter", 2);

  const checkChild = () => {
    expect(git(child, "rev-parse", "HEAD")).toBe(tip);
    expect(readFileSync(local, "utf-8")).toBe("uncommitted\n");
    expect(existsSync(path.join(child, "new"))).toBeFalsy();
  };

  return { p, checkChild };
};

test.for([
  { kind: "ignored", incoming: "tool" },
  { kind: "ignored", incoming: "tool/service" },
  { kind: "ignored", incoming: "tool/new" },
  { kind: "visible", incoming: "tool" },
  { kind: "linked", incoming: "tool/service" },
  { kind: "linked", incoming: "tool" },
])(
  "protects the $kind checkout at tool when adding $incoming",
  ({ kind, incoming }, { world }) => {
    const { p, checkChild } = nestedCheckout(world, kind, incoming);
    const before = p.checkout();
    const plan = world.cli(p.project, "plan");
    const apply = p.update("--yes");

    expect(plan.status).toBe(5);
    expect(plan.stderr).toContain("UNTRACKED_COLLISION");
    expect(apply.status).toBe(5);
    expect(apply.stderr).toContain("UNTRACKED_COLLISION");
    expect(p.checkout()).toStrictEqual(before);
    expect(
      existsSync(path.join(p.project, ".git/afterborn.pending.json"))
    ).toBeFalsy();

    checkChild();
  }
);

test("allows a sibling beside an ignored checkout at tool", ({ world }) => {
  const { p, checkChild } = nestedCheckout(world, "ignored", "tools");

  expect(world.cli(p.project, "plan").status).toBe(0);
  expect(p.update("--yes").status).toBe(0);
  expect(readFileSync(path.join(p.project, "tools"), "utf-8")).toBe(
    "incoming\n"
  );

  checkChild();
});

test("identifies the invisible character in an ignored path", ({ world }) => {
  const p = setup(world);
  p.upstream("starter", 2);
  mkdirSync(path.join(p.project, ".git/info"), { recursive: true });
  writeFileSync(path.join(p.project, ".git/info/exclude"), "cache/\n");
  mkdirSync(path.join(p.project, "cache"));
  writeFileSync(path.join(p.project, "cache", "a\u200Db"), "keep");
  const plan = world.cli(p.project, "plan", "--agent");

  expect(plan.status).toBe(5);

  const [issue] = parseReply(plan.stdout, 5, "plan").diagnostics;

  expect(issue?.code).toBe("UNSAFE_PATH");
  expect(issue?.message).toContain("cache/a\\u{200d}b");
});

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

test("offers rollback after failed signing only while the clean result is intact", ({
  world,
}) => {
  const p = setup(world);
  const { git, cli } = world;
  p.upstream("starter", 2);
  git(p.project, "config", "commit.gpgSign", "true");
  git(p.project, "config", "gpg.program", "false");
  git(p.project, "config", "core.fileMode", "false");
  const before = p.checkout();

  expect(p.update("--yes").status).toBe(7);

  const status = () =>
    parseReply(cli(p.project, "status", "--agent").stdout, 0, "status");

  expect(status()).toMatchObject({ result: { owned: true, canAbort: true } });

  chmodSync(p.file, 0o755);

  expect(status()).toMatchObject({ result: { canAbort: false } });
  expect(p.update("--abort").status).toBe(5);

  chmodSync(p.file, 0o644);
  git(p.project, "update-index", "--chmod=+x", "service");

  expect(p.update("--abort").status).toBe(5);

  git(p.project, "update-index", "--chmod=-x", "service");
  writeFileSync(p.file, "my edits\n");

  expect(p.update("--abort").status).toBe(5);
  expect(readFileSync(p.file, "utf-8")).toBe("my edits\n");

  git(p.project, "restore", "service");

  expect(p.update("--abort").status).toBe(0);
  expect(p.checkout()).toStrictEqual(before);
});

test("preview skips index hooks and refuses changed merge policy before applying", ({
  world,
}) => {
  const p = setup(world);
  const { cli, home, env, git } = world;
  p.upstream("competing", 2);
  const hook = path.join(home, "post-index-change");
  const marker = path.join(home, "hook-ran");
  env.GIT_CONFIG_GLOBAL = path.join(home, "config");
  git(home, "config", "--global", "core.hooksPath", home);
  writeFileSync(hook, '#!/bin/sh\ntouch "$HOME/hook-ran"\n', { mode: 0o700 });

  expect(cli(p.project, "plan", "--save", p.saved).status).toBe(4);
  expect(existsSync(marker)).toBeFalsy();
  expect(
    existsSync(path.join(p.project, ".git", "afterborn.reviews"))
  ).toBeFalsy();

  mkdirSync(path.join(p.project, ".git/info"), { recursive: true });
  writeFileSync(
    path.join(p.project, ".git/info/attributes"),
    "service merge=union\n"
  );

  expect(p.update("--plan", p.saved, "--allow-conflicts").stderr).toContain(
    "GIT_POLICY"
  );
  expect(git(p.project, "rev-parse", "HEAD")).toBe(p.before);
  expect(p.lock()).toContain(p.initial);
});

test("a concurrent staged edit before the first conflict observation is never abortable", ({
  world,
}) => {
  const p = setup(world);
  const { git, cli } = world;
  p.upstream("competing", 2);
  world.interceptGit(`case " $* " in
  *" cherry-pick --no-edit "*)
    git "$@"
    status=$?
    printf 'concurrent\\n' > notes
    git add notes
    exit "$status"
    ;;
esac`);

  expect(p.update("--yes", "--allow-conflicts").status).toBe(7);
  expect(p.update("--abort").status).toBe(5);
  expect(git(p.project, "show", ":notes")).toBe("concurrent");
  expect(JSON.parse(cli(p.project, "status", "--json").stdout)).toMatchObject({
    result: { canAbort: false, owned: true },
  });
  expect(cli(p.project, "status").stdout).not.toContain("--abort");
});

test("rejects names that alias a tracked project-only path", ({ world }) => {
  const p = setup(world);
  writeFileSync(path.join(p.src, "NOTES"), "incoming");
  p.upstream("starter", 2);

  expect(p.update("--yes").stderr).toContain("PATH_ALIAS");
  expect(world.git(p.project, "rev-parse", "HEAD")).toBe(p.before);
});

test("reports the unmanaged destination of a local move before applying an upstream edit", ({
  world,
}) => {
  const p = setup(world);
  const { git, cli } = world;
  git(p.project, "mv", "service", "custom-name");
  git(p.project, "commit", "-m", "Name the local service");
  const head = git(p.project, "rev-parse", "HEAD");
  p.upstream("starter", 2);
  const result = cli(p.project, "plan", "--agent");

  expect(result.status).toBe(5);

  const [issue] = parseReply(result.stdout, 5, "plan").diagnostics;

  expect(issue?.code).toBe("UNEXPECTED_PATH");
  expect(issue?.message).toContain("custom-name");
  expect(issue?.message).toContain("local and template renames");
  expect(git(p.project, "rev-parse", "HEAD")).toBe(head);
  expect(readFileSync(path.join(p.project, "custom-name"), "utf-8")).toBe(
    text("orders", 1)
  );
});

test.for([
  ["broken-link", "existing"],
  ["a:b", "colon"],
] as const)(
  "names the offending project path %s in a plan refusal",
  ([name, rule], { world }) => {
    const p = setup(world);
    const file = path.join(p.project, name);

    if (name === "broken-link") {
      symlinkSync("absent", file);
    } else {
      writeFileSync(file, "keep");
    }

    world.commitAll(p.project, "Add project-only path");
    const before = p.checkout();
    p.upstream("starter", 2);
    const reply = world.cli(p.project, "plan", "--agent");

    expect(reply.status).toBe(5);

    const [fault] = parseReply(reply.stdout, 5, "plan").diagnostics;

    expect(fault?.code).toBe("UNSAFE_PATH");
    expect(fault?.message).toContain(name);
    expect(fault?.message).toContain(rule);
    expect(p.checkout()).toStrictEqual(before);
  }
);

test("checks a new upstream link against retained local deletions", ({
  world,
}) => {
  const p = setup(world);
  world.git(p.project, "rm", "service");
  world.git(p.project, "commit", "-m", "retire service");
  symlinkSync("service", path.join(p.src, "alias"));
  world.git(p.src, "add", "alias");
  world.git(p.src, "commit", "-m", "link to service");

  expect(p.update("--yes").stderr).toContain("UNSAFE_PATH");
  expect(existsSync(p.file)).toBeFalsy();
});

test("sparse checkout blocks newly excluded files even when no skip bits exist", ({
  world,
}) => {
  const p = setup(world);
  const { git } = world;
  git(p.project, "sparse-checkout", "set", "--cone", "--", "included");
  mkdirSync(path.join(p.src, "excluded"));
  writeFileSync(path.join(p.src, "excluded", "new"), "new");
  p.upstream("starter", 2);

  expect(p.update("--yes").stderr).toContain("UNSUPPORTED_INDEX");
});

test("retains a mixed conflict diff and preserves non-UTF8 work through abort", ({
  world,
}) => {
  const p = setup(world);
  const { cli, git } = world;
  writeFileSync(path.join(p.src, "latin"), Buffer.from([0xc1, 0xe1, 0xf3, 10]));
  writeFileSync(path.join(p.src, "clean"), "visible change\n");
  git(p.src, "rm", "service");
  git(p.src, "add", ".");
  git(p.src, "commit", "-m", "delete and add");
  const plan = cli(p.project, "plan", "--save", p.saved, "--json");

  expect(plan.status).toBe(4);
  expect(plan.stdout).toContain("deleted_upstream");

  const output = cli(p.project, "diff", "--plan", p.saved, "--json");

  for (const line of ["+visible change", "non-UTF-8"]) {
    const fragment: unknown = expect.stringContaining(line);

    expect(JSON.parse(output.stdout)).toMatchObject({
      result: { diff: fragment },
    });
  }

  expect(cli(p.project, "outdated").status).toBe(0);
  expect(cli(p.project, "outdated", "--fail-on-update").status).toBe(3);
  expect(p.update("--plan", p.saved, "--allow-conflicts").status).toBe(4);
  expect(p.update("--abort").status).toBe(0);
  expect(readFileSync(p.file, "utf-8")).toBe(text("orders", 1));
});

test("a committed short ref keeps the accepted manifest verifiable", ({
  world,
}) => {
  const p = setup(world);
  const config = path.join(p.project, "afterborn.toml");
  writeFileSync(
    config,
    readFileSync(config, "utf-8").replace("refs/heads/main", "main")
  );
  world.git(p.project, "commit", "-am", "use short ref");
  p.upstream("starter", 2);

  expect(p.update("--yes").status).toBe(0);
  expect(world.cli(p.project, "check", "--frozen").status).toBe(0);
});

test("an upstream tag replacement requires explicit review even when the commit is a descendant", ({
  world,
}) => {
  const p = setup(world);
  const { git, cli } = world;
  const config = path.join(p.project, "afterborn.toml");
  git(p.src, "tag", "v1");
  writeFileSync(
    config,
    readFileSync(config, "utf-8").replace("refs/heads/main", "refs/tags/v1")
  );
  git(p.project, "commit", "-am", "pin explicit tag");

  expect(p.update("--yes").status).toBe(0);

  const old = git(p.project, "rev-parse", "HEAD");
  const next = p.upstream("starter", 2);
  git(p.src, "tag", "-f", "v1");

  expect(p.update("--yes").stderr).toContain("REVISION_REVIEW");
  expect(git(p.project, "rev-parse", "HEAD")).toBe(old);

  const plan = cli(p.project, "plan", "--save", p.saved, "--json");

  expect(plan.stdout).toContain("moved_tag");
  expect(p.update("--plan", p.saved).status).toBe(0);
  expect(p.lock()).toContain(next);
});

test("freshness reports a conflict independently, and a branch moving backwards needs review", ({
  world,
}) => {
  const p = setup(world);
  const { git, cli } = world;
  p.upstream("upstream", 2);
  const fresh = cli(p.project, "outdated", "--fail-on-update", "--json");

  expect(fresh.status).toBe(3);
  expect(JSON.parse(fresh.stdout)).toMatchObject({
    result: { changed: true, revisions: [{ kind: "advance", review: false }] },
  });
  expect(cli(p.project, "plan").status).toBe(4);

  p.upstream("starter", 3);

  expect(p.update("--yes").status).toBe(0);

  git(p.src, "update-ref", "refs/heads/main", p.initial);
  const state = p.checkout();

  expect(p.update("--yes").stderr).toContain("REVISION_REVIEW");
  expect(p.checkout()).toStrictEqual(state);
  expect(cli(p.project, "plan", "--save", p.saved, "--agent").stdout).toContain(
    "downgrade"
  );
  expect(p.update("--plan", p.saved).status).toBe(0);
  expect(readFileSync(p.file, "utf-8")).toBe(text("orders", 1));
});

test("a real competing process sees the writer lock at every journal transition in a complete Spock transaction", ({
  world,
}) => {
  const { git, root, cli, home } = world;
  const p = setup(world);
  const other = path.join(root, "linked");
  git(p.project, "worktree", "add", "-b", "linked", other);
  const target = p.upstream("starter", 2);
  const history: string[] = [];

  const record = (action: string, owner = 0) => {
    const reading = owner === 1;

    const read = (name: string) =>
      readFileSync(path.join(home, `${action}.${name}`), "utf-8");

    const lock = reading ? read("lock") : p.lock();

    const applied = [p.initial, target].findIndex((revision) =>
      lock.includes(revision)
    );

    const state = {
      owner,
      reviewed: existsSync(p.saved),
      upstream: git(p.src, "rev-parse", "HEAD") === target ? 1 : 2,
      journal: Number(
        reading ||
          existsSync(path.join(p.project, ".git", "afterborn.pending.json"))
      ),
      commits: Number(
        reading
          ? read("commits")
          : git(p.project, "rev-list", "--count", `${p.before}..HEAD`)
      ),
      applied: applied === -1 ? 2 : applied,
    };

    const args = ["begin", "reconcile"].includes(action) ? [1] : [];
    history.push(
      JSON.stringify({ action: `Transaction::${action}`, state, args })
    );
  };

  record("init");

  expect(cli(p.project, "plan", "--save", p.saved).status).toBe(0);

  record("review");
  p.upstream("starter", 3);
  record("advance");
  symlinkSync(AFTERBORN, path.join(home, "afterborn"));
  world.interceptGit(`set -eu
observe_state() {
  cp .git/afterborn.pending.json "$HOME/$1.journal"
  git show HEAD:afterborn.lock >"$HOME/$1.lock"
  git rev-list --count ${p.before}..HEAD >"$HOME/$1.commits"
  (cd "$HOME/../linked" && "$HOME/afterborn" update --abort --json >"$HOME/$1.busy") || test "$?" -eq 5
}
case " $* " in
  *" fetch "*) observe_state begin ;;
  *" cherry-pick "*)
    git "$@"
    observe_state commit
    kill -INT "$PPID"
    exec sleep 20
    ;;
  *" update-ref -d refs/afterborn/transactions/"*) observe_state reconcile ;;
esac`);

  expect(p.update("--plan", p.saved).status).toBe(7);

  record("begin", 1);
  record("commit", 1);
  record("interrupt");

  expect(p.update("--continue").status).toBe(0);

  record("reconcile", 1);
  record("finish");

  for (const action of ["begin", "commit", "reconcile"]) {
    expect(readFileSync(path.join(home, `${action}.busy`), "utf-8")).toContain(
      "BUSY"
    );
    expect(
      readFileSync(path.join(home, `${action}.journal`), "utf-8")
    ).toContain(p.before);
  }

  checkTrace(world, history, "transaction");

  expect(p.update("--continue").status).toBe(5);
  expect(git(other, "rev-parse", "HEAD")).toBe(p.before);
});

test("checks rename policy and ident normalization before materializing a change", ({
  world,
}) => {
  const p = setup(world);
  const { git } = world;
  git(p.src, "mv", "service", "renamed");
  git(p.src, "commit", "-m", "rename it");
  git(p.project, "config", "merge.renames", "false");
  const before = p.checkout();

  expect(p.update("--yes").stderr).toContain("GIT_POLICY");
  expect(p.checkout()).toStrictEqual(before);

  git(p.project, "config", "--unset", "merge.renames");
  writeFileSync(path.join(p.project, ".gitattributes"), "service ident\n");
  git(p.project, "add", ".");
  git(p.project, "commit", "-m", "normalize ident");
  const current = p.checkout();

  expect(p.update("--yes").stderr).toContain("GIT_POLICY");
  expect(p.checkout()).toStrictEqual(current);
});

test("refuses to discard edits normalized by Git even when the index still shows a conflict", ({
  world,
}) => {
  const p = setup(world);
  const { git, cli } = world;
  git(p.project, "config", "core.autocrlf", "input");
  p.upstream("other", 2);

  expect(p.update("--yes", "--allow-conflicts").status).toBe(4);

  const raw = readFileSync(p.file, "utf-8").replaceAll("\n", "\r\n");
  writeFileSync(p.file, raw);

  expect(JSON.parse(cli(p.project, "status", "--json").stdout)).toMatchObject({
    result: { canAbort: false },
  });
  expect(p.update("--abort").status).toBe(5);
  expect(readFileSync(p.file, "utf-8")).toBe(raw);
});

test("abort advice accounts for an untracked file replacing a clean deletion", ({
  world,
}) => {
  const p = setup(world);
  const { git, cli } = world;
  writeFileSync(path.join(p.src, "old"), "upstream");
  p.upstream("starter", 2);

  expect(p.update("--yes").status).toBe(0);

  git(p.src, "rm", "old");
  p.upstream("other", 3);

  expect(p.update("--yes", "--allow-conflicts").status).toBe(4);

  const file = path.join(p.project, "old");
  writeFileSync(file, "untracked");

  expect(JSON.parse(cli(p.project, "status", "--agent").stdout)).toMatchObject({
    result: { canAbort: false },
  });
  expect(p.update("--abort").status).toBe(5);
  expect(readFileSync(file, "utf-8")).toBe("untracked");
});

test("checks the namespace after manual Git resolution as well as before continue", ({
  world,
}) => {
  const p = setup(world);
  const { git } = world;
  p.upstream("other", 2);

  expect(p.update("--yes", "--allow-conflicts").status).toBe(4);

  unlinkSync(p.file);
  symlinkSync("../outside", p.file);
  git(p.project, "add", "service");
  git(p.project, "cherry-pick", "--continue");

  expect(p.update("--continue").stderr).toContain("UNSAFE_PATH");
  expect(
    existsSync(path.join(p.project, ".git", "afterborn.pending.json"))
  ).toBeTruthy();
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

test("interleaves Git attribute output and input larger than OS pipe buffers", ({
  world,
}) => {
  const p = setup(world);
  const directory = path.join(p.project, "large");
  mkdirSync(directory);

  for (let i = 0; i < 800; i += 1) {
    writeFileSync(path.join(directory, `${i}-${"a".repeat(128)}`), "x");
  }

  const { git, cli } = world;
  git(p.project, "add", ".");
  git(p.project, "commit", "-m", "more than one pipe buffer");
  p.upstream("starter", 2);

  expect(cli(p.project, "plan").status).toBe(0);
});

test("passes an SSH signing socket only to the approved commit operation", ({
  world,
}) => {
  const p = setup(world);
  const { git, home, env, cli } = world;
  const mark = path.join(home, "commit");
  const hooks = path.join(home, "hooks");
  mkdirSync(hooks);
  writeFileSync(
    path.join(hooks, "post-commit"),
    '#!/bin/sh\nprintf "%s" "$SSH_AUTH_SOCK" >"$HOME/commit"\n',
    { mode: 0o700 }
  );
  git(p.project, "config", "core.hooksPath", hooks);
  const socket = path.join(home, "fixture only");
  Object.assign(env, { SSH_AUTH_SOCK: socket });
  p.upstream("starter", 2);

  const restore = world.interceptGit(`case " $* " in
    *" merge-tree "*) printf '%s' "\${SSH_AUTH_SOCK+present}" >> "$HOME/preview" ;;
  esac`);

  const plan = cli(p.project, "plan");
  restore();

  expect(plan.status).toBe(0);
  expect(readFileSync(path.join(home, "preview"), "utf-8")).toBe("");
  expect(existsSync(mark)).toBeFalsy();
  expect(p.update("--yes").status).toBe(0);
  expect(readFileSync(mark, "utf-8")).toBe(socket);
});

test("compares version precedence before Git ancestry even when two tags point to one commit", ({
  world,
}) => {
  const p = setup(world);
  const { root, git, cli } = world;
  git(p.src, "tag", "v1.2.0");
  const dst = path.join(root, "by version");

  expect(
    cli(root, "init", p.src, dst, "--version-range", "^1.0.0", "--yes").status
  ).toBe(0);

  git(p.src, "tag", "v1.3.0");

  expect(cli(dst, "outdated", "--fail-on-update").status).toBe(3);
  expect(cli(dst, "update", "--yes").status).toBe(0);

  git(p.src, "tag", "-d", "v1.3.0");

  expect(cli(dst, "update", "--yes").stderr).toContain("REVISION_REVIEW");

  p.upstream("starter", 2);
  git(p.src, "tag", "v1.2.1");

  expect(cli(dst, "plan", "--json").stdout).toContain("downgrade");
  expect(cli(dst, "update", "--yes").stderr).toContain("REVISION_REVIEW");
});

test("outdated checks the desired selector even when the locked branch has not moved", ({
  world,
}) => {
  const p = setup(world);
  const { cli, git } = world;
  git(p.src, "switch", "-c", "next");
  const next = p.upstream("starter", 2);
  const config = path.join(p.project, "afterborn.toml");
  writeFileSync(
    config,
    readFileSync(config, "utf-8").replace("refs/heads/main", "refs/heads/next")
  );
  git(p.project, "commit", "-am", "follow next");
  const result = cli(p.project, "outdated", "--fail-on-update", "--json");

  expect(result.status).toBe(3);
  expect(result.stdout).toContain(next);
});

test("rejects a raw concurrent edit made before the first conflict observation", ({
  world,
}) => {
  const p = setup(world);
  const { git } = world;
  git(p.project, "config", "core.autocrlf", "input");
  p.upstream("conflict", 2);

  const restoreGit = world.interceptGit(`case " $* " in
  *" cherry-pick --no-edit "*)
    git "$@"
    status=$?
    awk '{printf "%s\\r\\n",$0}' service > replaced && mv replaced service
    exit "$status"
    ;;
esac`);

  expect(p.update("--yes", "--allow-conflicts").status).toBe(7);

  restoreGit();

  expect(p.update("--abort").status).toBe(5);
  expect(readFileSync(p.file, "utf-8")).toContain("\r\n");
});

test("checks the Git checkout representation when aborting an untouched CRLF conflict", ({
  world,
}) => {
  const { root, git, cli } = world;
  const p = setup(world);
  const dst = path.join(root, "crlf checkout");
  git(root, "clone", "-c", "core.autocrlf=true", "--no-local", p.project, dst);
  p.upstream("upstream", 2);
  const file = path.join(dst, "service");
  const before = readFileSync(file);

  expect(before.toString()).toContain("\r\n");

  const pending = cli(dst, "update", "--yes", "--allow-conflicts", "--json");

  expect(pending.status).toBe(4);
  expect(JSON.parse(pending.stdout)).toMatchObject({
    result: { canAbort: true },
  });
  expect(cli(dst, "update", "--abort").status).toBe(0);
  expect(readFileSync(file)).toStrictEqual(before);
});

test.for([
  { retired: "new", destination: "new/child", method: "write" },
  { retired: "new/child", destination: "new", method: "write" },
  { retired: "new/child", destination: "new", method: "symlink" },
  { retired: "NEW/child", destination: "new", method: "symlink" },
  { retired: "NEW/child", destination: "new", method: "rename" },
  { retired: "NEW", destination: "new", method: "rename" },
  { retired: "NEW", destination: "new/child", method: "rename" },
  { retired: "NEW/child", destination: "new/child", method: "rename" },
])(
  "abort restores $retired after $method to $destination beside a conflict",
  ({ retired, destination, method }, { world }) => {
    const p = setup(world);
    const old = path.join(p.src, "old");
    mkdirSync(path.dirname(path.join(p.src, retired)), { recursive: true });
    writeFileSync(path.join(p.src, retired), "retired\n");

    if (method === "symlink") {
      mkdirSync(path.join(p.src, "target"));
      writeFileSync(path.join(p.src, "target", "child"), "other file\n");
      symlinkSync("target", old);
    } else if (method === "rename") {
      writeFileSync(old, "source\n");
    }

    p.upstream("starter", 2);

    expect(p.update("--yes").status).toBe(0);

    const accepted = p.checkout();
    world.git(p.src, "rm", "--", retired);
    mkdirSync(path.dirname(path.join(p.src, destination)), { recursive: true });

    if (method === "write") {
      writeFileSync(path.join(p.src, destination), "source\n");
    } else {
      world.git(p.src, "mv", "old", destination);
    }

    p.upstream("other", 3);
    const step = p.update("--yes", "--allow-conflicts", "--agent");

    expect(JSON.parse(step.stdout)).toMatchObject({
      status: "pending_conflict",
      result: { canAbort: true, conflicts: ["service"] },
    });

    const replacement = path.join(p.project, destination);
    const copy = path.join(world.root, "original");
    renameSync(replacement, copy);

    if (method === "symlink") {
      symlinkSync("notes", replacement);
    } else {
      writeFileSync(replacement, "local\n");
    }

    expect(p.update("--abort").stderr).toContain("RESOLUTION_CHANGED");
    expect(readFileSync(replacement, "utf-8")).toBe("local\n");

    renameSync(copy, replacement);

    expect(p.update("--abort").status).toBe(0);
    expect(readFileSync(path.join(p.project, retired), "utf-8")).toBe(
      "retired\n"
    );

    expect(p.checkout()).toStrictEqual(accepted);
  }
);

test.for(["tree", "TREE"])(
  "abort retains the local %s symlink when upstream retires its former subtree",
  (name, { world }) => {
    const p = setup(world);
    const retired = "tree/sub/file";
    mkdirSync(path.join(p.src, "tree", "sub"), { recursive: true });
    writeFileSync(path.join(p.src, retired), "original\n");
    p.upstream("starter", 2);

    expect(p.update("--yes").status).toBe(0);

    const link = path.join(p.project, name);
    const target = path.join(p.project, "target");
    world.git(p.project, "rm", "--", retired);
    mkdirSync(target);
    writeFileSync(path.join(target, "child"), "unrelated\n");
    symlinkSync("target", link);
    world.commitAll(p.project, "Use a local link instead of the subtree");
    const accepted = p.checkout();

    world.git(p.src, "rm", "--", retired);
    p.upstream("other", 3);
    const pending = p.update("--yes", "--allow-conflicts", "--agent");

    expect(JSON.parse(pending.stdout)).toMatchObject({
      status: "pending_conflict",
      result: { canAbort: true, conflicts: ["service"] },
    });

    unlinkSync(link);
    symlinkSync("notes", link);

    expect(p.update("--abort").stderr).toContain("RESOLUTION_CHANGED");
    expect(readlinkSync(link)).toBe("notes");

    unlinkSync(link);
    symlinkSync("target", link);

    expect(p.update("--abort").status).toBe(0);
    expect(readlinkSync(link)).toBe("target");
    expect(readFileSync(path.join(target, "child"), "utf-8")).toBe(
      "unrelated\n"
    );
    expect(existsSync(path.join(target, "sub"))).toBeFalsy();
    expect(p.checkout()).toStrictEqual(accepted);
  }
);

test("rename/delete preview marks only actual Git stage paths as conflicts", ({
  world,
}) => {
  const p = setup(world);
  const { git, cli } = world;
  git(p.src, "mv", "service", "moved");
  git(p.src, "commit", "-m", "rename");
  git(p.project, "rm", "service");
  git(p.project, "commit", "-m", "deleted locally");
  const review = cli(p.project, "plan", "--agent");

  expect(review.status).toBe(4);
  expect(JSON.parse(review.stdout)).toMatchObject({
    result: { conflicts: ["moved"] },
  });
  expect(p.update("--allow-conflicts", "--yes", "--json").status).toBe(4);
  expect(git(p.project, "ls-files", "-u")).toContain("\tmoved");
  expect(p.update("--abort").status).toBe(0);
});

test("all combinations of independent edits merge byte for byte alongside real Git conflicts", ({
  world,
}) => {
  const { cli, git, commitAll, root } = world;
  const src = path.join(root, "source");
  const dst = path.join(root, "project");
  git(root, "init", "-b", "main", src);

  const files = Array.from({ length: 74 }, (_, index) => {
    const name = `case-${String(index).padStart(2, "0")} ü`;
    const conflict = index >= 64;
    const end = index % 2 === 0 ? "\r\n" : "\n";

    const edits = {
      base: [false, false, false, false],
      local: [false, true, false, true],
      upstream: [false, false, true, true],
      merged: [false, true, true, true],
    };

    const render = (side: keyof typeof edits) => {
      const rows = [name];

      for (const [position, divisor] of [1, 4, 16].entries()) {
        const changed = edits[side][Math.floor(index / divisor) % 4] === true;

        rows.push(
          `region-${position} = ${changed ? "changed" : "original"}`,
          `anchor ${position} a`,
          `anchor ${position} b`
        );
      }

      if (conflict) {
        rows.push(`disagree = ${side}`);
      }

      return rows.join(end) + (index % 3 === 0 ? "" : end);
    };

    return {
      name,
      conflict,
      base: render("base"),
      local: render("local"),
      upstream: render("upstream"),
      merged: render("merged"),
    };
  });

  for (const file of files) {
    writeFileSync(path.join(src, file.name), file.base);
  }

  commitAll(src, "base");

  expect(cli(root, "init", src, dst, "--yes").status).toBe(0);

  for (const file of files) {
    writeFileSync(path.join(src, file.name), file.upstream);
    writeFileSync(path.join(dst, file.name), file.local);
  }

  commitAll(src, "upstream");
  const local = commitAll(dst, "local");
  const saved = path.join(root, "plan.json");

  const conflicts = files.filter((file) => file.conflict);
  const merged = files.filter((file) => !file.conflict);
  const expected = conflicts.map((file) => file.name);

  expect(expected).toHaveLength(10);
  expect(merged).toHaveLength(64);

  const preview = cli(dst, "plan", "--agent", "--save", saved);

  expect(JSON.parse(preview.stdout)).toMatchObject({
    status: "would_conflict",
    result: { conflicts: expected },
  });
  expect(git(dst, "status", "--porcelain")).toBe("");

  const apply = cli(
    dst,
    "update",
    "--allow-conflicts",
    "--agent",
    "--plan",
    saved
  );

  expect(JSON.parse(apply.stdout)).toMatchObject({
    status: "pending_conflict",
    result: { conflicts: expected, canAbort: true },
  });

  for (const file of conflicts) {
    for (const [i, value] of [file.base, file.local, file.upstream].entries()) {
      const result = world.run(dst, "git", ["show", `:${i + 1}:${file.name}`]);

      expect(result.stdout).toBe(value);
    }
  }

  for (const file of merged) {
    expect(readFileSync(path.join(dst, file.name), "utf-8")).toBe(file.merged);
  }

  expect(cli(dst, "update", "--abort").status).toBe(0);
  expect(git(dst, "rev-parse", "HEAD")).toBe(local);
  expect(git(dst, "status", "--porcelain")).toBe("");

  for (const file of files) {
    expect(readFileSync(path.join(dst, file.name), "utf-8")).toBe(file.local);
  }
});

test("a project binary merge rule governs preview, proposals, abort and resolution", ({
  world,
}) => {
  const p = setup(world);
  writeFileSync(path.join(p.project, ".gitattributes"), "service -merge\n");
  world.commitAll(p.project, "Keep service edits atomic");
  const state = p.checkout();
  const revision = p.upstream("starter", 2);

  const preview = world.cli(p.project, "plan", "--save", p.saved, "--agent");

  expect(preview.status).toBe(4);
  expect(JSON.parse(preview.stdout)).toMatchObject({
    result: { conflicts: ["service"] },
  });
  expect(
    world.cli(p.project, "propose", "--plan", p.saved, "--yes").status
  ).toBe(4);
  expect(p.update("--plan", p.saved, "--yes").status).toBe(4);
  expect(p.checkout()).toStrictEqual(state);

  const apply = () =>
    p.update("--plan", p.saved, "--allow-conflicts", "--json");

  expect(apply().stdout).toContain("pending_conflict");
  expect(readFileSync(p.file, "utf-8")).toBe(state.body);
  expect(p.update("--abort").status).toBe(0);
  expect(p.checkout()).toStrictEqual(state);

  expect(apply().status).toBe(4);

  world.git(p.project, "add", "service");

  expect(p.update("--continue").status).toBe(0);
  expect(readFileSync(p.file, "utf-8")).toBe(state.body);
  expect(p.lock()).toContain(revision);
  expect(world.cli(p.project, "check", "--frozen").status).toBe(0);
});

test.for(["worktree", "bare"])(
  "a relocated source cannot fall back to a %s parent",
  (kind, { world }) => {
    const p = setup(world);
    const state = p.checkout();

    if (kind === "bare") {
      p.upstream("starter", 2);
      world.git(world.root, "init", "--bare", "-b", "main");
      world.git(
        world.root,
        "--git-dir=.",
        "fetch",
        "--update-head-ok",
        p.src,
        "refs/heads/main:refs/heads/main"
      );
      renameSync(path.join(p.src, ".git"), path.join(world.home, "moved.git"));
    } else {
      renameSync(path.join(p.src, ".git"), path.join(world.root, ".git"));
      world.git(world.root, "add", "-u");
      world.git(world.root, "add", "upstream/service");
      world.git(world.root, "commit", "-m", "Move starter under upstream");
    }

    for (const placeholder of [false, true]) {
      if (placeholder) {
        mkdirSync(path.join(p.src, ".git"));
      }

      const plan = world.cli(p.project, "plan", "--save", p.saved, "--agent");

      expect(plan.status).toBe(6);
      expect(plan.stdout).toContain("SOURCE_UNAVAILABLE");
      expect(existsSync(p.saved)).toBeFalsy();
      expect(p.update("--yes").status).toBe(6);
      expect(p.checkout()).toStrictEqual(state);
    }
  }
);

test("a recovery digest covers bytes past the Git response limit", ({
  world,
}) => {
  const p = setup(world);
  const state = p.checkout();
  p.upstream("other", 2);

  const restore = world.interceptGit(`
if [ "$1" = diff ] && [ "$4" = --binary ]; then
  dd if=/dev/zero bs=1048576 count=65 2>/dev/null
  if [ -f "$HOME/trailer" ]; then printf 'changed'; fi
fi`);

  try {
    expect(p.update("--yes", "--allow-conflicts", "--json").stdout).toContain(
      "pending_conflict"
    );

    writeFileSync(path.join(world.home, "trailer"), "changed");

    expect(p.update("--abort").status).toBe(5);

    unlinkSync(path.join(world.home, "trailer"));

    expect(p.update("--abort").status).toBe(0);
    expect(p.checkout()).toStrictEqual(state);
  } finally {
    restore();
  }
});

test("Git recognizes a bare source even when an empty .git directory is present", ({
  world,
}) => {
  const { src } = setup(world);
  const bare = path.join(world.root, "mirror.git");
  world.git(world.root, "clone", "--bare", src, bare);
  mkdirSync(path.join(bare, ".git"));

  expect(world.git(bare, "rev-parse", "--is-bare-repository")).toBe("true");

  const generated = world.cli(
    world.root,
    "init",
    bare,
    "mirror-copy",
    "--yes",
    "--agent"
  );

  expect(generated.status).toBe(0);
  expect(
    readFileSync(path.join(world.root, "mirror-copy", "service"), "utf-8")
  ).toBe(text("starter", 1));
});
