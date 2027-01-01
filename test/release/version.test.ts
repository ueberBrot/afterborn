import { cpSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { expect } from "vite-plus/test";

import { targets } from "../../packages/afterborn/src/targets.ts";
import { test } from "../support/world.ts";

const repository = path.resolve(import.meta.dirname, "../..");

test("a release version reaches the CLI, the packages and the GitLab job", ({
  world,
}) => {
  const { root, run } = world;

  const packages = targets.map(
    (target) => `packages/${target.package.split("/")[1]}/package.json`
  );

  const pinned = [
    "package.json",
    "package.blood",
    "src/main.blood",
    "ci/gitlab.yml",
    ...packages,
  ];

  for (const file of [
    ...pinned,
    "packages/afterborn/package.json",
    "packages/afterborn/src/targets.ts",
    "scripts/release/version.ts",
  ]) {
    cpSync(path.join(repository, file), path.join(root, file));
  }

  symlinkSync(
    path.join(repository, "node_modules"),
    path.join(root, "node_modules")
  );

  const manifest = path.join(root, "packages/afterborn/package.json");
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf-8").replace(
      /"version": "[^"]+"/u,
      '"version": "9.8.7"'
    )
  );
  writeFileSync(
    path.join(root, "packages/afterborn/CHANGELOG.md"),
    "# Changes\n\n## 9.8.7\n"
  );

  const result = run(root, process.execPath, ["scripts/release/version.ts"]);

  expect(result.stderr).toBe("");
  expect(result.stdout).toBe("Afterborn v9.8.7\n");

  for (const file of pinned) {
    expect(readFileSync(path.join(root, file), "utf-8")).toContain("9.8.7");
  }
});
