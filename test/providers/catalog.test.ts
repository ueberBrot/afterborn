import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { test } from "../support/world.ts";

test("a team catalog resolves local and nested origins exactly once and keeps selection policy", ({
  world,
}) => {
  const { root, git, cli, env } = world;
  const team = path.join(root, "team");
  const catalog = path.join(team, "starters.toml");
  const src = path.join(team, "local");
  mkdirSync(team);
  git(team, "init", "-b", "main", src);
  mkdirSync(path.join(src, "service"));
  const file = path.join(src, "service", "index");

  const commit = (release: string) => {
    writeFileSync(file, release);
    world.commitAll(src, release);
    git(src, "tag", release);
  };

  writeFileSync(path.join(src, "other"), "hidden");
  commit("v1.0.0");
  commit("v2.0.0");
  writeFileSync(
    catalog,
    `format=1
[aliases]
backend="@service"
private="gl:team/code/services/internal"
[[templates]]
name="service"
repo="./local"
description="BILLING service"
renderer="plain"
version="^1.0"
subdir="service"
`
  );
  const run = (...args: string[]) => cli(root, ...args, "--agent");
  const entries = run("registry", "list", "--registry", catalog);

  expect(entries.stdout).toContain(
    "https://gitlab.com/team/code/services/internal"
  );
  expect(entries.stdout).toContain('"selector":""');
  expect(entries.stdout).toBe(
    run("registry", "list", "--registry", catalog).stdout
  );

  Object.assign(env, { AFTERBORN_REGISTRY: catalog });
  const results = run("search", "billing", "--offline");

  expect(results.stdout).toContain('"name":"backend"');
  expect(results.stdout).not.toContain("gitlab.com");
  expect(run("template", "inspect", "@service").status).toBe(0);

  const project = path.join(root, "backend");

  expect(run("init", "@backend", "--ref", "main", "--yes").stdout).toContain(
    "REGISTRY_POLICY"
  );
  expect(run("init", "@backend", "--subdir", ".", "--yes").stdout).toContain(
    "REGISTRY_POLICY"
  );
  expect(existsSync(project)).toBeFalsy();
  expect(run("init", "@backend", "--yes").status).toBe(0);

  const read = (name: string) =>
    readFileSync(path.join(project, name), "utf-8");

  expect(read("index")).toBe("v1.0.0");
  expect(existsSync(path.join(project, "other"))).toBeFalsy();
  expect(read("afterborn.toml")).toContain("../team/local");
  expect(read("afterborn.lock")).not.toContain("@backend");
  expect(read("afterborn.lock")).not.toContain(root);

  writeFileSync(catalog, 'format=1\n[aliases]\nbackend="@backend"\n');
  commit("v1.1.0");

  expect(cli(project, "update", "--yes", "--agent").status).toBe(0);
  expect(read("index")).toBe("v1.1.0");
  expect(run("registry", "list").stdout).toContain("INVALID_REGISTRY");
  expect(run("init", src, "direct", "--yes").status).toBe(0);
});

test.for([
  'format=2\n[aliases]\nclient="gh:team/source"',
  'format=1\n[aliases]\nclient="https://secret.example:REDACT@server.test/a"',
  'format=1\n[aliases]\nclient="@unknown"',
  'format=1\n[aliases]\nclient="@peer"\npeer="@client"',
  'format=1\n[[templates]]\nname="client"\nrepo="gl:org/web"\ntrusted=true',
  'format=1\n[aliases]\nclient="a"\n[[templates]]\nname="client"\nrepo="other"',
  'format=1\n[[templates]]\nname="client"\nrepo="b"\nsubdir="../escape"',
  'format=1\n[[templates]]\nname="client"\nrepo="@next"\nref="main"\n[aliases]\nnext="a"',
  'format=1\n[[templates]]\nname="client"\nrepo="a"\nversion="*"\nref="v1"',
])(
  "invalid team catalog fails without fetching or disclosing private fields %#",
  (data, { world }) => {
    const { root, cli } = world;
    const pathToFile = path.join(root, "catalog.toml");
    writeFileSync(pathToFile, data);

    const response = cli(
      root,
      "init",
      "@client",
      "--registry",
      pathToFile,
      "--agent",
      "--yes"
    );

    expect(response.status).toBe(2);
    expect(response.stdout).toContain("INVALID_REGISTRY");
    expect(response.stdout).not.toContain("REDACT");
    expect(existsSync(path.join(root, "client"))).toBeFalsy();
  }
);

test("missing discovery configuration leaves explicit locators independent", ({
  world,
}) => {
  const { root, cli } = world;

  expect(cli(root, "search", "service", "--agent").stdout).toContain(
    "REGISTRY_UNAVAILABLE"
  );

  const src = path.join(root, "starter");
  mkdirSync(src);
  writeFileSync(path.join(src, "plain"), "data");

  expect(cli(root, "init", src, "demo", "--yes", "--agent").status).toBe(0);
});

test("unknown renderers and recipes without a local file are refused and literal adoption honors catalog policy", ({
  world,
}) => {
  const { root, git, cli } = world;
  const pathToFile = path.join(root, "catalog.toml");
  const base = path.join(root, "base");
  mkdirSync(base);
  writeFileSync(path.join(base, "readme"), "value");
  const recipe = path.join(root, "input.toml");
  writeFileSync(recipe, "format=1\n");
  writeFileSync(
    pathToFile,
    `format=1
[[templates]]
name="liquid"
repo="./base"
renderer="liquid"
[[templates]]
name="reference"
repo="./base"
renderer="recipe"
[[templates]]
name="template"
repo="./base"
renderer="native"
`
  );

  const run = (...args: string[]) =>
    cli(root, ...args, "--registry", pathToFile, "--agent");

  expect(run("registry", "list").stdout).toContain('"renderer":"liquid"');
  expect(run("init", "@liquid", "out", "--yes").stdout).toContain(
    "RENDERER_UNAVAILABLE"
  );
  expect(run("init", "@reference", "out", "--yes").status).toBe(2);
  expect(
    run("init", "@reference", "out", "--recipe", recipe, "--yes").status
  ).toBe(0);

  const project = path.join(root, "existing");
  git(root, "init", "-b", "main", project);
  git(project, "commit", "--allow-empty", "-m", "base");

  const adopted = cli(
    project,
    "adopt",
    "--snapshot",
    "@template",
    "--registry",
    pathToFile,
    "--yes",
    "--agent"
  );

  expect(adopted.stdout).toContain("REGISTRY_POLICY");
  expect(existsSync(path.join(project, "afterborn.lock"))).toBeFalsy();
});
