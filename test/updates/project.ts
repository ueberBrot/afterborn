import { writeFileSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import type { World } from "../support/world.ts";

export const text = (title: string, revision: number) =>
  `name = ${title}\nkind = service\ndescription = example\nversion = ${revision}\n`;

export const setup = (world: World, format = "sha1") => {
  const { root, git, cli } = world;
  const src = path.join(root, "upstream");
  const project = path.join(root, "orders");
  const file = path.join(project, "service");
  const saved = path.join(root, "review.json");
  git(root, "init", "-b", "main", `--object-format=${format}`, src);

  const upstream = (name: string, revision: number) => {
    writeFileSync(path.join(src, "service"), text(name, revision));

    return world.commitAll(src, `Release ${revision}`);
  };

  const initial = upstream("starter", 1);

  expect(cli(root, "init", src, project, "--yes").status).toBe(0);

  writeFileSync(file, text("orders", 1));
  writeFileSync(path.join(project, "notes"), "local\n");
  const before = world.commitAll(project, "customize");
  const lock = () => git(project, "show", "HEAD:afterborn.lock");
  const update = (...args: string[]) => cli(project, "update", ...args);

  const checkout = () => ({
    head: git(project, "rev-parse", "HEAD"),
    branch: git(project, "symbolic-ref", "HEAD"),
    refs: git(project, "show-ref"),
    index: git(project, "ls-files", "-sz"),
    work: git(project, "status", "--porcelain=v1", "-z"),
    lock: readFileSync(path.join(project, "afterborn.lock"), "utf-8"),
    body: readFileSync(file, "utf-8"),
  });

  return {
    src,
    project,
    file,
    saved,
    upstream,
    before,
    initial,
    lock,
    update,
    checkout,
  };
};
