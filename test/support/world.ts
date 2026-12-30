import { readFileSync } from "node:fs";

import { test as base } from "vite-plus/test";

import { fixture } from "./world.fixture.ts";
import type { World } from "./world.fixture.ts";

export type { World } from "./world.fixture.ts";

export const test = base.extend<{ world: World }>({
  world: async ({ onTestFinished, task }, use) => {
    const deadline =
      task.timeout > 0 && Number.isFinite(task.timeout)
        ? performance.now() + task.timeout
        : undefined;

    const resources = new AsyncDisposableStack();
    onTestFinished(async () => {
      await resources.disposeAsync();
    });
    await use(fixture(resources, { deadline }));
  },
});

export const recipe = readFileSync(
  new URL("../../examples/service.toml", import.meta.url),
  "utf-8"
);
