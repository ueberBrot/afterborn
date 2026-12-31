import {
  renameSync,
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

import { test } from "../support/world.ts";
import { setup, text } from "./project.ts";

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
