import { writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import type { World } from "./world.ts";

const rootDir = path.resolve(import.meta.dirname, "../..");

const requiredActions = new Map([
  ["transaction", "review,advance,begin,commit,interrupt,reconcile,finish"],
  ["tasks", "review,edit,reject,publish,retry"],
]);

export const checkTrace = (
  world: World,
  history: string[],
  model: string,
  actions?: string
) => {
  const trace = path.join(world.root, "observed.ndjson");
  const required = actions ?? requiredActions.get(model);
  writeFileSync(trace, `${history.join("\n")}\n{"end":true}\n`);

  const result = world.run(
    rootDir,
    path.join(rootDir, "node_modules/.bin/spock"),
    [
      "trace",
      `spec/${model}.spock`,
      trace,
      "--model",
      model,
      "--no-daemon",
      "--complete",
      ...(required === undefined
        ? ["--require-all-actions"]
        : ["--require-actions", required]),
      "--require-all-fields-every-state",
    ]
  );

  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
};
