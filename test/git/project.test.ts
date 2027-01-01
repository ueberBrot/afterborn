import {
  chmodSync,
  existsSync,
  renameSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  accessSync,
  constants,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { test } from "../support/world.ts";

test.for(["tool", "tool/file", "tool/another"])(
  "protects nested history when the parent tracks its contents and upstream writes %s",
  (incoming, { world }) => {
    const { root, git, cli, commitAll } = world;
    const src = path.join(root, "starter");
    const project = path.join(root, "generated");
    const child = path.join(project, "tool");
    git(root, "init", "-b", "main", src);
    mkdirSync(path.join(src, "tool"));
    writeFileSync(path.join(src, "tool/file"), "original");
    commitAll(src, "Track the directory");

    expect(cli(root, "init", src, project, "--yes").status).toBe(0);

    git(child, "init", "-b", "main");
    const nested = commitAll(child, "Independent history");
    const original = git(project, "rev-parse", "HEAD");

    if (incoming === "tool") {
      renameSync(path.join(src, "tool"), path.join(root, "old"));
    }

    writeFileSync(path.join(src, incoming), "incoming");
    commitAll(src, "Change the template");
    const plan = cli(project, "plan");
    const update = cli(project, "update", "--yes");

    expect(plan.status).toBe(5);
    expect(plan.stderr).toContain("UNTRACKED_COLLISION");
    expect(update.status).toBe(5);
    expect(update.stderr).toContain("UNTRACKED_COLLISION");
    expect(git(project, "rev-parse", "HEAD")).toBe(original);
    expect(git(child, "rev-parse", "HEAD")).toBe(nested);
    expect(git(child, "status", "--porcelain")).toBe("");
  }
);

test.for(["sha1", "sha256"])(
  "installs a committed %s subtree with independent history",
  (format, { world }) => {
    const { cli, git, root } = world;
    const src = path.join(root, "starter");
    const subtree = path.join(src, "example");
    const dst = path.join(root, "orders");
    const clean = path.join(root, "second");
    git(root, "init", "-b", "main", `--object-format=${format}`, src);
    mkdirSync(subtree);
    writeFileSync(path.join(src, "not-copied"), "top");
    writeFileSync(path.join(subtree, "a\tb.jinja"), "{{ keep }}\n");
    writeFileSync(path.join(subtree, "run me"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(path.join(subtree, "-bin"), Buffer.from([0, 1, 254, 255]));
    symlinkSync("-bin", path.join(subtree, "alias"));
    world.commitAll(src, "template");
    git(src, "tag", "v3.0.0");
    writeFileSync(path.join(subtree, "a\tb.jinja"), "working");
    git(src, "commit", "-am", "new major");
    git(src, "tag", "v4.0.0");

    const args = [
      "init",
      src,
      dst,
      "--subdir",
      "example",
      "--version-range",
      "^3.0.0",
      "--json",
    ];

    const dry = cli(root, ...args, "--dry-run");

    expect(dry.status).toBe(0);
    expect(existsSync(dst)).toBeFalsy();
    expect(cli(root, ...args).status).toBe(5);

    const init = cli(root, ...args, "--yes");

    expect(init.status).toBe(0);
    expect(git(dst, "rev-list", "--count", "HEAD")).toBe("1");
    expect(git(dst, "remote")).toBe("");
    expect(git(dst, "rev-parse", "--show-object-format")).toBe(format);
    expect(readFileSync(path.join(dst, "a\tb.jinja"), "utf-8")).toBe(
      "{{ keep }}\n"
    );
    expect(readFileSync(path.join(dst, "-bin"))).toStrictEqual(
      Buffer.from([0, 1, 254, 255])
    );
    expect(readlinkSync(path.join(dst, "alias"))).toBe("-bin");

    accessSync(path.join(dst, "run me"), constants.X_OK);

    expect(existsSync(path.join(dst, "not-copied"))).toBeFalsy();
    expect(cli(dst, "list").stdout).toContain("refs/tags/v3.0.0");
    expect(cli(dst, "explain", "alias").stdout).toContain("app");
    expect(
      readFileSync(path.join(dst, "afterborn.lock"), "utf-8")
    ).not.toContain(root);

    writeFileSync(path.join(dst, "a\tb.jinja"), "customized");
    git(dst, "commit", "-am", "local customization");
    git(root, "clone", "--no-local", dst, clean);
    renameSync(src, path.join(root, "unavailable"));

    expect(cli(clean, "check", "--frozen").status).toBe(0);

    writeFileSync(path.join(clean, "afterborn.lock"), "tampered");

    expect(cli(clean, "check", "--frozen").status).toBe(3);
  }
);

test("can use a bare remote or an ordinary directory", ({ world }) => {
  const { cli, git, root } = world;
  mkdirSync(path.join(root, "dir"));
  writeFileSync(path.join(root, "dir", "note"), "local");

  expect(cli(root, "init", "dir", "first", "--yes").status).toBe(0);
  expect(cli(path.join(root, "first"), "check", "--frozen").status).toBe(0);

  git(root, "init", "-b", "main", "dir");
  world.commitAll(path.join(root, "dir"), "seed");
  git(path.join(root, "dir"), "worktree", "add", "-b", "linked", "../linked");

  expect(cli(root, "init", "linked", "from-link", "--yes").status).toBe(0);
  expect(readFileSync(path.join(root, "from-link", "note"), "utf-8")).toBe(
    "local"
  );

  git(root, "clone", "--bare", "dir", "bare.git");
  world.env.GIT_CONFIG_GLOBAL = path.join(world.home, "bare-policy");
  writeFileSync(
    world.env.GIT_CONFIG_GLOBAL,
    "[safe]\n  bareRepository = explicit\n"
  );

  expect(cli(root, "init", "bare.git", "second", "--yes").status).toBe(0);
  expect(readFileSync(path.join(root, "second", "note"), "utf-8")).toBe(
    "local"
  );
});

test("init explains how to name the current directory from its parent", ({
  world,
}) => {
  const { cli, root } = world;
  const dst = path.join(root, "orders");
  const src = path.join(root, "starter");
  mkdirSync(dst);
  mkdirSync(src);
  writeFileSync(path.join(src, "config"), "generated");
  const denied = cli(dst, "init", "../starter", ".", "--yes", "--agent");

  const fix: unknown = expect.stringContaining(
    "afterborn init ./starter ./orders"
  );

  expect(denied.status).toBe(5);
  expect(JSON.parse(denied.stdout)).toMatchObject({
    diagnostics: [
      {
        code: "UNSAFE_PATH",
        fix,
      },
    ],
    nextActions: [{ argv: ["afterborn", "help", "init", "--json"] }],
  });
  expect(existsSync(path.join(dst, ".git"))).toBeFalsy();
  expect(cli(root, "init", "./starter", "./orders", "--yes").status).toBe(0);
  expect(readFileSync(path.join(dst, "config"), "utf-8")).toBe("generated");
});

test("init names the exact path to correct and warns about uncommitted template changes", ({
  world,
}) => {
  const { cli, commitAll, git, root } = world;
  const src = path.join(root, "starter");
  git(root, "init", "-b", "main", src);
  writeFileSync(path.join(src, "config"), "committed");
  commitAll(src, "first");

  const init = (cwd: string, ...args: string[]) =>
    cli(cwd, "init", ...args).stderr;

  expect(init(root, "./starter")).toContain(
    "afterborn init ./starter ./my-app"
  );
  expect(init(src, src)).toContain("Name the new project");
  expect(init(root, "./missing", "./orders")).toContain(
    "There is no template at ./missing."
  );
  expect(init(root, "./starter", "./nope/orders")).toMatch(
    /nope"? does not exist/u
  );
  expect(init(root, "./starter", "./orders")).toContain("--dry-run");

  writeFileSync(path.join(src, "config"), "draft");
  const result = cli(root, "init", "./starter", "./orders", "--yes", "--json");

  expect(JSON.parse(result.stdout)).toMatchObject({
    diagnostics: [{ code: "UNCOMMITTED_SOURCE", severity: "warning" }],
  });
  expect(readFileSync(path.join(root, "orders/config"), "utf-8")).toBe(
    "committed"
  );
  expect(init(root, "./starter", "./orders", "--yes")).toContain(
    "already exists and is not empty."
  );
});

test("rejects an escaping link and preserves a preexisting destination", ({
  world,
}) => {
  const { cli, root } = world;
  const src = path.join(root, "dir");
  const dst = path.join(root, "existing");
  mkdirSync(src);
  mkdirSync(dst);
  symlinkSync("../outside", path.join(src, "unsafe"));
  const out = cli(root, "init", src, "new", "--yes", "--json");

  expect(out.status).toBe(5);
  expect(out.stdout).toContain("UNSAFE_PATH");
  expect(existsSync(path.join(root, "new"))).toBeFalsy();

  writeFileSync(path.join(dst, ".secret"), "preserve");

  const blocked = cli(root, "init", src, dst, "--yes", "--json");

  expect(blocked.status).toBe(5);
  expect(JSON.parse(blocked.stdout)).toMatchObject({
    diagnostics: [{ code: "DESTINATION_EXISTS" }],
  });
  expect(readFileSync(path.join(dst, ".secret"), "utf-8")).toBe("preserve");
});

test("refuses implicit worktree snapshots and nested bare mirrors", ({
  world,
}) => {
  const { root, git, cli } = world;
  const src = path.join(root, "starter");
  const tree = path.join(src, "app");
  git(root, "init", "-b", "main", src);
  mkdirSync(tree);
  writeFileSync(path.join(tree, "private"), "untracked");

  expect(cli(root, "init", tree, "out", "--yes").stderr).toContain(
    "NESTED_GIT"
  );

  const dir = path.join(root, "ordinary");
  mkdirSync(dir);
  git(dir, "init", "--bare", "mirror");

  expect(cli(root, "init", dir, "out", "--yes").stderr).toContain("NESTED_GIT");
  expect(existsSync(path.join(root, "out"))).toBeFalsy();
});

test("checks complete directory link chains", ({ world }) => {
  const { root, cli } = world;
  const src = path.join(root, "dir");
  mkdirSync(src);
  symlinkSync("b", path.join(src, "a"));

  expect(cli(root, "init", src, "out", "--yes").status).toBe(5);

  symlinkSync("a", path.join(src, "b"));

  expect(cli(root, "init", src, "out", "--yes").status).toBe(5);
  expect(existsSync(path.join(root, "out"))).toBeFalsy();
});

test("explains working, staged, deleted and mode-only changes to a literal option", ({
  world,
}) => {
  const { root, cli, git } = world;
  const dir = path.join(root, "dir");
  const out = path.join(root, "out");
  const name = "--quiet";
  mkdirSync(dir);
  writeFileSync(path.join(dir, name), "base");

  expect(cli(root, "init", dir, out, "--yes").status).toBe(0);

  const explain = () => cli(out, "explain", "--", name).stdout;

  expect(explain()).toContain("unchanged");

  const file = path.join(out, name);
  chmodSync(file, 0o755);
  git(out, "commit", "-am", "executable");

  expect(explain()).toContain("edited");

  chmodSync(file, 0o655);

  expect(git(out, "diff", "--summary")).toContain("100755 => 100644");
  expect(explain()).toContain("unchanged");

  chmodSync(file, 0o644);
  writeFileSync(file, "new");

  expect(explain()).toContain("edited");

  git(out, "add", "--", name);

  expect(explain()).toContain("edited");

  renameSync(file, path.join(out, "moved"));

  expect(explain()).toContain("deleted");
});

test("picks an explicitly requested prerelease and hashes semantic configuration", ({
  world,
}) => {
  const { root, cli, git } = world;
  const src = path.join(root, "git");
  const out = path.join(root, "out");
  git(root, "init", "-b", "main", src);
  writeFileSync(path.join(src, "data"), "hello\n");
  world.commitAll(src, "initial");
  git(src, "tag", "v1.2.3-rc.1");

  expect(
    cli(root, "init", src, out, "--version-range", "=1.2.3-rc.1", "--yes")
      .status
  ).toBe(0);
  expect(JSON.parse(cli(out, "list", "--json").stdout)).toMatchObject({
    result: { sources: [{ label: "refs/tags/v1.2.3-rc.1" }] },
  });

  const manifest = path.join(out, "afterborn.toml");
  writeFileSync(manifest, `# new comment\n${readFileSync(manifest, "utf-8")}`);
  const lock = path.join(out, "afterborn.lock");
  writeFileSync(lock, readFileSync(lock, "utf-8").replaceAll("\n", "\r\n"));

  expect(cli(out, "check", "--frozen").status).toBe(0);
});

test("refuses a corrupt or missing blob when the source can no longer restore it", ({
  world,
}) => {
  const { root, cli, git } = world;
  const dir = path.join(root, "dir");
  const out = path.join(root, "out");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "file"), "original");

  expect(cli(root, "init", dir, out, "--yes").status).toBe(0);

  const id = git(out, "rev-parse", "HEAD:file");
  const object = path.join(out, ".git", "objects", id.slice(0, 2), id.slice(2));
  writeFileSync(path.join(out, "file"), "custom");
  git(out, "commit", "-am", "developer");
  writeFileSync(path.join(dir, "file"), "upstream");
  chmodSync(object, 0o600);
  writeFileSync(object, "broken");

  expect(cli(out, "check", "--frozen").status).toBe(5);

  renameSync(object, path.join(root, "unavailable"));

  expect(cli(out, "check", "--frozen").status).toBe(5);

  writeFileSync(path.join(dir, "file"), "original");

  expect(cli(out, "check", "--frozen").status).toBe(0);
  expect(existsSync(object)).toBeFalsy();
});

test("uses physical parents before folding dot-dot and requires a commit identity", ({
  world,
}) => {
  const { root, cli } = world;
  const tree = path.join(root, "tree");
  mkdirSync(tree);
  writeFileSync(path.join(tree, "sample"), "sample");
  mkdirSync(path.join(root, "parent", "child"), { recursive: true });
  symlinkSync(path.join(root, "parent", "child"), path.join(root, "shortcut"));

  expect(cli(root, "init", tree, "shortcut/../out", "--yes").status).toBe(0);
  expect(existsSync(path.join(root, "parent", "out", "sample"))).toBeTruthy();
  expect(existsSync(path.join(root, "out"))).toBeFalsy();

  world.env.GIT_AUTHOR_EMAIL = "";
  world.env.GIT_COMMITTER_EMAIL = "";
  world.env.GIT_CONFIG_GLOBAL = path.join(world.home, "identity");
  writeFileSync(
    world.env.GIT_CONFIG_GLOBAL,
    "[user]\n  name = Fixture\n  email =\n"
  );

  expect(cli(root, "init", tree, "another", "--yes").status).toBe(6);
  expect(existsSync(path.join(root, "another"))).toBeFalsy();
});

test.for(["cat-file", "fast-import", "hash-object", "update-index"])(
  "handles interruption of piped git %s",
  (operation, { world }) => {
    const { root, git, cli } = world;
    const dir = path.join(root, "dir");
    git(root, "init", "-b", "main", dir);
    writeFileSync(path.join(dir, "name"), "test");

    if (operation === "hash-object" || operation === "fast-import") {
      for (let index = 0; index < 520; index += 1) {
        writeFileSync(path.join(dir, `entry-${index}`), "same");
      }
    }

    world.commitAll(dir, "base");

    const stop =
      operation === "update-index"
        ? "exit 130"
        : 'kill -INT "$PPID"; exec sleep 20';

    world.interceptGit(`if test "$1" = hash-object; then
  if test "$4" != --stdin; then exec git "$@"; fi
  head -c 4096 > "$HOME/first-block"
  if test "$(wc -c < "$HOME/first-block")" -lt 4096; then
    exec git "$@" < "$HOME/first-block"
  fi
  sleep 0.1
fi
if [ "$1" = "${operation}" ]; then ${stop}; fi`);
    const out = cli(root, "init", dir, "out", "--yes", "--json");

    expect(out.status).toBe(130);
    expect(out.stdout).toContain("INTERRUPTED");
    expect(existsSync(path.join(root, "out"))).toBeFalsy();
  }
);

test.for(["reserved", "absent"])(
  "leaves a concurrent arrival at a %s destination untouched",
  (initial, { world }) => {
    const { root, home, cli, env } = world;
    const dir = path.join(root, "input");
    const dest = path.join(root, "destination");
    mkdirSync(dir);
    writeFileSync(path.join(dir, "sample"), "starter");

    if (initial === "reserved") {
      mkdirSync(dest);
    }

    env.GIT_CONFIG_GLOBAL = path.join(home, "config");
    writeFileSync(env.GIT_CONFIG_GLOBAL, "[core]\n  hooksPath = ~/hooks\n");
    mkdirSync(path.join(home, "hooks"));
    writeFileSync(
      path.join(home, "hooks", "post-commit"),
      `#!/bin/sh
dest="$HOME/../destination"
if test -d "$dest"; then mv "$dest" "$HOME/earlier"; fi
mkdir "$dest"
`,
      { mode: 0o700 }
    );
    const result = cli(root, "init", dir, dest, "--yes");

    expect(result.stderr).toContain("DESTINATION_CHANGED");
    expect(existsSync(path.join(dest, ".git"))).toBeFalsy();
    expect(existsSync(dest)).toBeTruthy();
  }
);

test("keeps legacy control digests verifiable across a CRLF checkout", ({
  world,
}) => {
  const { root, git, cli } = world;
  const dir = path.join(root, "dir");
  const dst = path.join(root, "dest");
  const clone = path.join(root, "copy");
  mkdirSync(dir);
  mkdirSync(dst);
  writeFileSync(path.join(dir, "data"), "first\nsecond\n");
  writeFileSync(path.join(dir, "latin"), Buffer.from([99, 97, 102, 233, 10]));

  expect(cli(root, "init", dir, dst, "--yes").status).toBe(0);

  const admin = path.join(dst, "afterborn.lock");
  const legacy = git(dst, "rev-parse", "HEAD:afterborn.toml");
  const original = readFileSync(admin, "utf-8");

  const previous = original.replace(
    /"manifest": "[a-f0-9]+"/u,
    `"manifest": "${legacy}"`
  );

  expect(previous).not.toBe(original);

  writeFileSync(admin, previous);
  git(dst, "commit", "-am", "legacy control digest");
  git(root, "clone", "-c", "core.autocrlf=true", dst, clone);

  expect(readFileSync(path.join(clone, "data"), "utf-8")).toContain("\r\n");
  expect(cli(clone, "check", "--frozen").status).toBe(0);
  expect(cli(clone, "explain", "data").stdout).toContain("unchanged");
  expect(cli(clone, "explain", "latin").stdout).toContain("unchanged");

  git(clone, "update-index", "--assume-unchanged", "data");
  writeFileSync(path.join(clone, "data"), "edited\r\n");

  expect(cli(clone, "explain", "data").stdout).toContain("edited");
});

test("directory snapshots reject unresolved LFS pointers before publication", ({
  world,
}) => {
  const dir = path.join(world.root, "source");
  mkdirSync(dir);
  writeFileSync(
    path.join(dir, "binary"),
    `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize 123\n\n`
  );
  const out = world.cli(world.root, "init", dir, "out", "--yes");

  expect(out.stderr).toContain("LFS_POINTER");
  expect(existsSync(path.join(world.root, "out"))).toBeFalsy();
});

test.for(["sha1", "sha256"])(
  "batched %s objects preserve bytes, names, modes and split reads",
  (format, { world }) => {
    const { root, git, cli } = world;
    const from = path.join(root, "input");
    const to = path.join(root, "project");
    git(root, "init", "-b", "main", `--object-format=${format}`, from);

    for (let index = 0; index < 68; index += 1) {
      const suffix = index.toString().padStart(2, "0");
      writeFileSync(
        path.join(from, `piece-${suffix}`),
        Buffer.alloc(index === 31 ? 300_001 : index, index)
      );
    }

    const sample = Buffer.concat([
      Buffer.from("\0\nblob\nmark :1\ndata 0\n\nget-mark :1\ndone\n"),
      Buffer.alloc(8 * 1024 * 1024, 255),
    ]);

    writeFileSync(path.join(from, "framed-bytes"), sample.subarray(0, 128));
    const unusual = "--literal\tline\nbreak";
    writeFileSync(path.join(from, unusual), sample, { mode: 0o755 });
    symlinkSync("piece-33", path.join(from, "pointer"));
    world.commitAll(from, "multi-window input");

    expect(cli(root, "init", from, to, "--yes", "--agent").status).toBe(0);
    expect(readFileSync(path.join(to, unusual)).equals(sample)).toBeTruthy();

    accessSync(path.join(to, unusual), constants.X_OK);

    expect(readlinkSync(path.join(to, "pointer"))).toBe("piece-33");
    expect(git(to, "for-each-ref", "--format=%(refname)")).toBe(
      "refs/heads/main"
    );

    const inventory = (dir: string) =>
      git(dir, "ls-tree", "-rz", "HEAD")
        .split("\0")
        .filter((row) => !row.includes("\tafterborn."))
        .join("\0");

    expect(inventory(to)).toBe(inventory(from));
    expect(cli(to, "plan", "--offline", "--agent").stdout).toContain(
      '"changed":false'
    );
    expect(cli(to, "check", "--frozen").status).toBe(0);

    git(to, "fsck", "--no-reflogs", "--no-dangling");
  }
);

test("a valid-looking but incorrect object receipt cannot publish the destination", ({
  world,
}) => {
  const { root, cli } = world;
  const src = path.join(root, "src");
  mkdirSync(src);
  writeFileSync(path.join(src, "file"), "text");
  writeFileSync(path.join(src, "more"), "bytes");
  const fake = "a".repeat(40);
  world.interceptGit(`if [ "$1" = fast-import ];then
 cat >/dev/null
 printf '%s\\n' "${fake}" "${fake}"
 exit 0
fi`);
  const failed = cli(root, "init", src, "out", "--yes", "--agent");

  expect(failed.status).toBe(6);
  expect(failed.stdout).toContain("OBJECT_UNAVAILABLE");
  expect(existsSync(path.join(root, "out"))).toBeFalsy();
});

test.for(["stale", "trailing"])(
  "refuses %s batch output before publishing a tree",
  (fault, { world }) => {
    const { root, cli, git } = world;
    const src = path.join(root, "src");
    git(root, "init", "-b", "main", src);
    writeFileSync(path.join(src, "one"), "first");
    writeFileSync(path.join(src, "two"), "second");
    world.commitAll(src, "two blobs");
    world.interceptGit(`if [ "$1" = cat-file ] && [ "$2" = --batch-command ];then
  ${fault === "trailing" ? 'git "$@" && printf extra' : 'read -r first; read -r ignored; read -r flush; printf "%s\\n%s\\n%s\\n" "$first" "$first" "$flush" | git "$@"'}
  exit
fi`);
    const failed = cli(root, "init", src, "out", "--yes", "--agent");

    expect(failed.status).toBe(6);
    expect(failed.stdout).toContain("OBJECT_UNAVAILABLE");
    expect(existsSync(path.join(root, "out"))).toBeFalsy();
  }
);

test("a full input pipe preserves fast-import's interrupt exit before publication", ({
  world,
}) => {
  const { root, cli } = world;
  const input = path.join(root, "input");
  mkdirSync(input);

  for (const file of ["one", "two"]) {
    writeFileSync(path.join(input, file), Buffer.alloc(1024 * 1024, 1));
  }

  world.interceptGit(`if [ "$1" = fast-import ];then
 sleep 0.1
 sleep 40 </dev/null &
 exit 130
fi`);
  const failed = cli(root, "init", input, "output", "--yes", "--agent");

  expect(failed.status).toBe(130);
  expect(failed.stdout).toContain("INTERRUPTED");
  expect(existsSync(path.join(root, "output"))).toBeFalsy();
});
