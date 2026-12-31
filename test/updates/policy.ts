import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import path from "node:path";

import type { World } from "../support/world.ts";

export const claim = (
  file: string,
  strategy: string,
  params = "",
  id = "app"
) => `
[[owners]]
source="${id}"
path="${file}"
strategy="${strategy}"
${params}
`;

export const pipeline = (version: number) =>
  `{"ci":{"node":${version}},"unrelated":true}\n`;

export const server = (port: number) =>
  `{"server":{"port":${port}},"private":false}\n`;

export const block = (v: number) => `# service\nport=${v}\n# /service\n`;

export const setup = (world: World) => {
  const { git, root, cli } = world;
  const dst = path.join(root, "project");
  const input = path.join(root, "app");
  const rules = path.join(root, "claims.toml");
  const run = (...args: string[]) => cli(dst, ...args, "--agent");

  const commit = (dir: string) => world.commitAll(dir, "revision");

  const read = (file: string) => readFileSync(path.join(dst, file), "utf-8");

  const local = (file: string, content: string) => {
    writeFileSync(path.join(dst, file), content);
  };

  const publish = (files: Record<string, string | null>, dir = input) => {
    for (const [key, value] of Object.entries(files)) {
      const target = path.join(dir, key);

      if (value === null) {
        unlinkSync(target);
      } else {
        writeFileSync(target, value);
      }
    }

    return commit(dir);
  };

  const init = (owners: string, ...args: string[]) => {
    writeFileSync(rules, owners);

    return cli(
      root,
      "init",
      input,
      dst,
      "--yes",
      "--agent",
      "--owners",
      rules,
      ...args
    );
  };

  git(root, "init", "-b", "main", input);

  return { dst, input, rules, read, run, commit, local, publish, init };
};

export const descriptor = "afterborn.template.toml";
