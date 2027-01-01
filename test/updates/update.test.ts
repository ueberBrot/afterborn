import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { parseReply } from "../support/protocol.ts";
import { answerInTerminal } from "../support/terminal.ts";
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

test("a conflicting update in a terminal asks once before it starts", ({
  world,
}) => {
  const p = setup(world);
  p.upstream("conflict", 2);
  const question = "Start the update and resolve the conflicts yourself?";
  const state = p.checkout();

  expect(p.update().stdout + p.update().stderr).not.toContain(question);
  expect(p.update("--yes").status).toBe(4);

  const declined = answerInTerminal(world, p.project, "", "update");

  expect(declined.stdout).toContain(question);
  expect(declined.stdout).toContain("Cancelled.");
  expect(p.checkout()).toStrictEqual(state);

  const accepted = answerInTerminal(world, p.project, "y", "update");

  expect(accepted.stdout).toContain("Pending update");
  expect(accepted.stdout).not.toContain("Apply these changes?");

  const blocked = p.update("--yes").stderr;

  expect(blocked).toContain("BUSY");
  expect(blocked).toContain("afterborn update --abort");
  expect(p.update("--abort").status).toBe(0);
  expect(p.checkout()).toStrictEqual(state);
});

test("a plan warns about changed Git hooks and replaces an older plan file", ({
  world,
}) => {
  const p = setup(world);
  const { cli, git, root } = world;
  const save = path.join(root, "review.json");
  const plan = () => cli(p.project, "plan", "--save", save, "--agent");
  mkdirSync(path.join(p.src, ".husky"));
  writeFileSync(path.join(p.src, ".husky/pre-commit"), "npm test\n");
  p.upstream("maintainer", 2);

  expect(JSON.parse(plan().stdout)).toMatchObject({ diagnostics: [] });

  git(p.project, "config", "core.hooksPath", ".husky/_");

  expect(JSON.parse(plan().stdout)).toMatchObject({
    diagnostics: [{ code: "HOOKS_CHANGED", severity: "warning" }],
  });

  const older = readFileSync(save, "utf-8");
  p.upstream("conflict", 3);

  expect(plan().status).toBe(4);
  expect(readFileSync(save, "utf-8")).not.toBe(older);
  expect(statSync(save).mode % 0o1000).toBe(0o600);

  writeFileSync(save, "my notes\n");

  expect(plan().stdout).toContain("PLAN_EXISTS");
  expect(readFileSync(save, "utf-8")).toBe("my notes\n");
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
