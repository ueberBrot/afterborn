import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { World } from "./world.fixture.ts";

export const orderService = (name: string, version: number) => `name=${name}
host=localhost
port=8080
retries=2
version=${version}
`;

export const job = (minutes: number) => `verify:
  script: git diff --check HEAD
  timeout: ${minutes} minutes
`;

export const releaseSources = (world: World, mirror = false) => {
  const { root, env, home, git } = world;
  env.GIT_CONFIG_GLOBAL = path.join(home, "gitconfig");
  env.PATH = `${home}${path.delimiter}${env.PATH}`;
  const app = path.join(root, "upstream");
  const ci = path.join(root, "pipeline");
  const bare = path.join(root, "mirror.git");
  git(root, "init", "-b", "main", app);
  git(root, "init", "-b", "main", ci);

  if (mirror) {
    git(root, "init", "--bare", "-b", "main", bare);
  }

  const files = path.join(app, "examples/service");
  mkdirSync(path.join(files, "src/example-service"), { recursive: true });
  mkdirSync(path.join(files, "metrics"));
  mkdirSync(path.join(files, "docs/internal"), { recursive: true });
  writeFileSync(path.join(files, "docs/internal/runbook"), "Private notes");
  writeFileSync(path.join(files, "src/example-service/main.txt"), "main");
  writeFileSync(path.join(files, "metrics/status.txt"), "ok");
  writeFileSync(path.join(files, ".env"), "fixture only");
  writeFileSync(path.join(files, ".gitlab-ci.yml"), "must be excluded");

  const release = (tag: string, name: string, version: number) => {
    writeFileSync(
      path.join(files, "service.conf"),
      orderService(name, version)
    );
    writeFileSync(path.join(files, "README.md"), tag);
    world.commitAll(app, tag);
    git(app, "tag", tag);

    if (mirror) {
      git(
        bare,
        "fetch",
        "--tags",
        "--update-head-ok",
        app,
        "refs/heads/main:refs/heads/main"
      );
    }

    return git(app, "rev-parse", "HEAD");
  };

  const pipeline = (minutes: number) => {
    writeFileSync(path.join(ci, ".gitlab-ci.yml"), job(minutes));
    world.commitAll(ci, `Allow ${minutes} minutes`);
  };

  const first = release("v3.0.0", "example-service", 1);
  pipeline(5);

  return { app, first, ci, release, pipeline, bare };
};
