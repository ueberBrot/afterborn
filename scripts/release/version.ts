import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { z } from "zod";

import { targets } from "../../packages/afterborn/src/targets.ts";

const directory = path.resolve(import.meta.dirname, "../..");

const text = (name: string) =>
  readFileSync(path.join(directory, name), "utf-8");

const { version } = z
  .object({
    version: z
      .string()
      .regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u),
  })
  .parse(JSON.parse(text("packages/afterborn/package.json")));

assert.notEqual(
  version,
  "0.0.0",
  "Use Changesets to version @ueberbrot/afterborn first."
);

const release = text("packages/afterborn/CHANGELOG.md");

assert.ok(
  release.split("\n").includes(`## ${version}`),
  "Missing release notes."
);

const edits = new Map<string, string>();

const update = (file: string, pattern: RegExp) => {
  const before = text(file);
  assert.equal(
    [...before.matchAll(pattern)].length,
    1,
    `Expected one version in ${file}.`
  );
  edits.set(
    file,
    before.replace(pattern, (_match, prefix: string) => `${prefix}${version}"`)
  );
};

for (const file of [
  "package.json",
  ...targets.map(
    (target) => `packages/${target.package.split("/")[1]}/package.json`
  ),
]) {
  update(file, /^(?<prefix> {2}"version": ")\d+\.\d+\.\d+"/gmu);
}

update("package.blood", /^(?<prefix> {4}version: ")\d+\.\d+\.\d+"/gmu);

update(
  "src/main.blood",
  /^(?<prefix>pub const VERSION: str = ")\d+\.\d+\.\d+"/gmu
);

update("ci/gitlab.yml", /(?<prefix>AFTERBORN_VERSION: ")\d+\.\d+\.\d+"/gu);

for (const [file, data] of edits) {
  writeFileSync(path.join(directory, file), data);
}

process.stdout.write(`Afterborn v${version}\n`);
