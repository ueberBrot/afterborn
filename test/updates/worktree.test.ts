import {
  chmodSync,
  unlinkSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { AFTERBORN } from "../support/build-afterborn.ts";
import { parseReply } from "../support/protocol.ts";
import { checkTrace } from "../support/trace.ts";
import { test } from "../support/world.ts";
import { setup, text } from "./project.ts";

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
