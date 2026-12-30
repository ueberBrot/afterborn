import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";

const service = (name: string, version: number) => `name=${name}
kind=backend
language=Blood
version=${version}
`;

const write = (dir: string, name: string, text: string) => {
  writeFileSync(path.join(dir, name), text);
};

const project = (world: World) => {
  const { root, git, cli } = world;
  const upstream = path.join(root, "starter");
  const dst = path.join(root, "existing");

  const read = (name: string) => readFileSync(path.join(dst, name), "utf-8");

  const { commitAll: commit } = world;

  git(root, "init", "-b", "main", upstream);
  git(root, "init", "-b", "local", dst);
  write(upstream, "config", service("starter", 1));
  write(upstream, "obsolete", "old\n");
  const base = commit(upstream, "version 1");
  git(upstream, "tag", "v1.0.0", base);
  write(upstream, "config", service("starter", 2));
  commit(upstream, "version 2");
  write(dst, "config", service("mine", 1));
  write(dst, "notes", "preserve\n");
  const before = commit(dst, "independent history");

  const adopt = (...args: string[]) =>
    cli(dst, "adopt", upstream, "--agent", ...args);

  return { base, dst, before, adopt, read };
};

test.for(["tag", "commit"])(
  "adopt an earlier %s without recreating any local paths, then update normally",
  (kind, { world }) => {
    const { git, cli, root } = world;
    const { dst, base, before, read, adopt } = project(world);
    const ref = kind === "tag" ? "v1.0.0" : base;
    const args = ["--base", ref];

    const snapshot = () => [
      git(dst, "rev-parse", "HEAD"),
      git(dst, "write-tree"),
      git(dst, "show-ref"),
      git(dst, "status", "--porcelain"),
    ];

    const clean = snapshot();
    const proposal = adopt(...args, "--dry-run");

    expect(proposal).toMatchObject({ status: 0 });
    expect(proposal.stdout).toContain(base);
    expect(proposal.stdout).toContain('"path":"config","local":"edited"');
    expect(proposal.stdout).toContain('"path":"obsolete","local":"deleted"');
    expect(adopt(...args, "--dry-run", "--review", before).stdout).toContain(
      "STALE_PLAN"
    );
    expect(JSON.parse(proposal.stdout)).toMatchObject({
      nextActions: [{ argv: ["afterborn", "guide", "adoption", "--json"] }],
    });
    expect(snapshot()).toStrictEqual(clean);
    expect(adopt(...args).stdout).toContain("CONFIRMATION_REQUIRED");
    expect(snapshot()).toStrictEqual(clean);
    expect(adopt(...args, "--yes")).toMatchObject({ status: 0 });
    expect(git(dst, "status", "--porcelain")).toBe("");
    expect(git(dst, "rev-parse", "HEAD^")).toBe(before);
    expect(git(dst, "diff", "--name-only", before, "HEAD")).toBe(
      "afterborn.lock\nafterborn.toml"
    );
    expect(read("config")).toBe(service("mine", 1));
    expect(read("afterborn.lock")).toContain(base);
    expect(adopt(...args, "--yes").stdout).toContain("ALREADY_MANAGED");

    const other = path.join(root, "other");
    git(root, "clone", "--no-local", dst, other);

    expect(cli(other, "check", "--frozen", "--json")).toMatchObject({
      status: 0,
    });
    expect(cli(other, "update", "--yes", "--json")).toMatchObject({
      status: 0,
    });
    expect(readFileSync(path.join(other, "config"), "utf-8")).toBe(
      service("mine", 2)
    );
    expect(readFileSync(path.join(other, "notes"), "utf-8")).toBe("preserve\n");
    expect(existsSync(path.join(other, "obsolete"))).toBeFalsy();
  }
);

test("snapshot adoption retains the independent pristine bytes while the directory changes", ({
  world,
}) => {
  const { root, cli } = world;
  const { dst, read } = project(world);
  const snapshot = path.join(root, "pristine");
  mkdirSync(snapshot);
  write(snapshot, "config", service("generated", 1));
  write(snapshot, "cookiecutter.json", "{}");

  expect(
    cli(dst, "adopt", "--snapshot", snapshot, "--yes", "--agent")
  ).toMatchObject({ status: 0 });
  expect(read("config")).toBe(service("mine", 1));
  expect(read("afterborn.toml")).toContain('kind = "directory"');
  expect(read("afterborn.toml")).toContain('renderer = "plain"');

  write(snapshot, "config", service("generated", 2));

  expect(cli(dst, "check", "--frozen").status).toBe(0);
  expect(cli(dst, "update", "--yes", "--agent")).toMatchObject({ status: 0 });
  expect(read("config")).toBe(service("mine", 2));
});

test("recipe adoption keeps source identity and requires a deliberate choice of historical inputs", ({
  world,
}) => {
  const { root, cli, git } = world;
  const { dst, adopt, before, read } = project(world);
  const recipe = path.join(root, "seed.toml");
  write(
    root,
    "seed.toml",
    `format=1
[questions.title]
default="orders"
[[replace]]
paths=["config"]
literal="starter"
value="{{ title }}"
`
  );
  const args = ["--base", "v1.0.0", "--recipe", recipe, "--yes"];

  expect(adopt(...args).stdout).toContain("BASE_ANSWERS");
  expect(git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(adopt(...args, "--data", "title=original")).toMatchObject({
    status: 0,
  });
  expect(git(dst, "diff", "--name-only", before, "HEAD")).toBe(
    "afterborn.lock\nafterborn.toml\nrecipes/seed.toml"
  );
  expect(read("afterborn.lock")).toContain("original");
  expect(cli(dst, "update", "--yes")).toMatchObject({ status: 0 });
  expect(read("config")).toBe(service("mine", 2));
});

test("adoption refuses unknown, moving or implicit bases and never takes over existing control files", ({
  world,
}) => {
  const { git } = world;
  const { dst, adopt, before, read } = project(world);

  expect(adopt("--yes").status).toBe(2);

  for (const base of ["main", "HEAD", "refs/heads/main", "unknown"]) {
    expect(adopt("--base", base, "--yes").stdout).toContain("UNKNOWN_REF");
  }

  expect(git(dst, "status", "--porcelain")).toBe("");

  write(dst, "config", "dirty");

  expect(adopt("--base", "v1.0.0", "--yes").stdout).toContain("DIRTY");
  expect(read("config")).toBe("dirty");

  write(dst, "afterborn.toml", "mine");

  expect(adopt("--base", "v1.0.0", "--yes").stdout).toContain(
    "ALREADY_MANAGED"
  );
  expect(git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(read("afterborn.toml")).toBe("mine");
  expect(existsSync(path.join(dst, "afterborn.lock"))).toBeFalsy();
});

test("adoption remembers the tracking tag when its initial value equals the supplied commit", ({
  world,
}) => {
  const { base, dst, adopt } = project(world);
  const { git, cli, root } = world;

  expect(
    adopt("--base", base, "--ref", "refs/tags/v1.0.0", "--yes")
  ).toMatchObject({ status: 0 });

  const before = git(dst, "rev-parse", "HEAD");
  git(path.join(root, "starter"), "tag", "-f", "v1.0.0", "HEAD");
  const step = cli(dst, "update", "--yes", "--agent");

  expect(step.stdout).toContain("REVISION_REVIEW");
  expect(git(dst, "rev-parse", "HEAD")).toBe(before);
});

test("snapshot validation happens before remote repository access", ({
  world,
}) => {
  const { dst } = project(world);

  const response = world.cli(
    dst,
    "adopt",
    "--snapshot",
    "https://example.invalid/template.git",
    "--offline",
    "--dry-run",
    "--json"
  );

  expect(response.status).toBe(2);
  expect(response.stdout).toContain("USAGE");
});
