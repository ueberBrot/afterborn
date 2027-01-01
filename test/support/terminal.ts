import path from "node:path";

import { AFTERBORN } from "./build-afterborn.ts";
import type { World } from "./world.fixture.ts";

const escaped = String.raw`'\''`;

const quoted = (value: string) => `'${value.replaceAll("'", escaped)}'`;

export const answerInTerminal = (
  world: World,
  cwd: string,
  answer: string,
  ...args: string[]
) => {
  const command = [path.resolve(AFTERBORN), ...args].map(quoted).join(" ");

  const recorder =
    process.platform === "darwin"
      ? `script -q /dev/null ${command}`
      : `script -qec ${quoted(command)} /dev/null`;

  return world.run(cwd, "/bin/sh", [
    "-c",
    `(sleep 1; printf '%s\\n' ${quoted(answer)}; sleep 5) | ${recorder}`,
  ]);
};
