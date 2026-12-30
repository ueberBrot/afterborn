import { hash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";
import { z } from "zod";

import { checkTrace } from "../support/trace.ts";
import type { World } from "../support/world.ts";
import { test } from "../support/world.ts";

const directory = (folder: string) =>
  mkdirSync(folder, { mode: 0o700, recursive: true });

const setup = (world: World) => {
  const { root, git, cli, env } = world;
  const cache = path.join(root, "private");
  Object.assign(env, { AFTERBORN_CACHE_DIR: cache });

  const run = (...args: string[]) => cli(root, "cache", ...args, "--agent");
  const entry = path.join(cache, "git-v1", "1".repeat(64));
  const old = "a".repeat(32);
  const current = "b".repeat(32);
  const staging = path.join(entry, `.incoming-${current}`);
  const pointer = path.join(entry, "current");

  const create = (id: string) => {
    const candidate = path.join(entry, id);
    directory(candidate);
    git(
      root,
      "init",
      "--bare",
      "-b",
      "main",
      path.join(candidate, "repository")
    );
    writeFileSync(path.join(candidate, "generation"), id);
    writeFileSync(path.join(candidate, ".reader.lock"), "");
    writeFileSync(pointer, id);
    writeFileSync(path.join(entry, ".lock.lock"), "");
  };

  return {
    run,
    entry,
    pointer,
    current,
    old,
    staging,
    create,
    cache,
  };
};

test("pruning superseded generations matches the cache model and protects accepted outputs", ({
  world,
}) => {
  const { run, entry, pointer, current, old, staging, create, cache } =
    setup(world);

  expect(run("info").stdout).toContain('"areas":[]');
  expect(existsSync(cache)).toBeFalsy();
  expect(run("prune").status).toBe(2);
  expect(run("prune", "--dry-run", "--yes").status).toBe(2);

  const retained = path.join(cache, "pristine-v1", "pinned");
  directory(path.dirname(retained));
  writeFileSync(retained, "pristine");
  create(old);
  const trace: string[] = [];

  const record = (action: string) => {
    const out = run("info");

    const info = z
      .object({
        result: z.object({ current: z.literal(1), busy: z.literal(0) }),
      })
      .parse(JSON.parse(out.stdout));

    expect(out.status).toBe(0);
    expect(out.stdout).not.toContain(entry);

    const key = readFileSync(pointer, "utf-8");
    trace.push(
      JSON.stringify({
        action: `Cache::${action}`,
        state: {
          current: key === current ? 2 : info.result.current,
          retained: existsSync(path.join(entry, old)),
          partial: !existsSync(path.join(entry, key, "repository", "HEAD")),
          incoming: existsSync(staging),
          readers: info.result.busy,
        },
      })
    );
  };

  record("init");
  directory(staging);
  record("fill");

  expect(run("prune", "--yes").stdout).toContain('"removed":0');

  record("inspect");
  renameSync(staging, path.join(world.root, "failed"));
  record("fail");
  directory(staging);
  record("fill");
  renameSync(staging, path.join(entry, current));
  create(current);
  record("publish");
  const dry = run("prune", "--dry-run");

  expect(dry.stdout).toContain('"candidates":1');
  expect(dry.stdout).toContain('"removed":0');
  expect(dry.stdout).toMatch(/"reclaimableBytes":[1-9]/u);

  record("inspect");

  expect(run("prune", "--yes").stdout).toContain('"removed":1');

  record("prune");

  expect(run("prune", "--yes").stdout).toContain('"removed":0');

  record("inspect");

  expect(readFileSync(retained, "utf-8")).toBe("pristine");

  checkTrace(world, trace, "cache", "fill,fail,publish,inspect,prune");
});

test("unrecognized generations, symlinks and corrupted pointers are never pruned", ({
  world,
}) => {
  const { run, old, current, entry, create, pointer } = setup(world);
  create(old);
  create(current);
  const stale = path.join(entry, old);
  writeFileSync(path.join(stale, "generation"), "wrong marker");

  expect(run("prune", "--yes").stdout).toContain('"removed":0');
  expect(existsSync(stale)).toBeTruthy();

  writeFileSync(path.join(stale, "generation"), current);

  expect(run("prune", "--yes").stdout).toContain('"removed":0');
  expect(existsSync(stale)).toBeTruthy();

  const unrelated = path.join(world.root, "unrelated");
  directory(unrelated);
  writeFileSync(path.join(unrelated, "generation"), "c".repeat(32));
  symlinkSync(unrelated, path.join(entry, "c".repeat(32)));

  expect(run("prune", "--yes").stdout).toContain("CACHE_ACCESS");
  expect(existsSync(path.join(unrelated, "generation"))).toBeTruthy();

  writeFileSync(pointer, "../../bad");

  expect(run("prune", "--yes").stdout).toContain("CACHE_ACCESS");
  expect(existsSync(path.join(entry, current))).toBeTruthy();
});

test.for(["repository", "repository/objects", "repository/objects/pack"])(
  "a current copy linked through %s cannot trigger deletion of its own target",
  (folder, { world }) => {
    const { entry, old, current, create, run } = setup(world);
    create(old);
    create(current);
    const link = path.join(entry, current, folder);
    renameSync(link, `${link}.saved`);
    symlinkSync(path.join(entry, old, folder), link);

    expect(run("prune", "--yes").stdout).toContain("CACHE_ACCESS");
    expect(
      existsSync(path.join(entry, old, "repository", "HEAD"))
    ).toBeTruthy();
  }
);

if (process.platform === "linux") {
  test("maintenance rejects a generation containing a non-UTF-8 file before deleting anything", ({
    world,
  }) => {
    const { entry, old, current, create, run } = setup(world);
    create(old);
    create(current);

    const file = Buffer.concat([
      Buffer.from(`${entry}/${old}/bad`),
      Buffer.from([255]),
    ]);

    writeFileSync(file, "unknown");

    expect(run("prune", "--dry-run").stdout).toContain("CACHE_ACCESS");
    expect(run("prune", "--yes").stdout).toContain("CACHE_ACCESS");
    expect(existsSync(file)).toBeTruthy();
  });
}

test("maintenance rejects a parent segment before normalizing the cache root", ({
  world,
}) => {
  const { entry, old, current, create, run, cache } = setup(world);
  create(old);
  create(current);
  Object.assign(world.env, { AFTERBORN_CACHE_DIR: `${cache}/child/..` });

  expect(run("prune", "--yes").stdout).toContain("CACHE_ACCESS");
  expect(existsSync(path.join(entry, old, "generation"))).toBeTruthy();
});

test.for([
  "commondir",
  "objects/ab",
  "objects/pack/live.pack",
  "refs/heads/shared",
])(
  "a current repository referencing %s in an earlier generation blocks cleanup",
  (child, { world }) => {
    const { entry, old, current, create, run } = setup(world);
    create(old);
    create(current);
    const previous = path.join(entry, old, "repository");
    const active = path.join(entry, current, "repository");
    const link = path.join(active, child);

    if (child === "commondir") {
      writeFileSync(link, `${previous}\n`);
    } else {
      symlinkSync(path.join(previous, child), link);
    }

    expect(run("prune", "--dry-run").stdout).toContain("CACHE_ACCESS");
    expect(run("prune", "--yes").stdout).toContain("CACHE_ACCESS");
    expect(existsSync(path.join(previous, "HEAD"))).toBeTruthy();
  }
);

const snapshot = (world: World, raw: string) => {
  const { cli, root, env } = world;
  const cache = path.join(root, "cache");
  const input = path.join(root, "source");
  const project = path.join(root, "project");
  const clone = path.join(root, "clone");
  const rules = path.join(root, "owners.toml");
  directory(input);
  Object.assign(env, {
    AFTERBORN_CACHE_DIR: cache,
    SSH_AUTH_SOCK: path.join(root, "agent"),
  });
  writeFileSync(path.join(input, "tools"), raw);
  writeFileSync(
    rules,
    '[[owners]]\nsource="app"\npath="tools"\nstrategy="append-unique"\n'
  );

  const init = () => {
    const created = cli(
      root,
      "init",
      input,
      project,
      "--owners",
      rules,
      "--yes",
      "--agent"
    );

    expect(created).toMatchObject({ status: 0 });

    const pristine = path.join(cache, "pristine-v1");
    const [id] = z.tuple([z.string()]).parse(readdirSync(pristine));

    return path.join(pristine, id);
  };

  const check = () => cli(clone, "check", "--frozen", "--agent");

  return { input, project, clone, init, check };
};

test("frozen checks combine Git and verified cached inputs across agent restarts within one context", ({
  world,
}) => {
  const { root, git, env } = world;
  Object.assign(env, { AFTERBORN_GIT_CONTEXT: "team" });
  const { input, project, clone, init, check } = snapshot(world, "a\na\n");
  writeFileSync(path.join(input, "ordinary"), "in Git");
  const folder = init();
  const raw = git(project, "hash-object", path.join(input, "tools"));
  const ordinary = git(project, "rev-parse", "HEAD:ordinary");
  git(root, "clone", "--no-local", project, clone);
  renameSync(input, path.join(root, "unavailable"));
  unlinkSync(path.join(folder, ordinary));
  Object.assign(env, { SSH_AUTH_SOCK: path.join(root, "replacement") });

  expect(check()).toMatchObject({ status: 0 });

  Object.assign(env, { AFTERBORN_GIT_CONTEXT: "different" });

  expect(check().stdout).toContain("BASE_UNAVAILABLE");

  Object.assign(env, { AFTERBORN_GIT_CONTEXT: "team" });
  writeFileSync(path.join(folder, raw), "b\nb\n");

  expect(check().stdout).toContain("BASE_UNAVAILABLE");
});

test("local snapshots survive socket rotation without a Git context", ({
  world,
}) => {
  const { root, git, env } = world;
  const { input, project, clone, init, check } = snapshot(world, "a\na\n");
  init();
  git(root, "clone", "--no-local", project, clone);
  renameSync(input, path.join(root, "unavailable"));
  Object.assign(env, { SSH_AUTH_SOCK: path.join(root, "replacement") });

  expect(check()).toMatchObject({ status: 0 });
});

test("a legacy socket partition supplies only matching locked blobs to the stable cache", ({
  world,
}) => {
  const { root, git, home, env } = world;
  Object.assign(env, { AFTERBORN_GIT_CONTEXT: "team" });
  const { input, project, clone, init, check } = snapshot(world, "a\na\n");
  const folder = init();
  const raw = git(project, "hash-object", path.join(input, "tools"));

  const key = [
    "afterborn-cache-v1",
    '["../source"]',
    `HOME=${home}`,
    "XDG_CONFIG_HOME=",
    "GIT_CONFIG_GLOBAL=/dev/null",
    `SSH_AUTH_SOCK=${root}/agent`,
    "AFTERBORN_GIT_CONTEXT=team",
    "",
  ].join("\0");

  const legacy = path.join(path.dirname(folder), hash("sha256", key));
  renameSync(folder, legacy);
  git(root, "clone", "--no-local", project, clone);
  renameSync(input, path.join(root, "unavailable"));
  Object.assign(env, { SSH_AUTH_SOCK: path.join(root, "unknown") });

  expect(check().stdout).toContain("BASE_UNAVAILABLE");

  Object.assign(env, { SSH_AUTH_SOCK: path.join(root, "agent") });

  expect(check()).toMatchObject({ status: 0 });
  expect(readdirSync(folder)).toStrictEqual([raw]);

  Object.assign(env, { SSH_AUTH_SOCK: path.join(root, "replacement") });

  expect(check()).toMatchObject({ status: 0 });
});

test("directory snapshots include nested .afterborn paths and reserve controls at the destination root", ({
  world,
}) => {
  const { cli, root } = world;
  const src = path.join(root, "input");
  const dst = path.join(root, "project");
  const nested = path.join("docs", ".afterborn");
  directory(path.join(src, "docs"));
  writeFileSync(path.join(src, nested), "v1");

  expect(cli(root, "init", src, dst, "--yes").status).toBe(0);
  expect(readFileSync(path.join(dst, nested), "utf-8")).toBe("v1");

  writeFileSync(path.join(src, nested), "v2");

  expect(cli(dst, "outdated", "--fail-on-update").status).toBe(3);

  writeFileSync(path.join(src, ".afterborn"), "nested control");

  expect(
    cli(root, "init", src, "bad", "--dry-run", "--agent").stdout
  ).toContain("CONTROL_COLLISION");
  expect(cli(root, "init", src, "ok", "--dest", "app", "--yes").status).toBe(0);
  expect(readFileSync(path.join(root, "ok/app/.afterborn"), "utf-8")).toBe(
    "nested control"
  );
});

test("historical directory recovery accepts the old omission only for the exact locked snapshot", ({
  world,
}) => {
  const { root, git, env } = world;
  const { input, project, clone, init, check } = snapshot(world, "a\na\n");
  init();
  git(root, "clone", "--no-local", project, clone);
  Object.assign(env, { AFTERBORN_CACHE_DIR: path.join(root, "cold") });
  directory(path.join(input, "docs"));
  writeFileSync(path.join(input, "docs/.afterborn"), "previously ignored");

  expect(check()).toMatchObject({ status: 0 });

  Object.assign(env, { AFTERBORN_CACHE_DIR: path.join(root, "another") });
  writeFileSync(path.join(input, "tools"), "b\nb\n");

  expect(check().stdout).toContain("BASE_UNAVAILABLE");
});

test("cold recovery selects the locked native snapshot before expanding a previously ignored template", ({
  world,
}) => {
  const { root, git, env, cli } = world;
  const { input, project, clone, init, check } = snapshot(world, "a\na\n");
  writeFileSync(path.join(input, "afterborn.template.toml"), "format=1\n");
  init();
  git(root, "clone", "--no-local", project, clone);
  Object.assign(env, { AFTERBORN_CACHE_DIR: path.join(root, "cold") });
  const ignored = path.join(input, "docs/.afterborn");
  directory(ignored);
  writeFileSync(path.join(ignored, "note.ab"), "{{ missing }}");

  expect(check()).toMatchObject({ status: 0 });
  expect(cli(clone, "plan", "--agent").stdout).toContain("UNKNOWN_VARIABLE");

  Object.assign(env, { AFTERBORN_CACHE_DIR: path.join(root, "another") });
  writeFileSync(path.join(input, "tools"), "b\nb\n");

  expect(check().stdout).toContain("BASE_UNAVAILABLE");
});

test.for(["plain", "native"])(
  "a locked %s snapshot can omit an unreadable .afterborn file only during recovery",
  { skip: process.getuid?.() === 0 },
  (renderer, { world }) => {
    const { root, git, env, cli } = world;
    const { input, project, clone, init, check } = snapshot(world, "a\na\n");

    if (renderer === "native") {
      writeFileSync(path.join(input, "afterborn.template.toml"), "format=1\n");
    }

    init();
    git(root, "clone", "--no-local", project, clone);
    Object.assign(env, { AFTERBORN_CACHE_DIR: path.join(root, "cold") });
    directory(path.join(input, "docs"));
    writeFileSync(path.join(input, "docs/.afterborn"), "unreadable", {
      mode: 0,
    });

    expect(check()).toMatchObject({ status: 0 });
    expect(cli(clone, "plan", "--agent").stdout).toContain("IO_ERROR");

    Object.assign(env, { AFTERBORN_CACHE_DIR: path.join(root, "another") });
    writeFileSync(path.join(input, "tools"), "b\nb\n");

    expect(check().stdout).toContain("BASE_UNAVAILABLE");
  }
);

test("Git root aliases use the repository spelling and never select a different directory", ({
  world,
}) => {
  const { root, cli, git } = world;
  const source = path.join(root, "Starter");
  const alias = path.join(root, "starter");
  git(root, "init", "-b", "main", source);
  writeFileSync(path.join(source, "file"), "original");
  world.commitAll(source, "seed");

  const same = existsSync(alias);

  expect(
    cli(root, "init", same ? alias : source, "other", "--yes").status
  ).toBe(0);
  expect(
    readFileSync(path.join(root, "other/afterborn.toml"), "utf-8")
  ).toContain('repo = "../Starter"');

  const sibling = same ? path.join(root, "different") : alias;
  git(root, "clone", "--no-local", source, sibling);
  git(sibling, "config", "core.worktree", source);

  expect(cli(root, "init", sibling, "wrong", "--dry-run").status).toBe(6);

  const child = path.join(source, "child");
  directory(path.join(child, ".git"));

  expect(cli(root, "init", child, "nested", "--dry-run").status).toBe(6);
});
